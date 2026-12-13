import { Decimal } from 'decimal.js';
import type { Bar } from '../shared/contracts.ts';

const dayMs = 86_400_000;

export function chartBars(bars: Bar[], days: number | null): Bar[] {
  const candidates = bars.filter(bar => Number.isFinite(Date.parse(bar.time)) && [bar.open, bar.high, bar.low, bar.close].every(value => Number.isFinite(Number(value)) && Number(value) > 0) && Number(bar.high) >= Math.max(Number(bar.open), Number(bar.close)) && Number(bar.low) <= Math.min(Number(bar.open), Number(bar.close)));
  const valid = [...new Map(candidates.map(bar => [Date.parse(bar.time), bar])).values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  return limitChartBars(valid, days);
}

export function limitChartBars(available: Bar[], days: number | null, endTime?: string | null): Bar[] {
  if (!available.length || (!days && !endTime)) return available;
  const end = Date.parse(endTime || available.at(-1)!.time);
  if (!Number.isFinite(end)) return [];
  const start = days ? end - days * dayMs : -Infinity;
  return available.slice(barBoundary(available, start), barBoundary(available, end, true));
}

function barBoundary(bars: Bar[], time: number, inclusive = false): number {
  let low = 0, high = bars.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const at = Date.parse(bars[middle].time);
    if (at < time || inclusive && at === time) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** A panned viewport stays on the same candle count when another page is prepended. */
export function pannedChartBars(bars: Bar[], endTime: string, count: number): Bar[] {
  const end = barBoundary(bars, Date.parse(endTime), true) || Math.min(count, bars.length);
  return bars.slice(Math.max(0, end - count), end);
}

export function chartRangeWindow(bars: Bar[], days: number, previousEnd: string | null, pinnedTime: string | null) {
  const latest = bars.at(-1);
  if (!latest || !days) return null;
  const end = pinnedTime ? Date.parse(pinnedTime) + days * dayMs / 2 : Date.parse(previousEnd ?? latest.time);
  const index = Math.max(0, barBoundary(bars, end, true) - 1);
  const bar = bars[index];
  return bar === latest ? null : {endTime:bar.time, days};
}

export function barDate(bar: Bar, intraday=false): string { if(intraday) return new Date(bar.time).toISOString().slice(0,16).replace('T',' ')+' UTC'; return bar.sessionDate || bar.time.slice(0, 10); }

/** Show the actual series bounds when the available history is shorter than the selected window. */
export function chartCoverageNote(available: Bar[], days: number, intraday = false): string | null {
  const first = available[0], last = available.at(-1);
  if (!days || !first || !last) return null;
  const start = Date.parse(first.time), end = Date.parse(last.time);
  // A regular daily series may start one trading day after the cutoff. Allow a
  // weekend/holiday gap at the beginning so it doesn't look like missing data.
  const tolerance = intraday ? 0 : Math.min(days, 7) * dayMs;
  if (end - start >= days * dayMs - tolerance && first !== last) return null;
  const from = barDate(first, intraday), to = barDate(last, intraday);
  return first === last ? `目前仅有一根已收盘行情 · ${from}` : `现有历史较短 · ${from} 至 ${to}`;
}

/** Price change between the first and last visible close. */
export function chartCloseChange(bars: Bar[]): string | null {
  const first = bars[0], last = bars.at(-1);
  if (bars.length < 2 || !first || !last) return null;
  const change = new Decimal(last.close).minus(first.close).div(first.close).mul(100);
  return change.toSignificantDigits(12).toFixed();
}

export function selectedBarIndex(bars: Bar[], activeTime: string | null): number {
  if (!activeTime) return bars.length - 1;
  const index = barBoundary(bars, Date.parse(activeTime));
  return bars[index]?.time === activeTime ? index : bars.length - 1;
}

export function stepChartSelection(bars: Bar[], visible: Bar[], time: string, direction: -1 | 1) {
  if (!visible.length) return undefined;
  const next = selectedBarIndex(visible, time) + direction;
  if (visible[next]) return { bar: visible[next] };
  const end = selectedBarIndex(bars, visible.at(-1)!.time);
  const target = next < 0 ? end - visible.length : end + 1;
  const bar = bars[target];
  if (!bar) return undefined;
  const nextEnd = end + direction;
  return {bar, viewport: nextEnd === bars.length - 1 ? null : {endTime: bars[nextEnd].time, count: visible.length}};
}

export type Resolution = 'day'|'week'|'month'|'auto';
export function resolvePeriod(choice:Resolution,width:number,bars:Bar[],range:number):Exclude<Resolution,'auto'> {
  if(choice!=='auto') return choice;
  const count=limitChartBars(bars,range).length;
  const readable=Math.max(36,Math.floor((width-76)/4.2));
  return count<=readable?'day':count<=readable*5?'week':'month';
}
export function periodKey(bar:Bar,period:Resolution) {
  const d=bar.sessionDate ?? bar.time.slice(0,10);
  if(period==='month') return d.slice(0,7);
  if(period!=='week')return d;
  const t=Date.parse(d);
  return new Date(t-((new Date(t).getUTCDay()+6)%7)*dayMs).toISOString().slice(0,10);
}
export function rollBars(daily:Bar[],period:Resolution) {
  if(period==='day'||period==='auto')return daily;
  const result:Bar[]=[];
  let previous='';
  for(const bar of daily) {
    const key=periodKey(bar,period);
    if(previous!==key) {
      result.push({...bar});previous=key;continue;
    }
    const item=result.at(-1)!;
    if(+bar.high>+item.high)item.high=bar.high;
    if(+bar.low<+item.low)item.low=bar.low;
    item.time=bar.time;item.sessionDate=bar.sessionDate;item.close=bar.close;
    item.volume=item.volume!==undefined && bar.volume!==undefined ? String(+item.volume + +bar.volume):undefined;
  }
  return result;
}
export function windowIndices(bars:Bar[],shown:Bar[]) {
  if (!shown.length)return {start:0,end:0};
  return {start:selectedBarIndex(bars,shown[0].time),end:selectedBarIndex(bars,shown.at(-1)!.time)};
}

// Locate boundaries on the candles actually plotted. Uniform calendar-day
// arithmetic would put a label on a holiday or in a trading suspension.
export function timeTicks(bars: Bar[], width: number, intraday=false) {
  const ticks: {index:number;label:string}[]=[];
  if(bars.length<4 || width<244)return ticks;
  const first=barDate(bars[0],intraday),last=barDate(bars.at(-1)!,intraday);
  const days=(Date.parse(last.slice(0,10))-Date.parse(first.slice(0,10)))/dayMs;
  const slots=Math.min(18,Math.max(1,Math.floor((width-142)/90)));
  const perSlot=days/slots;
  const years=perSlot>220 || days>1800;
  const months=!years && (perSlot>24 || days>160);
  const step=years?(perSlot>1100?5:perSlot>480?2:1):months?(perSlot>120?6:perSlot>62?3:perSlot>36?2:1):1;
  const x=(index:number)=>(index+.5)*width/bars.length;
  const place=(index:number,label:string,edge=106)=>{
    const prev=ticks.at(-1);
    if(x(index)<edge || x(index)>width-edge || (prev && (label===prev.label || x(index)-x(prev.index)<83)))return;
    ticks.push({index,label});
  };
  if(years||months){
    let prev=first;
    for(let i=1;i<bars.length-1;i++){
      const date=barDate(bars[i],intraday);
      if(years && date.slice(0,4)!==prev.slice(0,4) && +date.slice(0,4)%step===0)place(i,date.slice(0,4));
      if(months && date.slice(0,7)!==prev.slice(0,7) && (+date.slice(5,7)-1)%step===0)place(i,date.slice(0,7));
      prev=date;
    }
  }else{
    const n=Math.min(slots,bars.length-2);
    for(let k=1;k<=n;k++) {
      const i=Math.round(k*(bars.length-1)/(n+1));
      const date=barDate(bars[i],intraday);
      place(i,intraday?date.slice(days?5:11,16):date.slice(5,10),intraday&&days?131:106);
    }
  }
  if(!ticks.length && width>=250){
    const mid=Math.floor(bars.length/2),date=barDate(bars[mid],intraday);
    place(mid,intraday?date.slice(days?5:11,16):date.slice(0,years||months?7:10),intraday&&days?131:106);
  }
  return ticks;
}
