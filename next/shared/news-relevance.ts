import type {Instrument, NewsItem} from './contracts.ts';
import { newsHeadline, newsPreview } from './news-preview.ts';

function has(text:string,key:string) {
  key=key.trim().toLowerCase();
  if(key.length<2)return false;
  return /^[a-z0-9.$:-]+$/i.test(key)
    ? new RegExp(`(^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}([^a-z0-9]|$)`,'i').test(text)
    : text.includes(key);
}
const isApple=(instrument:Instrument)=>instrument.market==='us' && instrument.symbol.split(':').at(-1)?.toUpperCase()==='AAPL';
const isMainlandIndex=(instrument:Instrument)=>instrument.market==='cn' && instrument.type==='index';
const isMainlandFund=(instrument:Instrument)=>instrument.market==='cn' && instrument.type==='etf';
const symbolCode=(instrument:Instrument)=>instrument.symbol.split(':').at(-1)!;
const isBareCode=(word:string)=>/^\d{6}$/.test(word.normalize('NFKC').trim());

const cryptoNames: Record<string, string[]> = {
  BTC: ['Bitcoin', '比特币'],
  ETH: ['Ethereum', 'Ether', '以太坊', '以太币'],
  SOL: ['Solana', '索拉纳'],
  DOGE: ['Dogecoin', '狗狗币'],
  XRP: ['Ripple', '瑞波币'],
};
const independentClauses = /[;；。!?！？\n]|\.(?=\s|$)|\b(?:but|whereas|while|meanwhile|separately)\b|但(?:是)?|与此同时/iu;
const comparison = /\b(?:outpac(?:e[sd]?|ing)|(?:outperform|underperform)(?:s|ed|ing)?|compar(?:e[sd]?|ing)\s+(?:to|with)|in\s+comparison\s+(?:to|with))\b|跑赢|跑輸|跑输|相较(?:于)?|相較(?:於)?|相比(?:于)?/iu;

type Article = Pick<NewsItem,'title'|'content'> & Partial<Pick<NewsItem,'source'>>;

function cryptoArticleMatches(item: Article, instrument: Instrument): boolean {
  const pair = symbolCode(instrument).toUpperCase();
  const quote = instrument.currency.toUpperCase();
  const base = instrument.priceId.toUpperCase().match(/^([A-Z0-9]{2,16})[-/][A-Z0-9]{2,16}$/)?.[1]
    ?? (pair.endsWith(quote) ? pair.slice(0, -quote.length) : pair);
  const aliases = [...new Set([base,pair,instrument.priceId,...(cryptoNames[base] ?? [instrument.name])])];
  const headline = newsHeadline(item.title, item.source);
  const excerpt = newsHeadline(newsPreview(item.title, item.content, item.source), item.source);
  // A comparison can name another asset without reporting a development about it.
  return `${headline}\n${excerpt}`.normalize('NFKC').toLowerCase().split(independentClauses).some(clause => {
    const reference = clause.search(comparison);
    const claim = reference < 0 ? clause : clause.slice(0, reference);
    return aliases.some(alias => has(claim, alias));
  });
}

export function relevantToInstrument(text:string,instrument:Instrument):boolean {
  const lower=text.normalize('NFKC').toLowerCase();
  const code=symbolCode(instrument);
  const keys=[instrument.name,code,...instrument.newsKeywords];
  if(isMainlandIndex(instrument)) {
    // Mainland indices share six-digit codes with listed companies on other exchanges.
    const shanghai=instrument.symbol.startsWith('SSE:');
    const qualified=isBareCode(code) ? [instrument.symbol, shanghai ? `sh${code}` : `sz${code}`, shanghai ? `${code}.ss` : `${code}.sz`, ...(shanghai ? [`${code}.sh`] : [])] : [];
    return [...keys.filter(key=>!isBareCode(key)),...qualified].some(key=>has(lower,key));
  }
  if(!isApple(instrument))return keys.some(key=>has(lower,key));
  // The stock identity is unambiguous; the bare company name is not.
  if(has(lower,'AAPL')||/苹果公司|苹果股票|苹果股价|apple inc\b/.test(lower))return true;
  if(keys.filter(key=>!['苹果','apple'].includes(key.trim().toLowerCase())).some(key=>has(lower,key)))return true;
  return (has(lower,'苹果')||has(lower,'apple')) && /iphone|ipad|macbook|\bmac\b|\bearnings\b|\bshares\b|\bstock\b|\brevenue\b|\bantitrust\b|tim cook|ios\b|app store|apple watch|airpods|库克|智能手机|财报|市值|回购|纳斯达克/.test(lower);
}

function conflictsWithFundNotice(item:Pick<NewsItem,'title'>,instrument:Instrument):boolean {
  if (!isMainlandIndex(instrument) && !isMainlandFund(instrument)) return false;
  const notice=item.title.normalize('NFKC').match(/^[^:]{0,70}ETF[^:]{0,38}\(\s*(\d{6})(?:\.(?:SH|SS|SZ))?\s*\)\s*:\s*(.*)/i);
  if (!notice || notice[1]===symbolCode(instrument) || !/基金产品资料概要|基金招募说明书|(?:基金|资产)管理有限公司关于|申购、?赎回代办券商/.test(notice[2])) return false;
  // Notices for another fund's administration can share a sector or benchmark name.
  return !(isMainlandIndex(instrument) ? relevantToInstrument(notice[2],instrument) : has(notice[2],symbolCode(instrument)));
}

export function articleMatchesInstrument(item:Article,instrument:Instrument):boolean {
  if (instrument.type === 'crypto') return cryptoArticleMatches(item,instrument);
  return relevantToInstrument(`${item.title} ${item.content ?? ''}`,instrument) && !conflictsWithFundNotice(item,instrument);
}

export function storedArticleMatchesInstrument(item:Article,instrument:Instrument):boolean {
  return instrument.type === 'crypto' || isApple(instrument) || isMainlandIndex(instrument)
    ? articleMatchesInstrument(item,instrument)
    : !conflictsWithFundNotice(item,instrument);
}

export function newsSearchWords(instrument:Instrument):string[] {
  const words=isApple(instrument)
    ? ['AAPL','苹果公司',...instrument.newsKeywords.filter(key=>!['苹果','apple'].includes(key.trim().toLowerCase()))]
    : isMainlandIndex(instrument)
      ? [instrument.name,...instrument.newsKeywords,instrument.symbol].filter(word=>!isBareCode(word))
      : [instrument.name,...instrument.newsKeywords];
  return [...new Set(words)].filter(Boolean).slice(0,3);
}
