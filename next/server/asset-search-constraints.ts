import type { Market } from '../shared/contracts.ts';

const nasdaq100 = /(?:纳斯达克|纳指|\bNasdaq)[\s-]*100|纳100(?=\s*(?:ETF|基金))|\bNDX\b/i;
const nasdaqComposite = /(?:纳斯达克|纳指)\s*(?:综合指数|综指)|\bNasdaq\s+Composite\b/i;
const csi300 = /沪深\s*300|\bCSI\s*300\b/i;
const sp500 = /(?:标普|標普|标准普尔|標準普爾)\s*500|\bS\s*(?:&|and)\s*P\s*500\b|\bSP\s*500\b/i;
const benchmarkNames = [
  /恒生科技|\bHang\s+Seng\s+Tech\b/i,
  csi300,
  /中证\s*500|\bCSI\s*500\b/i,
  nasdaq100,
  nasdaqComposite,
  sp500,
];
const fundVariants = [
  /等权|equal[- ]weight/i,
  /低波|low[- ]volatility/i,
  /前\s*30|\btop\s*30\b/i,
  /缓冲|\bbuffer(?:ed)?\b/i,
  /对冲|\bhedged\b/i,
  /\bESG\b|可持续/i,
];

// The issuers spell out NDX in their product summaries. The exchange quote
// can abbreviate it to “纳指ETF”; only accept the abbreviation for known codes.
const nasdaq100FundNames: Readonly<Record<string,string>> = {
  sh513100:'国泰纳斯达克100ETF',
  sz159941:'广发纳斯达克100ETF',
  sz159696:'易方达纳斯达克100ETF',
  sh513300:'华夏纳斯达克100ETF',
  sz159632:'华安纳斯达克100ETF',
  sh513110:'华泰柏瑞纳斯达克100ETF',
};
const csi300FundNames: Readonly<Record<string,string>> = {
  sh510300:'华泰柏瑞沪深300ETF',
  sh510330:'华夏沪深300ETF',
  sz159919:'嘉实沪深300ETF',
  sh510310:'易方达沪深300ETF',
  sh515330:'天弘沪深300ETF',
};
const sp500FundNames: Readonly<Record<string,string>> = {
  sh513500:'博时标普500ETF',
  sh513650:'南方标普500ETF',
  sz159655:'华夏标普500ETF',
  sz159612:'国泰标普500ETF',
};
const ultraQqq = {name:'ProShares Ultra QQQ · Nasdaq-100 每日2倍做多 ETF',symbol:'NYSEARCA:QLD',ohlcId:'QLD',type:'etf'};

function cryptoConstraints(text:string, fund:boolean) {
  const upper=text.toUpperCase();
  const pairs=new Set([...upper.matchAll(/\b([A-Z0-9]{2,20})\s*[-/]\s*(USDT|USDC|USD|BTC|ETH)\b|\b([A-Z0-9]{2,20}?)(USDT|USDC)\b/g)]
    .map(match=>`${match[1]||match[3]}-${match[2]||match[4]}`));
  const namedCoins=[['BTC',/比特币|\b(?:BTC|BITCOIN)\b/i],['ETH',/以太坊|\b(?:ETH|ETHEREUM)\b/i],
    ['DOGE',/狗狗币|\bDOGE(?:COIN)?\b/i],['BNB',/币安币|\bBNB\b/i]] as const;
  const names=namedCoins.filter(([,pattern])=>pattern.test(text)).map(([name])=>name);
  const derivative=/永续|合约|期货|期权|\b(?:PERPETUAL|SWAP|FUTURES?|OPTIONS?)\b/i;
  const hasDerivative=derivative.test(text.replace(/(?:不(?:是|要|含|看|找)|排除|非|\b(?:no|not)\b)\s*(?:永续(?:合约)?|合约|期货|期权|perpetual|swap|futures?|options?)/gi,''));
  const venue=/币安(?!币|链)|\bBINANCE\b/i.test(text) ? 'Binance' : /欧易|\bOKX\b/i.test(text) ? 'OKX' : undefined;
  const quotes=new Set(upper.match(/\b(?:USDC|USDT|USD)\b/g) || []);
  const otherQuote=upper.match(/\b(BTC|ETH)\s*(?:报价|计价|结算)/)?.[1];
  if (otherQuote) quotes.add(otherQuote);
  const currency=quotes.size===1 ? [...quotes][0] : undefined;
  const crypto=!fund && Boolean(pairs.size || venue || /现货|加密货币|虚拟币|数字资产/.test(text) && names.length
    || /加密货币|虚拟币|数字资产|比特币|以太坊|狗狗币|币安币/.test(text) || hasDerivative && names.length);
  if (!crypto) return null;
  const pair=pairs.size===1 ? [...pairs][0] : pairs.size===0 && names.length===1 && currency ? `${names[0]}-${currency}` : undefined;
  return {pair,currency:pair?.split('-')[1] ?? currency,venue,derivative:hasDerivative};
}

function leverage(text: string) {
  const normalized = text.normalize('NFKC');
  const long = /做多|多[头頭]|倍\s*多|\b(?:long|bull)\b/i.test(normalized);
  const short = /做空|空[头頭]|倍\s*空|反向|\b(?:short|bear|inverse)\b/i.test(normalized);
  const digits = '零一二三四五六七八九';
  const chinese = [...normalized.matchAll(/([一二两三四五六七八九])倍/g)]
    .map(match => digits.indexOf(match[1].replace('两', '二')));
  const numeric = [...normalized.matchAll(/(^|[^\w.])([+−-]?\d+(?:\.\d+)?)\s*(?:倍|[x×](?![a-z]))/gi)]
    .map(match => Number(match[2].replace('−', '-')));
  const multiples = new Set([...chinese, ...numeric.map(Math.abs)]);
  const inverse = short || numeric.some(value => value < 0);
  const positive = long || (!inverse && /槓桿|杠杆|\bleveraged\b/i.test(normalized) && multiples.size === 1);
  return {
    direction: inverse === positive ? undefined : inverse ? 'short' : 'long',
    multiple: multiples.size === 1 ? [...multiples][0] : undefined,
  } as const;
}

export function assetSearchConstraints(query: string) {
  const normalized = query.normalize('NFKC');
  const etf = /(?:^|[^a-z])ETFs?(?![a-z])|交易型开放式基金/i.test(normalized);
  const fund = etf || /场内\s*基金|\bLOF\b/i.test(normalized);
  const markets: [Market, RegExp, RegExp][] = [
    ['cn', /(?:A\s*股|沪深|上交所|深交所)\s*(?:上市(?!公司)|场内|挂牌|ETF)|在\s*A\s*股\s*(?:能|可|可以)?\s*(?:买到|买入|交易)/i, /^\s*A\s*股/i],
    ['hk', /(?:香港|港交所|港股)\s*(?:上市(?!公司)|场内|挂牌|ETF)|在\s*(?:港股|香港)\s*(?:能|可|可以)?\s*(?:买到|买入|交易)|\bHong Kong[- ]listed\b/i, /^\s*港股/],
    ['us', /(?:美国|美股)\s*(?:上市(?!公司)|场内|挂牌|ETF)|在\s*(?:美股|美国)\s*(?:能|可|可以)?\s*(?:买到|买入|交易)|\b(?:US|U\.S\.)[- ]listed\b/i, /(?:^\s*|找\s*|搜索\s*)美股/],
  ];
  const listingMarkets = markets.filter(([, listing]) => listing.test(normalized));
  const matchingMarkets = listingMarkets.length ? listingMarkets : markets.filter(([, , mention]) => mention.test(normalized));
  const market = matchingMarkets.length === 1 ? matchingMarkets[0][0] : undefined;
  const counter = normalized.match(/(美元|人民币|港元|港币|USD|HKD|CNY|RMB)\s*柜台/i)?.[1].toUpperCase();
  const currency = /^(USD|美元)$/.test(counter ?? '') ? 'USD'
    : /^(CNY|RMB|人民币)$/.test(counter ?? '') ? 'CNY' : counter ? 'HKD' : undefined;
  const benchmarks = fund ? benchmarkNames.filter(pattern => pattern.test(normalized)) : [];
  const exposure = etf ? leverage(normalized) : {direction:undefined,multiple:undefined};
  const colloquialNasdaq = benchmarks.length===0 && etf && exposure.multiple!==undefined && /纳指/.test(normalized) &&
    !/综[合指]|综合|等权|科技行业|全市场/.test(normalized);
  const benchmark = benchmarks.length===1 ? benchmarks[0] : colloquialNasdaq ? nasdaq100 : undefined;
  const broad = Boolean(benchmark && !normalized.replace(benchmark,'').replace(/跟踪|追踪|追蹤|挂钩|场内|A\s*股|沪深|上交所|深交所|港股|香港|美股|美国|上市|ETF|基金|能在|在|买到|可以|的|[\s,，。?？]/gi,''));
  const variants = benchmark ? fundVariants.filter(pattern=>pattern.test(normalized)) : [];
  const issuers = benchmark===nasdaq100 ? ['国泰','广发','易方达','华夏','华安','华泰柏瑞']
    : benchmark===sp500 ? ['博时','南方','华夏','国泰'] : [];
  const issuer = issuers.find(name=>normalized.includes(name));
  const crypto=cryptoConstraints(normalized,fund);
  const referenceFunds=variants.length ? undefined : benchmark===nasdaq100 ? {index:'纳斯达克 100',names:nasdaq100FundNames}
    : benchmark===csi300 ? {index:'沪深 300',names:csi300FundNames}
    : benchmark===sp500 ? {index:'标普 500',names:sp500FundNames} : undefined;
  const listingMarket=market ?? (benchmark===csi300 && /场内/.test(normalized) ? 'cn' : undefined);
  const reviewedLeveragedFund = listingMarket==='us' && benchmark===nasdaq100 && exposure.multiple===2 &&
    exposure.direction==='long' && !issuer && !variants.length
    ? {...ultraQqq,
      matchReason:colloquialNasdaq?'按纳斯达克 100 理解，发行商目标为指数每日表现的两倍':'发行商目标为纳斯达克 100 指数每日表现的两倍'} : null;
  return { etf, fund, market:crypto ? 'crypto' as const : listingMarket, currency:crypto?.currency ?? currency,
    benchmark,broad,issuer,crypto,referenceFunds,reviewedLeveragedFund,variants,...exposure };
}

export function verifiedFundName(priceId:string,name:string|undefined) {
  if (!name) return name;
  if (sp500FundNames[priceId] && (sp500.test(name) || /^(?:标普|標普)ETF(?:基金|南方|博时|华夏|国泰)?$/i.test(name) ||
    (priceId==='sz159612' && name==='国泰标普'))) return sp500FundNames[priceId];
  if (nasdaq100FundNames[priceId] && (name === '纳斯达克' ||
    /纳指|纳斯达克|纳100/i.test(name) && /ETF|QDII/i.test(name))) return nasdaq100FundNames[priceId];
  if (csi300FundNames[priceId] && (csi300.test(name) || /^(?:(?:HS)?300ETF|ETF300|华夏300)$/i.test(name))) return csi300FundNames[priceId];
  if (priceId==='QQQ' && /\bInvesco\b.*\bQQQ\b/i.test(name)) return 'Invesco QQQ Nasdaq-100 ETF';
  if (priceId==='QLD' && /\bProShares\s+Ultra\s+QQQ\b/i.test(name)) return ultraQqq.name;
  return name;
}

export function verifiedFundSymbol(priceId:string, name:string|undefined, symbol:string) {
  return priceId===ultraQqq.ohlcId && name===ultraQqq.name ? ultraQqq.symbol : symbol;
}

export function matchesFundName(name: string | undefined, constraints: ReturnType<typeof assetSearchConstraints>) {
  if (!constraints.benchmark && !constraints.direction && constraints.multiple === undefined) return true;
  if (!name) return false;
  if (constraints.benchmark && !constraints.benchmark.test(name.normalize('NFKC'))) return false;
  if (constraints.issuer && !name.includes(constraints.issuer)) return false;
  const actual = leverage(name);
  if (constraints.variants.some(pattern=>!pattern.test(name))) return false;
  if (constraints.broad && (fundVariants.some(pattern=>pattern.test(name)) ||
    actual.direction==='short' || (actual.multiple ?? 1)>1)) return false;
  return (!constraints.direction || actual.direction === constraints.direction) &&
    (constraints.multiple === undefined || actual.multiple === constraints.multiple);
}
