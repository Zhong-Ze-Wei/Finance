import type { Bar, Instrument } from '../shared/contracts.ts';
import type { Store } from './store.ts';

type HistoryPage = { before: string; bars: Bar[] };
type History = { id: string; pages: HistoryPage[] };
export function rememberOlderDailyPage(store: Store, {id,market}: Pick<Instrument,'id'|'market'>, before: string, bars: Bar[]) {
  if (!bars.length) return;
  const retainedPages = market==='crypto' ? 12 : 3;
  store.transaction(() => {
    const previous = store.get<History>('olderDailyPages', id)?.pages ?? [];
    const pages = [{ before, bars }, ...previous.filter(page => page.before !== before)].slice(0, retainedPages);
    store.put('olderDailyPages', { id, pages });
  });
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
