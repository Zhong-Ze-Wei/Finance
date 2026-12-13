import { dayMs,mainlandCalendarRange,mainlandClosure,extendMainlandCalendar } from '../../shared/mainland-session.ts';
import { validDay,type Daily,type MarketLoadOptions } from './sources.ts';

export const calendarSource = 'https://www.sse.com.cn/disclosure/dealinstruc/closed/';
export type CalendarYear = {year:number; closed:string[]; source:'exchange'|'observed'};
const iso = (ts:number) => new Date(ts).toISOString().slice(0,10);
const pad = (v:number) => String(v).padStart(2,'0');
const weekday = (ts:number) => ![0,6].includes(new Date(ts).getUTCDay());

export function exchangeYear(html:string): CalendarYear {
  const annual = html.match(/<strong[^>]*>\s*(20\d\d)年休市安排\s*<\/strong>[\s\S]*?<table\b[^>]*>([\s\S]*?)<\/table>/i);
  if (!annual) throw new Error('未找到年度休市安排');
  const year=Number(annual[1]);
  const ranges:string[][]=[];
  const names:string[]=[];
  for (const tr of annual[2].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const pair = [...tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>m[1].replace(/<[^>]*>|\s|&nbsp;/g,''));
    if (!pair.length) continue;
    const [name,text] = pair;
    if (!text || !/休市/.test(text)) throw new Error('年度日历缺少休市时间');
    names.push(name);
    const dates = [...text.split('休市')[0].matchAll(/(?:(20\d\d)年)?(\d{1,2})月(\d{1,2})日(?:（(?:星期|周)([日一二三四五六])）)?/g)].map(m=>{
      const date=(m[1] || year)+'-'+pad(+m[2])+'-'+pad(+m[3]);
      if (!validDay(date) || (m[4] && '日一二三四五六'[new Date(date).getUTCDay()] !== m[4])) throw new Error('日历星期与日期不符');
      return date;
    });
    if (dates.length<1 || dates.length>2) throw new Error('日历区间不完整');
    ranges.push(dates);
  }
  if (ranges.length<6 || !['元旦','春节','清明','劳动','端午','中秋','国庆'].every(n=>names.join('').includes(n))) throw new Error('节假日缺项');
  const closed=new Set<string>();
  for (const dates of ranges) {
    const start=Date.parse(dates[0]), end=Date.parse(dates.at(-1)!);
    if (start>end || end-start>14*dayMs) throw new Error('异常休市长度');
    for (let i=start;i<=end;i+=dayMs) if (weekday(i) && iso(i).startsWith(String(year))) closed.add(iso(i));
  }
  if (closed.size<12 || closed.size>28) throw new Error('异常休市天数');
  return {year,closed:[...closed].sort(),source:'exchange'};
}
export async function loadCalendar(o:MarketLoadOptions={}) {
  const timeout=AbortSignal.timeout(9000);
  const res=await (o.fetchImpl??fetch)(calendarSource,{redirect:'error',signal:o.signal?AbortSignal.any([o.signal,timeout]):timeout});
  if (!res.ok || Number(res.headers.get('content-length'))>300_000) {await res.body?.cancel();throw new Error('交易所日历不可用');}
  return exchangeYear((await res.text()).slice(0,300_000));
}

// A missing observation on one exchange is never silently reclassified as a holiday.
// Only complete, contiguous *past* years with matching exchange histories can extend 2021 backwards.
export function historicalYears(sh:Daily[],sz:Daily[]) {
  const a=new Set(sh.map(x=>x.day)),b=new Set(sz.map(x=>x.day));
  const result:CalendarYear[]=[];
  for(let year=2020;year>=2000;year--) {
    const closed:string[]=[];
    let seen=0,conflicts=0;
    for (let i=Date.UTC(year,0,1);i<Date.UTC(year+1,0,1);i+=dayMs) if (weekday(i)) {
      const date=iso(i);
      if(a.has(date)!==b.has(date)) conflicts++;
      else if(a.has(date)) seen++;
      else closed.push(date);
    }
    if(conflicts || seen<225 || seen>255) break;
    result.push({year,closed,source:'observed'});
  }
  return result;
}
export function calendarConflicts(days:Daily[],from:string,to:string) {
  const available = new Set(days.map(r=>r.day));
  const conflicts:string[]=[];
  for (let t=Date.parse(from);t<=Date.parse(to);t+=dayMs) {
    if(iso(t)<mainlandCalendarRange.from || iso(t)>mainlandCalendarRange.to) continue;
    if(available.has(iso(t))===!!mainlandClosure(t)) conflicts.push(iso(t));
  }
  return conflicts;
}
export function applyYears(years:CalendarYear[]) {
  for(const y of [...years].sort((a,b)=>Math.abs(a.year-2023)-Math.abs(b.year-2023))) {
    if (y.source==='observed' && y.year>=2021) continue;
    extendMainlandCalendar(y.year,y.closed);
  }
}
