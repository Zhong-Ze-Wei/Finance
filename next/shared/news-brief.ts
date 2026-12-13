import type { Instrument, NewsItem, NewsSource } from './contracts.ts';
import { newsHeadline, newsPreview } from './news-preview.ts';
import { articleMatchesInstrument } from './news-relevance.ts';

export interface NewsBrief {
  id: string;
  title: string;
  source: string;
  publishedAt: string;
  sector?: boolean;
}

export interface NewsArticle {
  item: NewsItem;
  related: Array<NewsSource & {title?: string}>;
  similarHeadlines?: boolean;
}

const marketPageTitle = /(?:价格、走势、市值和最新消息|价格(?:走势图|图表)、市值和最新消息|股价、报价、走势图(?:和|及)新闻|price[,]? (?:chart[,]? )?market cap[,]? and (?:latest )?news|stock price[,]? (?:quote[,]? )?chart[,]? and news)\s*$/iu;
const fundCodes = /(?:ETF.{0,36}?\(\s*|\b(?:SSE|SZSE):|\bsh|\bsz)(\d{6})(?:\.(?:SH|SS|SZ))?(?!\d)/giu;
const sectorBreadth = /板块|板塊|行业动态|行業動態|集体|集體|多只|多隻|多数|多數|全线|全線|产业指数|產業指數|科技主线|科技主線/u;

export function newsResearchBrief(item: NewsItem, instrument: Instrument): { brief: NewsBrief; highlight: boolean } {
  const title = newsHeadline(item.title, item.source);
  const headline = title.normalize('NFKC');
  let sector = false;
  let highlight = !marketPageTitle.test(headline);
  if (instrument.market === 'cn' && instrument.type === 'etf') {
    const code = instrument.symbol.split(':').at(-1) ?? '';
    const excerpt = newsPreview(item.title,item.content,item.source).normalize('NFKC');
    const codes = Array.from(headline.matchAll(fundCodes), match => match[1]);
    const exact = /^\d{6}$/.test(code) && (codes.includes(code) || new RegExp(`(^|[^0-9])${code}(?=$|[^0-9])`).test(`${headline} ${excerpt}`));
    if (!exact) {
      sector = true;
      highlight = highlight && !codes.length && sectorBreadth.test(headline) && articleMatchesInstrument(item,instrument);
    }
  }
  return {brief:{id:item.id,title,source:item.source,publishedAt:item.publishedAt??item.receivedAt,...(sector&&{sector})},highlight};
}

export function newsBrief(item: NewsItem, instrument: Instrument, now: Date): NewsBrief | null {
  const age = now.getTime() - Date.parse(item.publishedAt ?? '');
  if (!Number.isFinite(age) || age < -3_600_000 || age > 14 * 86_400_000) return null;
  const {brief,highlight}=newsResearchBrief(item,instrument);
  return highlight ? brief : null;
}
