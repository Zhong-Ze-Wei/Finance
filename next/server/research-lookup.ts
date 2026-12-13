import type { Instrument } from '../shared/contracts.ts';
import { articleMatchesInstrument, newsSearchWords } from '../shared/news-relevance.ts';

export type ResearchSearch = {
  query: string;
  topic: 'news'|'general';
  instrument: Instrument;
  title?: string;
  comparisonTitles?: readonly string[];
  focus: string;
  savedUrls: string[];
  preferredDomains?: string[];
};
export type ResearchSnippet = {title:string; url:string; excerpt:string; institution?:true};
export type ResearchCandidate = Omit<ResearchSnippet,'institution'> & {score?:number};

const officialDomains = [
  'sec.gov','cftc.gov','federalreserve.gov','csrc.gov.cn','sse.com.cn','szse.cn','cninfo.com.cn','hkexnews.hk','hkex.com.hk',
];
const documentQuery = /公告|披露|监管|招募说明书|基金合同|说明书|备案|发行人|prospectus|filing|disclosure|shareholder letter/i;
const fundDocuments = /招募说明书|产品资料概要|基金合同|分红公告|收益分配公告|清算公告/gu;
const freshQuery = /新闻|今天|今日|近日|最近|刚刚|最新|为何(?:涨|跌)|为什么(?:涨|跌)|latest|recent|today|news/i;
const lookupInstructions = /^(?:请用.{0,24}(?:简短|引用)|依次引用|(?:请)?逐字保留|要求保留编号|cite (?:the )?(?:sources?|references?))/iu;
const wordSegmenter = new Intl.Segmenter('zh-CN',{granularity:'word'});
const stopWords = new Set('the a an on or to for about with of and why how what was were says latest prices price market stock news reports details ETF USDT today recent after before during since 是否 说明 如何 什么 哪些 这份 报道 新闻 这些 资料 原文 核对 看法 主题 第三方 相比 所选 本次 指标'.toLowerCase().split(' '));

function searchFocus(question: string) {
  return question.normalize('NFKC').replace(/https?:\/\/[^\s，。！？]+/gi,' ')
    .replace(/[【[]\s*(?:日线(?:\s*[0-9０-９]{1,2})?|(?:新闻|联网)\s*[0-9０-９]{1,2})\s*[】\]]/gu,' ')
    .split(/[。！？!?；;，,\n]/u)
    .filter(part=>!lookupInstructions.test(part.trim()))
    .join(' ').replace(/\s+/g,' ').trim();
}

export function planResearchSearch({instrument,question,title,comparisonTitles,publishedAt,now,savedUrls}: {
  instrument:Instrument; question:string; title?:string; comparisonTitles?:readonly string[]; publishedAt?:string; now:Date; savedUrls:string[];
}): ResearchSearch {
  const focus = searchFocus(question);
  const code = instrument.market==='crypto' ? instrument.priceId.split('-')[0] : instrument.symbol;
  const identity = [...new Set([instrument.name,code,...newsSearchWords(instrument)])].join(' ');
  const age = now.getTime()-Date.parse(publishedAt??'');
  const archived = Number.isFinite(age) && age>30*86_400_000;
  const topic = !archived && !documentQuery.test(focus) && (Boolean(title)||freshQuery.test(focus)) ? 'news' : 'general';
  const documentTypes = [...new Set(focus.match(fundDocuments)??[])];
  const cnFundDocuments = instrument.market==='cn' && instrument.type==='etf' && documentTypes.length>0;
  const eventHeadline = title && moneyAmounts(title).size>0;
  const query = cnFundDocuments
    ? [instrument.symbol.split(':').at(-1),instrument.name,...documentTypes].join(' ')
    : eventHeadline
      ? [title.slice(0,180),documentQuery.test(focus) ? 'company press release filing' : ''].filter(Boolean).join(' ')
      : [identity,title?.slice(0,170),focus.slice(0,comparisonTitles?.length ? 100 : 170) || (!title ? '新闻 报道' : ''),
        ...(comparisonTitles??[]).map(item=>item.slice(0,72))].filter(Boolean).join(' ').slice(0,380);
  return {query,topic,instrument,title,comparisonTitles,focus,savedUrls,...(cnFundDocuments&&{preferredDomains:['sse.com.cn','szse.cn','cninfo.com.cn']})};
}

function moneyAmounts(text: string) {
  const input = text.normalize('NFKC').replace(/,/g,'');
  const results = new Set<number>();
  for (const [,value,unit] of input.matchAll(/(?:US\s*)?\$\s*(\d+(?:\.\d+)?)\s*(billion|million|bn|mm|[bm])\b/gi)) {
    results.add(Math.round(Number(value)*(unit.toLowerCase().startsWith('b')?1e9:1e6)));
  }
  for (const [,value,unit] of input.matchAll(/(\d+(?:\.\d+)?)\s*(亿|万|百万)\s*(?:美元|美金)/g)) {
    results.add(Math.round(Number(value)*(unit==='亿'?1e8:unit==='百万'?1e6:1e4)));
  }
  return results;
}

function quoteOverview(title: string, host: string, pathname: string) {
  const text=title.normalize('NFKC');
  if (/(?:价格、走势、市值和最新消息|价格(?:走势图|图表)、市值和最新消息|股价、报价、走势图(?:和|及)新闻|\b(?:price|stock price),?\s+(?:charts?|quote),?\s+(?:(?:and|&)\s+)?(?:market cap|(?:latest )?news)|\bstock price, news, quote|\bprice today, .{0,40}\bmarket cap)/iu.test(text)) return true;
  return (host==='finance.yahoo.com' && /^\/quote\/[^/]+\/?$/i.test(pathname)) ||
    (host==='moomoo.com' && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?stock\/[^/]+\/?$/i.test(pathname)) ||
    (host==='etoro.com' && /^\/markets\/[^/]+\/?$/i.test(pathname)) ||
    (host==='coinmarketcap.com' && /^\/(?:[a-z]{2}\/)?currencies\/[^/]+\/?$/i.test(pathname)) ||
    (host==='coingecko.com' && /^\/[a-z-]+\/coins\/[^/]+\/?$/i.test(pathname));
}

function terms(text: string) {
  const normalized=text.normalize('NFKC').toLowerCase();
  return [...wordSegmenter.segment(normalized)].filter(word=>word.isWordLike)
    .map(word=>word.segment).filter(word=>word.length>=2 && !stopWords.has(word) && !/^\d+$/.test(word));
}

export function rankResearchSources(plan: ResearchSearch, candidates: ResearchCandidate[]): ResearchSnippet[] {
  const identity=new Set(terms([plan.instrument.name,...newsSearchWords(plan.instrument)].join(' ')));
  const headlineTerms=new Set(terms(plan.title??'').filter(word=>!identity.has(word)));
  const focusTerms=new Set([...headlineTerms,...terms(plan.focus),...(plan.comparisonTitles??[]).flatMap(terms)].filter(word=>!identity.has(word)));
  const fundCode=plan.instrument.market==='cn' && plan.instrument.type==='etf' && documentQuery.test(plan.focus)
    ? plan.instrument.symbol.match(/:(\d{6})$/)?.[1] : undefined;
  const fundIdentity=fundCode ? new RegExp(`(^|[^0-9])${fundCode}([^0-9]|$)`) : undefined;
  const documentTypes = plan.preferredDomains ? [...new Set(plan.focus.match(fundDocuments)??[])] : [];
  const eventAmounts = moneyAmounts(plan.title??'');
  return candidates.flatMap(candidate=>{
    const url=new URL(candidate.url);
    const host=url.hostname.replace(/^www\./,'');
    if (plan.savedUrls.includes(candidate.url) || quoteOverview(candidate.title,host,url.pathname)) return [];
    const material = `${candidate.title} ${candidate.excerpt}`.normalize('NFKC');
    if (fundIdentity && !fundIdentity.test(material)) return [];
    if (documentTypes.length && (/联接[基金A-C(（\s]|代办|代销|申购赎回清单/u.test(candidate.title)
      || /(?:增加|新增|变更).{0,24}代办|变更扩位/u.test(candidate.excerpt.slice(0,120))
      || !documentTypes.some(type=>candidate.title.includes(type) || (url.pathname.toLowerCase().endsWith('.pdf') && candidate.excerpt.slice(0,240).includes(type))))) return [];
    const candidateAmounts = eventAmounts.size ? moneyAmounts(material) : new Set<number>();
    const matchingAmounts = [...eventAmounts].filter(amount=>candidateAmounts.has(amount)).length;
    if (eventAmounts.size && !matchingAmounts) return [];
    const title=new Set(terms(candidate.title));
    const excerpt=new Set(terms(candidate.excerpt));
    const matches=[...focusTerms].filter(word=>title.has(word) || excerpt.has(word));
    const onAsset=articleMatchesInstrument({title:candidate.title,content:candidate.excerpt},plan.instrument);
    if (!onAsset && matches.length<2) return [];
    if (headlineTerms.size>=2 && !matches.some(word=>headlineTerms.has(word))) return [];
    const institution=officialDomains.some(domain=>host===domain || host.endsWith('.'+domain));
    const providerScore=Number.isFinite(candidate.score) ? Math.max(0,Math.min(1,candidate.score!)) : 0;
    const score=matches.reduce((sum,word)=>sum+(title.has(word)?3:1),0)+(onAsset?2:0)+(institution && matches.length?3:0)+matchingAmounts*8+providerScore;
    const snippet:ResearchSnippet={title:candidate.title,url:candidate.url,excerpt:candidate.excerpt,...(institution&&{institution:true})};
    return [{score,snippet}];
  }).sort((a,b)=>b.score-a.score).slice(0,6).map(item=>item.snippet);
}
