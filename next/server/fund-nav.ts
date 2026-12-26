import { Decimal } from 'decimal.js';
import { queueFundMovement } from './fund-alerts.ts';
import { AppError } from './domain.ts';
import { changedTradeNav, sixDigits, valueFund, type FundBalance, type FundListing, type Nav, type NavSeries } from '../shared/fund.ts';
import type { StoreLike } from '../shared/contracts.ts';

const provider = 'https://fund.eastmoney.com/';
const directoryTTL = 12 * 60 * 60_000;
const navTTL = 20 * 60_000;
const retry = 5 * 60_000;

async function source(fetcher: typeof fetch, url: string, limit: number) {
  const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(8_000),headers:{
    Referer:provider,Accept:'application/json, text/plain, */*',
  }});
  if(!response.ok || !response.body) throw new Error('NAV_UNAVAILABLE');
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let bytes=0;
  for(;;) {
    const {done,value}=await reader.read();
    if(done)break;
    bytes+=value.byteLength;
    if(bytes>limit){await reader.cancel();throw new Error('NAV_TOO_LARGE');}
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function readDirectory(text:string):Map<string,string> {
  // The public directory is a JSON array wrapped in an assignment. Never execute it.
  const json=text.trim().replace(/^var\s+r\s*=\s*/, '').replace(/;\s*$/,'');
  const list=JSON.parse(json);
  if(!Array.isArray(list) || !list.length || list.length>80_000) throw new Error('DIRECTORY_INVALID');
  const names=new Map<string,string>();
  for(const item of list) {
    if(!Array.isArray(item))continue;
    const [code,,name,category]=item;
    if(typeof code!=='string'||!sixDigits.test(code)||typeof name!=='string'||!name.trim()||name.length>120)continue;
    // Exclude currency classes and money-market products that are not priced by RMB unit NAV.
    if(/美元|美钞|美汇|现汇|现钞|港币|港元|英镑|日元|澳元|欧元|加元|外币|USD|HKD|EUR|人民币以外/i.test(name) ||
       typeof category!=='string' || /货币|现金管理|^reits$/i.test(category) || /ETF(?!联接|链接)/i.test(name) && !/联接/.test(name))continue;
    if(names.has(code) && names.get(code)!==name.trim())throw new Error('DIRECTORY_DUPLICATE');
    names.set(code,name.trim());
  }
  if(!names.size)throw new Error('DIRECTORY_EMPTY');
  return names;
}

function validDay(value:unknown):value is string {
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}
export function readNav(text:string,code:string,at:Date):NavSeries {
  if(!sixDigits.test(code))throw new Error('NAV_CODE');
  const obj=JSON.parse(text);
  const sourceRows=obj?.Data?.LSJZList;
  if(obj?.ErrCode!==0 || !Array.isArray(sourceRows) || !sourceRows.length ||
    sourceRows.length>60 || (obj.Data.FCODE!=null && obj.Data.FCODE!==code)) throw new Error('NAV_INVALID');
  const today=new Date(at.getTime()+8*3600000).toISOString().slice(0,10);
  const rows:Nav[]=[];
  for(const r of sourceRows) {
    const {FSRQ:day,DWJZ:value,JZZZL:change}=r;
    if(!validDay(day)||day>today||(rows.length && day>=rows.at(-1)!.day)||
      typeof value!=='string'||!/^\d{1,7}(\.\d{1,10})?$/.test(value)||Number(value)<=0||
      (r.NAVTYPE!=null && String(r.NAVTYPE)!=='1') || (r.FCODE!=null && r.FCODE!==code))throw new Error('NAV_ROW');
    rows.push({day,value,change:typeof change==='string' && /^-?\d{1,5}(\.\d{1,8})?$/.test(change)?change:null,
      ...(r.FHFCZ || r.FHFCBZ || r.FHSP ? {event:true} : {})});
  }
  return {id:code,rows,checkedAt:at.toISOString()};
}

// Keep warnings within this workspace. A distribution does not cease to
// matter merely because it has fallen off the last page of quotes.
export function saveNav(store:StoreLike,fresh:NavSeries,confirmedId?:string) {
  const {id,rows,checkedAt}=fresh;
  const old=store.get<NavSeries>('fundNav',id);
  if(old && rows[0].day<old.rows[0].day)throw new AppError('最新净值暂未同步，请稍后再试。',409,'NAV_OLDER');
  const gap=old && old.rows[0].day<rows.at(-1)!.day ? rows.at(-1)!.day : '';
  const reviewAfter=[gap,old?.reviewAfter??'',rows.find(r=>r.event)?.day??''].sort().at(-1);
  const anchors=store.list<FundBalance>('fundHoldings').filter(item=>item.code===id);
  const revisedBalances=anchors.filter(balance=>{
    const {id:balanceId,anchor,amount}=balance;
    if(changedTradeNav(balance,rows))return true;
    if(balance.tradeNavs && balanceId!==confirmedId && old?.revisedBalances?.includes(balanceId))return true;
    const updated=rows.find(row=>row.day===anchor.day);
    return amount && (updated ? !new Decimal(updated.value).eq(anchor.value) :
      balanceId!==confirmedId && old?.revisedBalances?.includes(balanceId));
  }).map(item=>item.id);
  store.put('fundNav',{id,rows,checkedAt,...(reviewAfter && {reviewAfter}),...(revisedBalances.length && {revisedBalances})});
}

// Only public listings and NAV data can cross workspace boundaries.
function makeFeed(fetcher:typeof fetch) {
  let directory:{at:number;data:Map<string,string>}|undefined;
  let loading:Promise<Map<string,string>>|undefined;
  const series=new Map<string,NavSeries>();
  const pending=new Map<string,Promise<NavSeries>>();
  const history=new Map<string,{at:number;value:Nav}>();
  let active=0;
  const queue:(()=>void)[]=[];
  async function request(code:string,at:Date,day?:string) {
    if(active>=4) {
      if(queue.length>=100)throw new Error('NAV_BUSY');
      await new Promise<void>(resolve=>queue.push(resolve));
    } else active++;
    try {
      const url='https://api.fund.eastmoney.com/f10/lsjz?fundCode='+code+'&pageIndex=1&pageSize=30'
        +(day?'&startDate='+day+'&endDate='+day:'');
      const result=readNav(await source(fetcher,url,128_000),code,at);
      if(day)return result;
      const last=series.get(code);
      if(last && last.rows[0].day>result.rows[0].day)throw new Error('NAV_OLDER');
      if(series.size>=512)series.delete(series.keys().next().value!);
      series.set(code,result);
      return result;
    } finally {
      const next=queue.shift(); if(next)next();else active--;
    }
  }
  return {
    async list(at:Date) {
      if(directory && at.getTime()-directory.at<directoryTTL)return directory.data;
      loading??=source(fetcher,provider+'js/fundcode_search.js',9_000_000).then(readDirectory).then(data=>{
        directory={data,at:at.getTime()};return data;
      }).catch(()=>{
        if(directory && at.getTime()-directory.at<7*86400000)return directory.data;
        throw new AppError('基金目录暂时不可用，请稍后重试。',503,'DIRECTORY_UNAVAILABLE');
      }).finally(()=>{loading=undefined;});
      return loading;
    },
    async historic(code:string,day:string,at:Date) {
      const key=code+'/'+day;
      const cached=history.get(key);
      if(cached && at.getTime()-cached.at<navTTL)return cached.value;
      let task=pending.get(key);
      if(!task) {
        task=request(code,at,day).finally(()=>{pending.delete(key);});
        pending.set(key,task);
      }
      const value=(await task).rows.find(row=>row.day===day);
      if(!value)throw new Error('NAV_DATE');
      if(history.size>=256)history.delete(history.keys().next().value!);
      history.set(key,{at:at.getTime(),value});
      return value;
    },
    async nav(code:string,at:Date) {
      if(!sixDigits.test(code))throw new AppError('基金代码格式不正确。');
      const cached=series.get(code);
      if(cached && at.getTime()-Date.parse(cached.checkedAt)<navTTL)return cached;
      let task=pending.get(code);
      if(!task) {
        task=request(code,at).finally(()=>{pending.delete(code);});
        pending.set(code,task);
      }
      return task;
    },
  };
}
const feeds=new WeakMap<typeof fetch,ReturnType<typeof makeFeed>>();
export function fundService(store:StoreLike,now:()=>Date,fetcher:typeof fetch=fetch) {
  const feed=feeds.get(fetcher)??makeFeed(fetcher);
  feeds.set(fetcher,feed);
  const lastFailure=new Map<string,number>();
  const stored=(code:string)=>store.get<NavSeries>('fundNav',code);
  const list=()=>store.list<FundBalance>('fundHoldings');
  async function preview(codes:unknown) {
    if(!Array.isArray(codes)||codes.length>40 || codes.some(c=>typeof c!=='string'||!sixDigits.test(c)))
      throw new AppError('请一次核对最多 40 个六位基金代码。');
    if(!codes.length)return [];
    const at=now();
    const names=await feed.list(at);
    return Promise.all(Array.from(new Set<string>(codes)).map(async code=>{
      const name=names.get(code);
      if(!name) throw new AppError('未找到对应的人民币基金，请核对代码。',422,'FUND_NOT_FOUND');
      try {
        const data=await feed.nav(code,at);
        if((stored(code)?.rows[0]?.day??'')>data.rows[0].day)throw new Error('NAV_OLDER');
        return {...data,name};
      } catch { throw new AppError('部分基金暂时取不到净值，请稍后重试。',503,'NAV_UNAVAILABLE'); }
    }));
  }
  async function onDay(code:unknown,day:unknown) {
    const at=now();
    if(typeof code!=='string'|| !sixDigits.test(code) || !validDay(day) || day<'1990-01-01' ||
      day>new Date(at.getTime()+8*3600000).toISOString().slice(0,10))throw new AppError('请核对基金代码和确认日期。');
    if(!(await feed.list(at)).has(code))throw new AppError('未找到这只基金。',422,'FUND_NOT_FOUND');
    try {return await feed.historic(code,day,at);}
    catch {throw new AppError('没有取得这一天的净值，请检查份额确认日或按成本价录入。',422,'NAV_DATE');}
  }
  async function refresh(active=()=>true) {
    const at=now();
    const due=Array.from(new Set(list().map(row=>row.code))).filter(code=>{
      const old=stored(code);
      return (!old || at.getTime()-Date.parse(old.checkedAt)>=navTTL) &&
        at.getTime()-(lastFailure.get(code)??0)>=retry;
    }).slice(0,4);
    await Promise.all(due.map(async code=>{
      try {
        const fresh=await feed.nav(code,at);
        if(!active())return;
        if(list().some(row=>row.code===code))store.transaction(()=>{
          const oldDay=stored(code)?.rows[0]?.day;
          saveNav(store,fresh);
          queueFundMovement(store,code,oldDay,now());
        });
        lastFailure.delete(code);
      } catch {
        if(!active())return;
        lastFailure.set(code,at.getTime());
        const old=stored(code);
        if(old && !old.failedAt)store.put('fundNav',{...old,failedAt:at.toISOString()});
      }
    }));
  }
  return {
    async directory():Promise<FundListing[]> { return Array.from(await feed.list(now())); },
    preview, onDay, refresh,
    views:()=>list().map(row=>valueFund(row,stored(row.code))),
  };
}
