import type { Bar, Instrument, NewsItem } from '../shared/contracts.ts';
import { newsBrief, type NewsArticle, type NewsBrief } from '../shared/news-brief.ts';
import { bundleSimilarHeadlines, groupedNewsSources, groupNewsItems } from '../shared/news-groups.ts';
import { newsTime } from '../shared/news-query.ts';
import { storedArticleMatchesInstrument } from '../shared/news-relevance.ts';
import { supportsNewsPriceContext } from '../shared/news-price-context.ts';
import { AppError, textField } from './domain.ts';
import { newsArchivePage } from './news-archive.ts';
import { savedNewsPriceContext } from './news-price-context.ts';
import type { Store } from './store.ts';

function scopedInstrument(store: Store, input: unknown) {
  const id = textField(input, '标的编号', 200);
  const instrument = store.get<Instrument>('instruments',id);
  if (!instrument) throw new AppError('标的不存在',404);
  return instrument;
}

const grouped = (items: NewsItem[]) => bundleSimilarHeadlines(groupNewsItems(items));
const recent = (store: Store, instrument: Instrument, timezone: string) =>
  newsArchivePage(store,{instrumentId:instrument.id,limit:'32'},timezone,false).items;

export function assetNewsBrief(store: Store, input: unknown, timezone: string, now: Date, limit=3): {items: NewsBrief[]} {
  const instrument = scopedInstrument(store,input);
  const items = recent(store,instrument,timezone);
  const prepared = new Map<string,NewsBrief>();
  const relevant = items.filter(item=>{
    const brief = newsBrief(item,instrument,now);
    if (brief) prepared.set(item.id,brief);
    return Boolean(brief);
  });
  const highlights = [...grouped(relevant).values()].map(([item])=>item);
  highlights.sort((a,b)=>Number(Boolean(prepared.get(a.id)?.sector))-Number(Boolean(prepared.get(b.id)?.sector)) || newsTime(b)-newsTime(a));
  return {items:highlights.slice(0,limit).map(item=>prepared.get(item.id)!)};
}

export function assetNewsArticle(store: Store, input: unknown, id: string, timezone: string): NewsArticle {
  const instrument = scopedInstrument(store,input);
  const item = findAssetNewsArticle(store,instrument,id);
  if (!item) throw new AppError('当前标的下找不到这篇报道',404);
  const sample = recent(store,instrument,timezone);
  const matching = [...grouped(sample.some(report=>report.id===id)?sample:[item,...sample])].find(([,reports])=>reports.some(report=>report.id===id));
  return {
    item,
    related:groupedNewsSources(matching?.[1]??[item]).filter(source=>source.url!==item.url),
    ...(matching?.[0].startsWith('headline:')&&{similarHeadlines:true}),
  };
}

export function findAssetNewsArticle(store: Store, instrument: Instrument, id: string): NewsItem | undefined {
  const item = store.get<NewsItem>('newsItems',id);
  if (item?.instrumentIds.includes(instrument.id) && storedArticleMatchesInstrument(item,instrument)) return item;
}

export function assetNewsPriceContext(store: Store, input: unknown, id: string, at: Date, readBars: (instrument: Instrument) => Bar[]) {
  const instrument = scopedInstrument(store,input);
  const item = findAssetNewsArticle(store,instrument,id);
  if (!item || !supportsNewsPriceContext(instrument)) throw new AppError('当前标的下找不到这篇报道的行情对照',404);
  return savedNewsPriceContext(instrument, readBars(instrument), item.publishedAt, at);
}
