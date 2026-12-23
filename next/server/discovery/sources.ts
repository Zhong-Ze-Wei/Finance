import { inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import type { Bar } from '../../shared/contracts.ts';
import { dayMs, mainlandTime } from '../../shared/mainland-session.ts';
import { parseFundActions } from '../strategy-fund-actions.ts';

export type Venue = 'SSE' | 'SZSE';
export type Listing = {
  code: string; name: string; venue: Venue; shares?: number; shareDay?: string;
  indexCode?: string; manager?: string; kind?: string;
};
export type Profile = {
  benchmark?: string; manager?: string; fee?: number; established?: string; name: string;
  aum?: number; aumDay?: string; fundType: string;
};
export type Daily = { day: string; open: number; high: number; low: number; close: number; amount: number; volume: number };
export type Actions = ReturnType<typeof parseFundActions>;
export type History = { name: string; rows: Daily[]; rejected: number; total: number; source?:'eastmoney'|'sohu'|'tencent' };
export type MarketLoadOptions = { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: Date };
const sseSite = 'https://www.sse.com.cn/';
const szseSite = 'https://www.szse.cn/';
const quoteSite = 'https://quote.eastmoney.com/';
const fundSite = 'https://fund.eastmoney.com/';

export function validDay(value: string) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}
function checkCode(code: string) {
  if (!/^\d{6}$/.test(code)) throw new Error('标的代码无效');
}
export function cnKey(id: string) {
  if (!/^(sh|sz)\d{6}$/.test(id)) throw new Error('仅支持沪深标的');
  return (id.startsWith('sh') ? '1.' : '0.') + id.slice(2);
}
export function symbolFor(code: string) {
  checkCode(code);
  return (code.startsWith('5') ? 'sh' : 'sz') + code;
}
export function closedCutoff(now: Date) {
  const t = mainlandTime(+now);
  return new Date(t.day - (t.minute >= 935 ? 0 : dayMs)).toISOString().slice(0,10);
}

export class DataError extends Error {
  readonly status: number;
  constructor(status: number) { super('数据源暂不可用 (' + status + ')'); this.status = status; }
}
export async function readPublicData(url: string, referer: string, o: MarketLoadOptions, maxBytes = 2_500_000) {
  const timeout = AbortSignal.timeout(15000);
  const res = await (o.fetchImpl ?? fetch)(url, {
    headers: { 'User-Agent':'HoldingsObserver/1.0', Referer: referer, Accept:'*/*' },
    signal:o.signal ? AbortSignal.any([o.signal,timeout]) : timeout, redirect:'error',
  });
  if (!res.ok || !res.body) { await res.body?.cancel(); throw new DataError(res.status); }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > maxBytes) { await reader.cancel(); throw new DataError(413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

// The four directory downloads gate the entire closing snapshot. A brief
// transport failure may be retried once within the original request budget.
// Do not retry HTTP responses, invalid data or individual security fetches.
const interrupted=new Set(['ETIMEDOUT','ECONNRESET','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET']);
const unreachable=new Set(['ENETUNREACH','EHOSTUNREACH','EADDRNOTAVAIL','ECONNREFUSED']);
function transportInterrupted(cause:unknown) {
  // A dual-stack AggregateError copies only the first address's code. A
  // missing route can precede the actual timeout on the other family.
  const errors:unknown[]=cause instanceof AggregateError?cause.errors:[cause];
  const codes=errors.map(e=>e && typeof e==='object' && 'code' in e?String(e.code):'');
  return codes.some(code=>interrupted.has(code)) &&
    codes.every(code=>interrupted.has(code)||unreachable.has(code));
}
async function readDirectory(url:string,referer:string,o:MarketLoadOptions,maxBytes?:number) {
  const deadline=AbortSignal.timeout(15_000);
  const signal=o.signal ? AbortSignal.any([o.signal,deadline]) : deadline;
  const source=referer===sseSite?'上交所':referer===szseSite?'深交所':'基金分类';
  for(let attempt=0;;attempt++) {
    signal.throwIfAborted();
    try {
      return await readPublicData(url,referer,{...o,signal},maxBytes);
    } catch(error) {
      signal.throwIfAborted();
      if(!(error instanceof Error) || !transportInterrupted(error.cause))throw error;
      if(attempt)throw new Error(source+'目录连接中断，等待下次核对',{cause:error});
      await delay(750,undefined,{signal});
    }
  }
}
const numberOf = (s: string) => Number(String(s).replaceAll(',','').trim());
const positive = (x: number) => Number.isFinite(x) && x > 0;
export function goodDay(row: Daily) {
  const {day,open,close,high,low,amount,volume} = row;
  return validDay(day) && ![0,6].includes(new Date(day).getUTCDay()) &&
    [open,high,low,close,amount,volume].every(positive) &&
    low <= Math.min(open,close) && high >= Math.max(open,close);
}
export const toBar = (r: Daily): Bar => ({
  time: r.day + 'T07:00:00.000Z', sessionDate:r.day, open:String(r.open), high:String(r.high),
  low:String(r.low), close:String(r.close), volume:String(r.volume),
});
export function parseHistory(input: string, id: string, cutoff: string): History {
  const data = JSON.parse(input)?.data;
  if (!data || data.market + '.' + data.code !== cnKey(id) || !Array.isArray(data.klines) ||
      !Number.isSafeInteger(data.dktotal) || !data.klines.length || data.klines.length > 12000) throw new Error('日线缺失或代码不匹配');
  const rows: Daily[] = [];
  let rejected = 0;
  let last = '';
  for (const line of data.klines) {
    const [day,open,close,high,low,volume,amount] = String(line).split(',');
    if (validDay(day) && day > cutoff) continue;
    const row = { day, open:+open, high:+high, low:+low, close:+close, amount:+amount, volume:+volume*100 };
    if (!goodDay(row)) { rejected++; continue; }
    if (day <= last) throw new Error('行情日期重复或倒序');
    last = day;
    rows.push(row);
  }
  if (!rows.length) throw new Error('暂时没有有效的已收盘日线');
  return {name:String(data.name).trim().slice(0,80),rows,rejected,total:data.dktotal,source:'eastmoney'};
}
export async function loadHistory(id: string, o: MarketLoadOptions = {}, from = '', adjusted = false) {
  if (from && !validDay(from)) throw new Error('日期无效');
  const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + cnKey(id) +
    '&klt=101&fqt=' + (adjusted ? 1 : 0) + '&beg=' + (from.replaceAll('-','') || '0') +
    '&end=20500101&lmt=10000&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
  return parseHistory((await readPublicData(url,quoteSite,o)).toString(),id,closedCutoff(o.now ?? new Date()));
}
export function parseFundList(s: string) {
  const rows = JSON.parse(s.trim().replace(/^var\s+r\s*=\s*/,'').replace(/;$/,'')) as unknown;
  if (!Array.isArray(rows)) throw new Error('基金分类格式变化');
  const map = new Map<string,{name:string; category:string}>();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [code,,name,category] = row.map(String);
    if (/^(5\d|15)\d{4}$/.test(code) && /ETF/i.test(name) && !/联接/.test(name)) map.set(code,{name,category});
  }
  return map;
}
export async function loadFundList(o: MarketLoadOptions = {}) {
  const map = parseFundList((await readDirectory(fundSite + 'js/fundcode_search.js',fundSite,o,9_000_000)).toString());
  if (map.size < 900) throw new Error('基金类别目录不全');
  return map;
}
export function parseShanghai(s: string, day: string): Listing[] {
  const {pageHelp} = JSON.parse(s);
  if (!pageHelp?.data?.length || +pageHelp.total !== pageHelp.data.length) throw new Error('上交所目录不完整');
  const records: Listing[] = [];
  for (const r of pageHelp.data) {
    const v = numberOf(r.TOT_VOL) * 10000;
    if (r.STAT_DATE !== day || !/^5\d{5}$/.test(r.SEC_CODE) || !r.SEC_NAME) throw new Error('沪市目录交易日或代码错误');
    records.push({code:r.SEC_CODE,name:r.SEC_NAME,kind:r.ETF_TYPE,venue:'SSE',shares:positive(v) ? v : undefined,shareDay:day});
  }
  return records;
}
export async function loadShanghai(day:string,o:MarketLoadOptions = {}) {
  if (!validDay(day)) throw new Error('目录日期无效');
  const url = 'https://query.sse.com.cn/commonQuery.do?isPagination=true&sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&STAT_DATE=' +
    day + '&pageHelp.pageSize=2000&pageHelp.pageNo=1';
  return parseShanghai((await readDirectory(url,sseSite,o)).toString(),day);
}

// The exchange publishes inline strings. Extract only the bounded first worksheet
// from the central directory, without running formulas, writing files or following links.
function worksheet(file: Buffer) {
  const end = file.lastIndexOf(Buffer.from([80,75,5,6]));
  if (end < 0 || end + 22 > file.length || file.readUInt16LE(end+10)>64) throw new Error('深市工作簿无效');
  let p = file.readUInt32LE(end+16);
  while (p+46<=end && file.readUInt32LE(p)===0x02014b50) {
    const n = file.readUInt16LE(p+28);
    if (file.toString('utf8',p+46,p+46+n) === 'xl/worksheets/sheet1.xml') {
      const q = file.readUInt32LE(p+42);
      const size = file.readUInt32LE(p+20);
      if (file.readUInt16LE(p+10)!==8 || file.readUInt32LE(q)!==0x04034b50) break;
      const begin = q+30+file.readUInt16LE(q+26)+file.readUInt16LE(q+28);
      const xml = inflateRawSync(file.subarray(begin,begin+size),{maxOutputLength:4_000_000});
      if (xml.length!==file.readUInt32LE(p+24)) break;
      return xml.toString();
    }
    p += 46+n+file.readUInt16LE(p+30)+file.readUInt16LE(p+32);
  }
  throw new Error('深市目录工作表格式变化');
}
export function parseShenzhen(file: Buffer, day: string): Listing[] {
  const sheet = worksheet(file);
  const rows = [...sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(m=>
    [...m[1].matchAll(/<c\b[^>]*>([\s\S]*?)<\/c>/g)].map(c=>
      (c[1].match(/<t\b[^>]*>([^<]*)<\/t>/)?.[1] ?? '').replaceAll('&amp;','&').trim()));
  const header = rows.shift();
  if (header?.slice(0,4).join()!=='证券代码,证券简称,拟合指数,当前规模(份)') throw new Error('深市份额单位未确认');
  return rows.map(([code,name,indexCode,v,manager]) => {
    if (!/^15\d{4}$/.test(code) || !name) throw new Error('深市代码无效');
    return {code,name,venue:'SZSE',indexCode:indexCode || undefined,shares:positive(numberOf(v))?numberOf(v):undefined,shareDay:day,manager};
  });
}
export async function loadShenzhen(o:MarketLoadOptions = {}) {
  const prefix = szseSite+'api/report/ShowReport';
  const check = JSON.parse((await readDirectory(prefix+'/data?SHOWTYPE=JSON&CATALOGID=1945&TABKEY=tab1&PAGENO=1',szseSite,o)).toString())[0];
  if (check.metadata.tabkey !== 'tab1' || !validDay(check.metadata.subname)) throw new Error('深市目录缺少日期');
  const list = parseShenzhen(await readDirectory(prefix+'?SHOWTYPE=xlsx&CATALOGID=1945&TABKEY=tab1',szseSite,o),check.metadata.subname);
  if (list.length!==+check.metadata.recordcount || !check.data.every((r:{sys_key:string},i:number)=>r.sys_key.includes(list[i].code))) throw new Error('深交所两份目录不一致');
  return list;
}
export function eligible(name: string, category: string, benchmark = '') {
  return category === '指数型-股票' && !/主动|增强|跨境|海外|国际市场|沪港|深港|港股|香港|恒生|港通|粤港澳|美国|纳斯达克|纳指|标普500|日经|全球|沪深港|亚太|^H股|QDII|中韩|AH股|沪深京港/i.test(name+' '+benchmark);
}
export async function loadUniverse(day: string,o: MarketLoadOptions = {}) {
  const stop=new AbortController();
  const opts={...o,signal:o.signal?AbortSignal.any([stop.signal,o.signal]):stop.signal};
  const [sh,sz,types] = await Promise.all([loadShanghai(day,opts),loadShenzhen(opts),loadFundList(opts)])
    .finally(()=>stop.abort());
  if (sh.length<500 || sz.length<400 || new Set([...sh,...sz].map(x=>x.code)).size!==sh.length+sz.length) throw new Error('沪深目录不完整或重复');
  if (sz[0].shareDay!==day) throw new Error('沪深目录日期不同步');
  const funds = [...sh,...sz].flatMap(f=>{
    const t=types.get(f.code);
    return t && !['跨境','其他'].includes(f.kind ?? '') && eligible(t.name,t.category) ? [{...f,name:t.name}] : [];
  });
  if (funds.length<800) throw new Error('股票 ETF 分类覆盖异常');
  return {funds,sh:sh.length,sz:sz.length,day};
}
const clean = (s: string) => s.replace(/<[^>]*>/g,'').replace(/&nbsp;|\s/g,'').replaceAll('&amp;','&').slice(0,125);
export function parseProfile(html: string,code: string):Profile {
  const values = new Map([...html.matchAll(/<th\b[^>]*>([^<]+)<\/th>\s*<td\b[^>]*>([\s\S]*?)(?:<\/td>|(?=<th\b))/gi)].map(m=>[clean(m[1]),clean(m[2])]));
  const field = (s: string) => values.get(s) || '';
  const name=field('基金简称');
  if (!field('基金代码').startsWith(code) || !name) throw new Error('基金档案代码不符');
  const management = /^([\d.]+)%/.exec(field('管理费率'));
  const custody = /^([\d.]+)%/.exec(field('托管费率'));
  const fee = management && custody ? (+management[1]+ +custody[1]) : NaN;
  const start = /^(\d{4})年(\d\d)月(\d\d)日/.exec(field('成立日期/规模'));
  const scale = /^([\d.,]+)亿元.*?(\d{4})年(\d\d)月(\d\d)日/.exec(field('净资产规模'));
  const index=field('跟踪标的');
  return {name,manager:field('基金管理人') || undefined,benchmark:index && !/^(-+|无|该基金无|暂无|不适用)/.test(index)?index:undefined,
    established:start?.slice(1,4).join('-'), fundType:field('基金类型'),fee:Number.isFinite(fee)&&fee>=0&&fee<10 ? +fee.toFixed(4):undefined,
    aum:scale?numberOf(scale[1]):undefined,aumDay:scale?.slice(2,5).join('-')};
}
export async function loadProfile(code: string,o:MarketLoadOptions = {}) {
  checkCode(code);
  return parseProfile((await readPublicData('https://fundf10.eastmoney.com/jbgk_'+code+'.html',fundSite,o)).toString(),code);
}
export async function loadActions(code: string,o:MarketLoadOptions = {}) {
  checkCode(code);
  return parseFundActions((await readPublicData('https://fundf10.eastmoney.com/fhsp_'+code+'.html',fundSite,o)).toString(),code);
}

export function parseCloses(text:string,ids:string[],day:string) {
  const result=new Map<string,{row:Daily;previous:number}>();
  for(const m of text.matchAll(/v_((?:sh|sz)\d{6})="([^"]+)"/g)) {
    if(!ids.includes(m[1])) continue;
    const values=m[2].split('~');
    if(values[2]!==m[1].slice(2) || values[30]?.slice(0,8)!==day.replaceAll('-','') ||
      !/^\d{14}$/.test(values[30]) || +values[30].slice(8,12)<1500) continue;
    const [price,lots,amount]=values[35]?.split('/') ?? [];
    const row:Daily={day,open:+values[5],high:+values[33],low:+values[34],close:+values[3],volume:+lots*100,amount:+amount};
    if(!goodDay(row) || row.close!==+price || !positive(+values[4]) || +lots!==+values[36] || Math.abs(+amount/10000-Number(values[37]))>1) continue;
    result.set(m[1],{row,previous:+values[4]});
  }
  return result;
}
export async function loadCloses(ids:string[],day:string,o:MarketLoadOptions={}) {
  if(!ids.length || ids.length>50 || !validDay(day)) throw new Error('批量收盘参数无效');
  ids.forEach(cnKey);
  const bytes=await readPublicData('https://qt.gtimg.cn/q='+ids.join(','),'https://gu.qq.com/',o);
  return parseCloses(new TextDecoder('gbk').decode(bytes),ids,day);
}
