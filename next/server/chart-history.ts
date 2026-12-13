import type { Bar, Instrument } from '../shared/contracts.ts';
import type { Store } from './store.ts';

type HistoryPage = { before: string; bars: Bar[]; received?:number; pair?:string };
type History = { id: string; pages: HistoryPage[] };
export function rememberOlderDailyPage(store: Store, {id,market,priceId}: Pick<Instrument,'id'|'market'> & Partial<Pick<Instrument,'priceId'>>, before: string, bars: Bar[], at=Date.now()) {
  if (!bars.length) return;
  const retainedPages = market==='crypto' ? 18 : 4;
  store.transaction(() => {
    const previous = store.get<History>('olderDailyPages', id)?.pages ?? [];
    const page={before,bars,...(market==='crypto' && priceId && {received:at,pair:priceId})};
    const pages = [page, ...previous.filter(p => p.before !== before && (!p.pair || p.pair===priceId))].slice(0, retainedPages);
    store.put('olderDailyPages', { id, pages });
  });
}

// Reuse only recently fetched, adjacent closed UTC days from this workspace.
// A one-day shift of the front page should not redownload an entire decade.
export function cachedCryptoBars(store:Store,{id,priceId}:Pick<Instrument,'id'|'priceId'>,before:string,at:number) {
  const pages=store.get<History>('olderDailyPages',id)?.pages??[];
  const day=86_400_000;
  const seen=new Map<string,Bar>();
  for(const page of pages) {
    if(!page.received || page.pair!==priceId || page.received>at || at-page.received>3*day)continue;
    for(const candle of page.bars)if(candle.time<before&&!seen.has(candle.time))seen.set(candle.time,candle);
  }
  const bars:Bar[]=[];
  const cursor=Date.parse(before);
  for(let i=1;i<=seen.size;i++) {
    const next=seen.get(new Date(cursor-i*day).toISOString());
    if(!next)break;
    bars.push(next);
  }
  return bars.reverse();
}

export function dailyPageForAnchor(store: Store, id: string, anchor: string, recent: Bar[]): Bar[] {
  const pages = store.get<History>('olderDailyPages', id)?.pages ?? [];
  const page = pages.find(page => page.bars.some(bar => bar.time === anchor));
  if (!page) return [];

  // Extend the sample only across a boundary the chart actually loaded.
  const following = recent.some(bar => bar.time === page.before) ? recent
    : pages.find(other => other !== page && other.bars.some(bar => bar.time === page.before))?.bars;
  const start = following?.findIndex(bar => bar.time === page.before) ?? -1;
  return following && start >= 0 ? [...page.bars, ...following.slice(start, start + 11)] : page.bars;
}

export function dailyBarsAroundTime(store: Store, id: string, instant: string, recent: Bar[]) {
  const time = Date.parse(instant);
  if (recent.length && time >= Date.parse(recent[0].time)) return recent;
  const pages = store.get<History>('olderDailyPages', id)?.pages ?? [];
  const page = pages.find(page => page.bars.length && time>=Date.parse(page.bars[0].time) && time<Date.parse(page.before));
  return page ? dailyPageForAnchor(store,id,page.bars.at(-1)!.time,recent) : recent;
}

import type { MarketBook } from './discovery/book.ts';
import { loadHistory,readPublicData,toBar,validDay,closedCutoff } from './discovery/sources.ts';
import { fetchBars } from './market.ts';

const cnInflight=new Map<string,ReturnType<typeof loadHistory>>();
async function historicalWindow(id:string,before:string,fetchImpl?:typeof fetch) {
  const end = new Date(Date.parse(before)-86400_000).toISOString().slice(0,10);
  const from = new Date(Date.parse(end)-729*86400_000).toISOString().slice(0,10);
  const data=JSON.parse((await readPublicData('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+id+',day,'+from+','+end+',640,','https://gu.qq.com/',{fetchImpl,signal:AbortSignal.timeout(6500)})).toString());
  const value=data?.data?.[id]?.day;
  if(data?.code!==0 || !Array.isArray(value)) throw new Error('历史页未返回');
  const bars:Bar[]=[];
  for(const line of value) {
    const [day,o,c,h,l,v]=line;
    if(!validDay(day) || day<from || day>end || day<=(bars.at(-1)?.sessionDate ?? '') ||
      ![o,c,h,l,v].every(n=>Number.isFinite(+n) && +n>0) || +h<Math.max(+o,+c) || +l>Math.min(+o,+c)) continue;
    bars.push({time:day+'T07:00:00.000Z',sessionDate:day,open:o,close:c,high:h,low:l,volume:String(+v*100)});
  }
  return bars;
}
export async function mainlandPage(book:MarketBook,instrument:Instrument,before:string,now:Date,fetchImpl?:typeof fetch) {
  const id=instrument.priceId;
  const current=book.packet(id);
  const cutoff=closedCutoff(now);
  const established=current.profile?.value.established??'1990-01-01';
  if(before.slice(0,10)<=established)return {bars:[],exhausted:true};
  const select=(rows:NonNullable<typeof current.history>['value']['rows'])=>rows.filter(r=>r.day<before.slice(0,10) && r.day<=cutoff && r.day>=established).map(toBar);
  const stored=current.history;
  if(stored) {
    const bars=select(stored.value.rows);
    if(bars.length || stored.value.source==='eastmoney') return {bars,exhausted:stored.value.source==='eastmoney'};
  }
  const cache=book.archive(id);
  const old=cache.bars.filter(b=>b.time<before && b.time>=established);
  if(old.length||cache.complete)return {bars:old,exhausted:cache.complete};
  const key=id+':'+cutoff;
  try {
    const pending=cnInflight.get(key) ?? loadHistory(id,{fetchImpl,now,signal:AbortSignal.timeout(3500)});
    cnInflight.set(key,pending);
    const fresh=await pending;
    if(!stored || (fresh.rows.at(-1)!.day>=stored.value.rows.at(-1)!.day && fresh.rows[0].day<stored.value.rows[0].day)) {
      // The market updater owns the canonical packet. Do not replace its action
      // and adjusted-price series from an individual workspace request.
      if(!stored && instrument.type!=='etf') book.save({...current,history:{received:now.toISOString(),value:fresh}});
    }
    const bars=select(fresh.rows);
    if(stored || instrument.type==='etf')book.saveArchive(id,bars,true);
    return {bars,exhausted:true};
  } catch {
    try {
      const bars=(await historicalWindow(id,before,fetchImpl)).filter(b=>b.time>=established);
      const exhausted=!bars.length || established>=bars[0].sessionDate!;
      book.saveArchive(id,bars,exhausted);
      return {bars,exhausted};
    }catch{
      const retry=(await fetchBars(instrument,{fetchImpl,now:()=>now,backtestHistory:true})).filter(b=>b.time<before && b.time>=established && b.time.slice(0,10)<=cutoff);
      if(!retry.length) throw Object.assign(new Error('暂时没有更早的历史页，已保留当前视窗。'),{status:503,code:'HISTORY_BUSY'});
      book.saveArchive(id,retry,false);
      return {bars:retry,exhausted:false};
    }
  } finally { cnInflight.delete(key); }
}
