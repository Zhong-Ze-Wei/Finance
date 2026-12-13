import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fetchBars, validateInstrument } from '../server/market.ts';
import { type Packet, pilotCodes } from '../server/discovery/feed.ts';
import { symbolFor } from '../server/discovery/sources.ts';
import { applyYears, calendarConflicts, historicalYears, loadCalendar } from '../server/discovery/calendar.ts';
import { mainlandCalendarRange,mainlandClosure } from '../shared/mainland-session.ts';

const root=process.argv[2];
if (!root) throw new Error('请先运行 market-sample，再提供本地目录');
const packet=(id:string):Packet=>JSON.parse(gunzipSync(readFileSync(resolve(root,id+'.json.gz'))).toString());
const sh=packet('sh000001').history!.value.rows,sz=packet('sz399001').history!.value.rows;
const day=sh.at(-1)!.day;
applyYears(historicalYears(sh,sz));
const a = calendarConflicts(sh,mainlandCalendarRange.from,day);
const b = calendarConflicts(sz,mainlandCalendarRange.from,day);
console.log('calendar',mainlandCalendarRange,day,'conflicts',a.length,b.length,a.slice(0,3),b.slice(0,3));
if (!process.argv.includes('--offline')) {
  const y=await loadCalendar();
  console.log('SSE',y.year,'weekday closures',y.closed.length,'open by local calendar',y.closed.filter(d=>!mainlandClosure(Date.parse(d))).length);
}
let checked=0,disagreements=0,absent=0,rejected=0,dual=0,decade=0;
for (const code of pilotCodes) {
  const id=symbolFor(code);
  const p=packet(id);
  const history=p.history!.value;
  const series=history.rows;
  const adj=p.adjusted?.value.rows;
  if(series[0].day<=String(+day.slice(0,4)-10)+day.slice(4)) decade++;
  if(adj && adj.at(-1)?.day===series.at(-1)?.day && adj.at(-1)?.close===series.at(-1)?.close) dual++;
  rejected+=history.rejected;
  if(code==='512480') for(const d of ['2021-03-29','2026-07-03']) {
    for (const values of [series,adj??[]]) {
      const i=values.findIndex(x=>x.day===d);
      if(i>0) console.log(code,d,values===series?'raw':'adjusted',((values[i].close/values[i-1].close-1)*100).toFixed(3));
    }
  }
  if(process.argv.includes('--offline')) continue;
  const symbol=(id.startsWith('sh')?'SSE:':'SZSE:')+code;
  const inst=validateInstrument({symbol,priceId:id,market:'cn',name:code,currency:'CNY',priceSource:'sina',type:'etf',newsKeywords:[]});
  const cross=await fetchBars(inst,{backtestHistory:true});
  const index=new Map(cross.map(c=>[c.sessionDate,Number(c.close)]));
  const sample=series.slice(-1350);
  const n=Math.min(20,sample.length);
  const points=new Set(Array.from({length:n},(_,i)=>Math.floor(i*(sample.length-1)/Math.max(1,n-1))));
  if(code==='512480') for(const d of ['2021-03-29','2026-07-03']) {
    const i=sample.findIndex(r=>r.day===d);
    if(i>=0) for(let j=i-5;j<=i+5;j++) if(sample[j]) points.add(j);
  }
  for(const i of points) {
    const day=sample[i].day,comparison=index.get(day);
    if (comparison===undefined) { absent++;continue; }
    checked++;
    if (Math.abs(comparison-sample[i].close)>0.00051) {disagreements++;console.log('difference',code,day);}
  }
  await wait(1050);
}
console.log({day,checked,absent,disagreements,rejected,decade,dual});
