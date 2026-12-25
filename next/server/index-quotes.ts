import { benchmark, type Benchmark, type IndexClose, type IndexPrice, type IndexTape } from '../shared/index-plans.ts';
import { dayMs, mainlandClosure, mainlandLastClosedDate, mainlandTime } from '../shared/mainland-session.ts';
import { marketText } from './market.ts';
import { AppError } from './domain.ts';

function validDay(date:string) {
  return /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
}
function validPrice(n:unknown) {
  return (typeof n==='number'||typeof n==='string') && /^\d{1,8}(\.\d{1,6})?$/.test(String(n)) && Number(n)>0;
}
const csi='https://www.csindex.com.cn/';
const sina='https://finance.sina.com.cn/';

// Skip a weekday only when both constituent markets are closed. A missing
// publication on other days must pause alerts, even around a local holiday.
// https://www.nyse.com/trade/hours-calendars
// https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf
// https://www.info.gov.hk/gia/general/202605/15/P2026051400300.htm
const jointHolidays=new Set(['2026-01-01','2026-04-03','2026-05-25','2026-06-19','2026-12-25','2027-01-01','2027-03-26']);
const usOnlyHolidays=new Set(['2026-01-19','2026-02-16','2026-07-03','2026-09-07','2026-11-26',
  '2027-01-18','2027-02-15','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24']);
const usEarlyClose=new Set(['2026-11-27','2026-12-24','2027-11-26']);
const easternHour=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});

// Compare the effective end of a price observation with the moment the user
// enabled the plan. A US session can end a calendar day later in Shanghai.
export function observationTime(code:string,stamp:string) {
  if(stamp.length!==10)return Date.parse(stamp);
  if(!benchmark(code)?.overseas)return Date.parse(stamp+'T15:00:00+08:00');
  if(usOnlyHolidays.has(stamp))return Date.parse(stamp+(stamp==='2026-02-16'||stamp==='2027-12-24'?'T12:00:00':'T16:00:00')+'+08:00');
  const at=Date.parse(stamp+'T21:00:00Z'),hour=usEarlyClose.has(stamp)?13:16;
  return at+(hour-Number(easternHour.format(at)))*3600000;
}
function cutoff(index:Benchmark,time:number):{date:string;trading:boolean;unknown?:boolean;waiting?:IndexTape['waiting']} {
  const {day,date,minute}=mainlandTime(time);
  if(index.overseas) {
    // Overseas prices are published after the US close. Never accept an
    // unclosed session, even when its date appears in a provider's daily list.
    let previous=day-(minute<7*60?2:1)*dayMs;
    while([6,0].includes(new Date(previous).getUTCDay()) ||
      jointHolidays.has(new Date(previous).toISOString().slice(0,10)))previous-=dayMs;
    return {date:new Date(previous).toISOString().slice(0,10),trading:false};
  }
  const closed=mainlandLastClosedDate(time);
  const session=!!closed && !mainlandClosure(day);
  const trading=!!index.realtime && session && ((minute>=570 && minute<=690)||(minute>=780 && minute<900));
  const waiting=session && minute>=900 && closed!==date?'close':session && minute>690 && minute<780?'lunch':undefined;
  return {date:closed??date,trading,waiting,unknown:closed===null};
}

export function sameSession(tape:IndexTape,time:number) {
  const latest=cutoff(benchmark(tape.id)!,time);
  return !latest.unknown && tape.trading===latest.trading && tape.waiting===latest.waiting &&
    (tape.trading || tape.rows[0]?.day===latest.date);
}

export function parseCloses(index:Benchmark,raw:string,last:string):IndexClose[] {
  const body=JSON.parse(raw);
  const usesSina=index.source==='sina';
  const data=usesSina?body:body?.success===true && String(body.code)==='200'?body.data:undefined;
  if(!Array.isArray(data) || !data.length || data.length>120)throw new Error('INDEX_MISSING');
  const rows:IndexClose[]=[];
  let previous='';
  for(const row of data) {
    if(!usesSina && (row.indexCode!==index.code || row.indexNameCnAll!==index.fullName))throw new Error('INDEX_MISMATCH');
    const day=usesSina?row.day:String(row.tradeDate).replace(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3');
    if(typeof day!=='string'||!validDay(day)||day<=previous)throw new Error('INDEX_INVALID_DATE');
    previous=day;
    if(day>last)continue;
    if(!validPrice(row.close))throw new Error('INDEX_INVALID_CLOSE');
    rows.push({day,close:String(row.close)});
  }
  if(!rows.length)throw new Error('INDEX_MISSING');
  return rows.reverse().slice(0,45);
}

export function parseLive(index:Benchmark,text:string,at:number):IndexPrice {
  if(!index.realtime)throw new Error('INDEX_NO_LIVE');
  const match=text.match(new RegExp('hq_str_'+index.realtime+'="([^"]+)"'));
  const values=match?.[1].split(',');
  const name=index.code==='000015'?'红利指数':index.name;
  if(!values || values[0].trim()!==name || !validPrice(values[3]) ||
     !/^\d\d:\d\d:\d\d$/.test(values[31]) || values[30]!==mainlandTime(at).date)throw new Error('INDEX_MISMATCH');
  const stamp=Date.parse(values[30]+'T'+values[31]+'+08:00');
  if(!Number.isFinite(stamp)||at-stamp>120_000||stamp>at+5_000||!cutoff(index,stamp).trading)throw new Error('INDEX_STALE');
  return {price:values[3],asOf:new Date(stamp).toISOString()};
}

// Only public market data is cached across workspaces. Bound both concurrency
// and the possible requests with a fixed catalogue, including during outages.
function createCache(fetchImpl:typeof fetch) {
  const daily=new Map<string,{rows:IndexClose[];last:string;checked:number;failed:boolean}>();
  const ticks=new Map<string,{at:number;value?:IndexPrice}>();
  const pending=new Map<string,Promise<void>>();
  const queue:(()=>void)[]=[];
  let active=0;
  async function load(key:string,fn:()=>Promise<void>) {
    const inflight=pending.get(key);
    if(inflight)return inflight;
    const task=(async()=>{
      if(active>=4)await new Promise<void>(resolve=>queue.push(resolve));else active++;
      try {await fn();}
      finally {
        pending.delete(key);
        const next=queue.shift();
        if(next)next();else active--;
      }
    })();
    pending.set(key,task);
    return task;
  }
  return async(code:string,now:()=>Date):Promise<IndexTape>=>{
    const index=benchmark(code);
    if(!index)throw new AppError('请选择支持的指数。');
    const time=+now();
    const {date,trading}=cutoff(index,time);
    const cached=daily.get(code);
    const ttl=cached?.failed||cached?.rows[0]?.day!==date?180_000:3_600_000;
    const refresh=!cached||cached.last!==date||time-cached.checked>=ttl||time<cached.checked;
    const tick=ticks.get(code);
    const options=()=>({fetchImpl,signal:AbortSignal.timeout(5500)});
    await Promise.all([
      refresh && load('close:'+code,async()=>{
        try {
          const start=new Date(Date.parse(date)-75*dayMs).toISOString().slice(0,10).replaceAll('-','');
          const text=index.source==='sina'
            ? await marketText('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol='+index.realtime+'&scale=240&ma=no&datalen=48',options(),'utf-8',{Referer:sina})
            : await marketText(csi+'csindex-home/perf/index-perf?indexCode='+code+'&startDate='+start+'&endDate='+date.replaceAll('-',''),options(),'utf-8',{Referer:csi});
          const rows=parseCloses(index,text,date);
          if(cached && cached.rows[0]?.day>rows[0].day)throw new Error('INDEX_OLDER');
          daily.set(code,{rows,last:date,checked:+now(),failed:false});
        } catch {daily.set(code,{rows:cached?.rows??[],last:date,checked:+now(),failed:true});}
      }),
      trading && (!tick||time-tick.at>=(tick.value?20_000:5_000)||time<tick.at) && load('tick:'+code,async()=>{
        try {
          const raw=await marketText('https://hq.sinajs.cn/list='+index.realtime,options(),'gb18030',{Referer:sina});
          const at=+now(),value=parseLive(index,raw,at);
          if(tick?.value && tick.value.asOf>value.asOf)throw new Error('INDEX_OLDER');
          ticks.set(code,{at,value});
        } catch {ticks.set(code,{at:+now()});}
      }),
    ]);
    const result=daily.get(code)!;
    const received=+now(),session=cutoff(index,received);
    const live=session.trading?ticks.get(code)?.value:undefined;
    const age=received-Date.parse(live?.asOf??'');
    return {id:code,rows:result.rows,checkedAt:new Date(result.checked).toISOString(),trading:session.trading,
      waiting:session.waiting,stale:!!session.unknown || result.failed || result.rows[0]?.day!==session.date,
      ...(live && age>=-5000 && age<=120_000 && {live})};
  };
}
const caches=new WeakMap<typeof fetch,ReturnType<typeof createCache>>();
export function indexQuotes(fetchImpl:typeof fetch=fetch) {
  const quote=caches.get(fetchImpl)??createCache(fetchImpl);
  caches.set(fetchImpl,quote);
  return quote;
}
