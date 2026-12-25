import {chartPeriods,type BarInterval} from '../shared/chart-periods.ts';
import { mainlandSinaSession } from '../shared/mainland-session.ts';
export type {BarInterval} from '../shared/chart-periods.ts';
import type { AiClient, AssetSearchCandidate, AssetSearchResult, Bar, Instrument, Market, Quote } from '../shared/contracts.ts';
import { ASSET_IDENTIFY_PROMPT, ASSET_IDENTIFY_WEB_PROMPT } from './asset-prompt.ts';
import { assetSearchConstraints, matchesFundName, verifiedFundName, verifiedFundSymbol } from './asset-search-constraints.ts';
import { parseJsonObject } from './ai.ts';

export class MarketError extends Error {
  code: string; status: number;
  instrumentName?: string;
  constructor(code: string, message: string, status = 502) { super(message); this.name = 'MarketError'; this.code = code; this.status = status; }
}
type FetchOptions = { fetchImpl?: typeof fetch; now?: () => Date; signal?: AbortSignal };

export const CATALOGUE: Instrument[] = [
  { id: 'cn:sh510300', name: '华泰柏瑞沪深300ETF', symbol: 'SSE:510300', market: 'cn', type: 'etf', currency: 'CNY', priceSource: 'sina', priceId: 'sh510300', ohlcId: '510300.SS', newsKeywords: ['沪深300ETF', '华泰柏瑞', '510300', '沪深300指数'] },
  { id: 'cn:sh510500', name: '南方中证500ETF', symbol: 'SSE:510500', market: 'cn', type: 'etf', currency: 'CNY', priceSource: 'sina', priceId: 'sh510500', ohlcId: '510500.SS', newsKeywords: ['南方中证500ETF', '510500', '中证500指数'] },
  { id: 'cn:sz159915', name: '易方达创业板ETF', symbol: 'SZSE:159915', market: 'cn', type: 'etf', currency: 'CNY', priceSource: 'sina', priceId: 'sz159915', ohlcId: '159915.SZ', newsKeywords: ['易方达创业板ETF', '159915', '创业板指数'] },
  { id: 'crypto:BTC-USDT', name: '比特币', symbol: 'OKX:BTCUSDT', market: 'crypto', type: 'crypto', currency: 'USDT', priceSource: 'okx', priceId: 'BTC-USDT', ohlcId: 'BTC-USDT', newsKeywords: ['比特币', 'Bitcoin', 'BTC'] },
  { id: 'crypto:ETH-USDT', name: '以太坊', symbol: 'OKX:ETHUSDT', market: 'crypto', type: 'crypto', currency: 'USDT', priceSource: 'okx', priceId: 'ETH-USDT', ohlcId: 'ETH-USDT', newsKeywords: ['以太坊', 'Ethereum', 'ETH'] },
];

function numeric(value: unknown, allowZero = false): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || !String(value).trim()) throw new MarketError('MARKET_DATA', '行情数值缺失');
  const n = Number(value);
  if (!Number.isFinite(n) || (allowZero ? n < 0 : n <= 0) || n > 1e25) throw new MarketError('MARKET_DATA', '行情数值无效');
  return String(value);
}
function timeIso(value: string | number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1990) throw new MarketError('MARKET_DATA', '行情时间无效');
  return date.toISOString();
}
function quality(asOf: string, now: Date): Quote['quality'] {
  const age = now.getTime() - Date.parse(asOf);
  if (age < -120_000) throw new MarketError('MARKET_DATA', '行情时间来自未来，已拒绝该报价');
  return age <= 15 * 60_000 ? 'fresh' : 'stale';
}
function change(price: string, previous: unknown): string | undefined {
  const p = Number(previous); return Number.isFinite(p) && p > 0 ? ((Number(price) / p - 1) * 100).toFixed(6) : undefined;
}
function yahooPreviousClose(item: any, asOf: string, market: Market): unknown {
  if (Number.isFinite(Number(item.meta.previousClose)) && Number(item.meta.previousClose) > 0) return item.meta.previousClose;
  // chartPreviousClose is the close before the *whole requested range*, not
  // yesterday. For a five-day response derive the previous trading day's close.
  const day = marketDay(new Date(asOf),market), closes = item.indicators?.quote?.[0]?.close;
  if (!Array.isArray(item.timestamp) || !Array.isArray(closes)) return undefined;
  const preceding = item.timestamp.map((timestamp: unknown,index: number)=>({timestamp:Number(timestamp),close:closes[index]}))
    .filter((row: {timestamp:number;close:unknown})=>Number.isFinite(row.timestamp) && row.timestamp > 0 && Number(row.close)>0 && Number.isFinite(Number(row.close)) && marketDay(new Date(row.timestamp*1000),market)<day)
    .sort((a: {timestamp:number},b: {timestamp:number})=>b.timestamp-a.timestamp);
  return preceding[0]?.close;
}

function hongKongCounterCurrency(code: number) {
  if (code >= 80000 && code <= 89999) return 'CNY';
  // Hong Kong Exchange Stock Code Allocation Plan, USD-listed ETFs and L&I products.
  if ([[9000,9599], [9700,9849], [41500,41599]].some(([from,to]) => code >= from && code <= to)) return 'USD';
  return 'HKD';
}

/** Validates the data-source key, market and settlement currency together.
 * All upstream URLs are fixed here, never supplied by the model. */
export function validateInstrument(input: unknown): Instrument {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MarketError('INSTRUMENT_INVALID', '标的格式无效', 400);
  const i = input as Instrument;
  if (typeof i.name !== 'string' || !i.name.trim() || i.name.length > 120) throw new MarketError('INSTRUMENT_INVALID', '请填写有效标的名称', 400);
  if (!['etf', 'stock', 'crypto', 'index'].includes(i.type)) throw new MarketError('INSTRUMENT_INVALID', '标的类型无效', 400);
  if (!['cn', 'crypto', 'us', 'hk'].includes(i.market)) throw new MarketError('INSTRUMENT_INVALID', '标的市场无效', 400);
  if (typeof i.symbol !== 'string' || !/^[A-Z0-9.^:_-]{1,44}!?$/i.test(i.symbol)) throw new MarketError('INSTRUMENT_INVALID', '标的代码格式无效', 400);
  if (!Array.isArray(i.newsKeywords) || i.newsKeywords.length > 12 || i.newsKeywords.some(k => typeof k !== 'string' || k.length > 100)) throw new MarketError('INSTRUMENT_INVALID', '新闻关键词格式无效', 400);
  if (i.priceSource === 'sina' && i.priceId === 'hf_XAU') {
    if (i.market !== 'us' || i.type !== 'index' || i.currency !== 'USD' || !/^(?:OANDA:|FOREXCOM:|FX:)?XAUUSD$/.test(i.symbol)) throw new MarketError('INSTRUMENT_INVALID', '伦敦金参考报价代码或币种不一致', 400);
  } else if (i.market === 'cn') {
    if (!/^s[hz]\d{6}$/.test(i.priceId) || i.priceSource !== 'sina' || i.currency !== 'CNY') throw new MarketError('INSTRUMENT_INVALID', 'A 股/ETF 需要 sh/sz 六位代码及 CNY 行情', 400);
    const expectedSymbol = `${i.priceId.startsWith('sh') ? 'SSE' : 'SZSE'}:${i.priceId.slice(2)}`;
    if (i.symbol.toUpperCase() !== expectedSymbol) throw new MarketError('INSTRUMENT_INVALID', '显示代码与实际行情代码不一致，请重新识别', 400);
  } else if (i.market === 'crypto') {
    if (!/^[A-Z0-9]{2,20}-(USDT|USDC|USD|BTC|ETH)$/.test(i.priceId) || i.priceSource !== 'okx' || i.currency !== i.priceId.split('-')[1] || i.type !== 'crypto') throw new MarketError('INSTRUMENT_INVALID', '数字资产需要有效现货交易对和一致的报价币种', 400);
    if (i.symbol.toUpperCase().split(':').at(-1)?.replaceAll('-', '') !== i.priceId.replaceAll('-', '')) throw new MarketError('INSTRUMENT_INVALID', '显示交易对与实际现货行情不一致，请重新识别', 400);
  } else {
    const validId = i.market === 'hk' ? /^\d{1,5}\.HK$/.test(i.priceId) : /^[A-Z^][A-Z0-9.^-]{0,14}$/.test(i.priceId) || (i.type === 'index' && /^(?:[A-Z]{1,6}=F|[A-Z]{3}USD=X)$/.test(i.priceId));
    const validCurrency = i.market === 'hk' ? ['HKD','USD','CNY'].includes(i.currency) : i.currency === 'USD';
    if (!validId || i.priceSource !== 'yahoo' || !validCurrency) throw new MarketError('INSTRUMENT_INVALID', '股票代码、市场或币种不匹配', 400);
  }
  const {quote,matchReason,...definition} = i as AssetSearchCandidate;
  return { ...definition, id: `${i.market}:${i.priceId}`, name: i.name.trim(), newsKeywords: [...new Set(i.newsKeywords.filter(Boolean))] };
}

export function normalizeIdentifiedInstrument(raw: Record<string, unknown>): Instrument {
  if (typeof raw.error === 'string') throw new MarketError('ASSET_UNKNOWN', raw.error.slice(0, 200), 422);
  const name = String(raw.name || '').trim();
  const symbol = String(raw.symbol || '').toUpperCase().trim();
  const ohlcId = String(raw.ohlcId || raw.priceId || '').trim();
  const type = String(raw.type || 'stock') as Instrument['type'];
  const newsKeywords = Array.isArray(raw.newsKeywords) ? raw.newsKeywords.filter((v): v is string => typeof v === 'string').slice(0, 12) : [name, ohlcId];
  if (type === 'index' && ohlcId.toUpperCase() === 'XAUUSD=X' && /^(?:OANDA:|FOREXCOM:|FX:)?XAUUSD$/.test(symbol)) {
    return validateInstrument({id:'',name: name.includes('CFD') ? name : `${name}（CFD参考）`,symbol,type,market:'us',currency:'USD',priceSource:'sina',priceId:'hf_XAU',ohlcId:'XAU',newsKeywords,verificationNote:'伦敦金现货 CFD 参考报价，美元/金衡盎司；仅关注，不代表期货或可成交价格。旧 Yahoo 代码已停止返回行情。'});
  }
  let market: Market; let priceId: string; let currency: string; let priceSource: Instrument['priceSource'];
  if (type === 'crypto' || raw.priceSource === 'coingecko' || raw.priceSource === 'okx') {
    market = 'crypto'; priceId = ohlcId.toUpperCase(); currency = priceId.split('-')[1] || ''; priceSource = 'okx';
  } else {
    const prefixed = String(raw.priceId || '').match(/^(sh|sz)(\d{6})$/i);
    const cn = ohlcId.match(/^(\d{6})\.(SS|SZ)$/i) || (prefixed ? ['', prefixed[2], prefixed[1].toLowerCase() === 'sh' ? 'SS' : 'SZ'] : null);
    if (cn) {
      market = 'cn'; priceId = `${cn[2].toUpperCase() === 'SS' ? 'sh' : 'sz'}${cn[1]}`; currency = 'CNY'; priceSource = 'sina';
      const declared = String(raw.priceId || '').match(/^(\d{6})\.(SS|SZ)$/i);
      const declaredId = declared ? `${declared[2].toUpperCase() === 'SS' ? 'sh' : 'sz'}${declared[1]}` : prefixed ? `${prefixed[1].toLowerCase()}${prefixed[2]}` : null;
      if (declaredId && declaredId !== priceId) throw new MarketError('INSTRUMENT_INVALID', 'AI 返回的价格与 K 线代码不一致，请重新识别', 400);
    }
    else if (/^\d{1,5}\.HK$/i.test(ohlcId)) {
      const code = Number(ohlcId.split('.')[0]);
      const displayed = symbol.match(/^(?:HKEX:)?(\d{1,5})(?:\.HK)?$/);
      if (!displayed || Number(displayed[1]) !== code) throw new MarketError('INSTRUMENT_INVALID', '显示代码与香港柜台代码不一致', 400);
      market = 'hk'; priceId = `${String(code).padStart(4, '0')}.HK`; currency = hongKongCounterCurrency(code); priceSource = 'yahoo';
      return validateInstrument({ id: '', name, symbol: `HKEX:${code}`, type, market, currency, priceSource, priceId, ohlcId: priceId, newsKeywords });
    }
    else {
      market = 'us'; priceId = ohlcId.toUpperCase(); currency = 'USD'; priceSource = 'yahoo';
      const displayed = symbol.split(':').at(-1)?.replaceAll('.', '-');
      if ((type === 'stock' || type === 'etf') && displayed !== priceId.replaceAll('.', '-')) {
        throw new MarketError('INSTRUMENT_INVALID', '显示代码与美股行情代码不一致', 400);
      }
    }
  }
  return validateInstrument({ id: '', name, symbol, type, market, currency, priceSource, priceId, ohlcId, newsKeywords });
}

export { request as marketText };
async function request(url: string, options: FetchOptions, encoding = 'utf-8', headers: Record<string, string> = {}): Promise<string> {
  const timeout = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await (options.fetchImpl || fetch)(url, { headers: { 'User-Agent': 'HoldingsObserver/1.0', Accept: 'application/json,text/plain,*/*', ...headers }, signal, redirect: 'error' });
  if (!response.ok) { await response.body?.cancel(); throw new MarketError(response.status === 404 ? 'MARKET_NOT_FOUND' : 'MARKET_HTTP', `行情源返回 HTTP ${response.status}`); }
  const reader = response.body?.getReader(); if (!reader) throw new MarketError('MARKET_DATA', '行情源返回空响应');
  let total = 0; const chunks: Uint8Array[] = [];
  try { while (true) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > 3_000_000) { await reader.cancel(); throw new MarketError('MARKET_DATA', '行情响应超过大小限制'); } chunks.push(value); } }
  finally { reader.releaseLock(); }
  return new TextDecoder(encoding).decode(Buffer.concat(chunks));
}
function json(text: string): any { try { return JSON.parse(text); } catch { throw new MarketError('MARKET_DATA', '行情源没有返回有效 JSON'); } }

export function fetchMainlandFundActionPage(code: string, options: FetchOptions = {}) {
  if (!/^\d{6}$/.test(code)) throw new MarketError('INSTRUMENT_INVALID', '基金代码无效', 400);
  return request(`https://fundf10.eastmoney.com/fhsp_${code}.html`,
    { ...options, signal: AbortSignal.timeout(5000) }, 'utf-8', { Accept: 'text/html' });
}

export async function fetchQuote(input: Instrument, options: FetchOptions & { includeInstrumentName?: boolean } = {}): Promise<Quote & { instrumentName?: string; instrumentType?: string }> {
  const instrument = validateInstrument(input); const now = options.now?.() || new Date();
  const common = { instrumentId: instrument.id, receivedAt: now.toISOString(), currency: instrument.currency };
  if (instrument.priceSource === 'sina') {
    const text = await request(`https://hq.sinajs.cn/list=${instrument.priceId}`, options, 'gb18030', { Referer: 'https://finance.sina.com.cn/' });
    const match = text.match(new RegExp(`hq_str_${instrument.priceId}="([^"]*)"`));
    if (!match?.[1]) throw new MarketError('MARKET_NOT_FOUND', '新浪未找到该标的的报价');
    const parts = match[1].split(',');
    if (instrument.priceId === 'hf_XAU') {
      if (parts.length < 14) throw new MarketError('MARKET_DATA', '伦敦金参考行情字段不完整');
      // Sina's own stock20220424.js prepends the code and computes change from
      // arr[1] and arr[8], corresponding to raw parts[0] and parts[7] here.
      const price = numeric(parts[0]), asOf = timeIso(`${parts[12]}T${parts[6]}+08:00`);
      return {...common,price,asOf,quality:quality(asOf,now),source:'sina · 伦敦金现货 CFD 参考（美元/金衡盎司）',changePercent:change(price,parts[7])};
    }
    if (parts.length < 32) throw new MarketError('MARKET_DATA', '新浪行情字段不完整');
    const asOf = timeIso(`${parts[30]}T${parts[31]}+08:00`);
    const instrumentName = options.includeInstrumentName ? parts[0].trim().slice(0, 100) : '';
    if (/^0(?:\.0+)?$/.test(parts[3]) && parts[0].trim()) {
      numeric(parts[2]);
      const error = new MarketError('MARKET_NO_TRADE', '新浪已返回该标的，但当前没有成交报价');
      if (instrumentName) error.instrumentName=instrumentName;
      throw error;
    }
    const price = numeric(parts[3]);
    return { ...common, price, asOf, quality: quality(asOf, now), source: 'sina', changePercent: change(price, parts[2]), ...(instrumentName ? { instrumentName } : {}) };
  }
  if (instrument.priceSource === 'okx') {
    const data = json(await request(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(instrument.priceId)}`, options));
    const item = data.data?.[0];
    if (data.code !== '0' || !item || item.instId !== instrument.priceId || (item.instType && item.instType!=='SPOT')) throw new MarketError('MARKET_NOT_FOUND', 'OKX 未找到该现货交易对');
    const price = numeric(item.last); const asOf = timeIso(Number(item.ts));
    return { ...common, price, asOf, quality: quality(asOf, now), source: 'okx', changePercent: change(price, item.open24h) };
  }
  const data = json(await request(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(instrument.priceId)}?interval=1d&range=5d`, options));
  const item = data.chart?.result?.[0];
  if (data.chart?.error || !item?.meta) throw new MarketError('MARKET_NOT_FOUND', 'Yahoo 未找到该股票行情');
  if (item.meta.currency !== instrument.currency) throw new MarketError('MARKET_CURRENCY', `行情币种 ${item.meta.currency} 与持仓币种不一致`);
  if (options.includeInstrumentName && typeof item.meta.symbol === 'string' && item.meta.symbol.toUpperCase() !== instrument.priceId) throw new MarketError('MARKET_IDENTITY', '行情返回的代码与请求不一致');
  const price = numeric(item.meta.regularMarketPrice); const asOf = timeIso(Number(item.meta.regularMarketTime) * 1000);
  const metadata = options.includeInstrumentName ? {
    instrumentName: String(item.meta.longName || item.meta.shortName || '').trim().slice(0, 120) || undefined,
    instrumentType: typeof item.meta.instrumentType === 'string' ? item.meta.instrumentType.toUpperCase() : undefined,
  } : {};
  return { ...common, price, asOf, quality: quality(asOf, now), source: 'yahoo', changePercent: change(price, yahooPreviousClose(item,asOf,instrument.market)), ...metadata };
}

function marketDay(date: Date, market: Market): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: market === 'us' ? 'America/New_York' : 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
function marketClose(day: string, market: Market): string {
  const hour = market === 'cn' ? 15 : 16;
  if (market !== 'us') return timeIso(`${day}T${hour}:00:00+08:00`);
  const guess = new Date(`${day}T16:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
  const p = Object.fromEntries(parts.map(v => [v.type, v.value]));
  const localAsUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return timeIso(guess.getTime() - (localAsUtc - guess.getTime()));
}
function validatedBar(value: Bar): Bar | null {
  try {
    const bar = { ...value, open: numeric(value.open), high: numeric(value.high), low: numeric(value.low), close: numeric(value.close), time: timeIso(value.time), volume: value.volume == null ? undefined : numeric(value.volume, true) };
    if (Number(bar.low) > Math.min(Number(bar.open), Number(bar.close)) || Number(bar.high) < Math.max(Number(bar.open), Number(bar.close)) || Number(bar.high) < Number(bar.low)) return null;
    return bar;
  } catch { return null; }
}

/** Unadjusted OHLC keyed by session close. Sina's current daily row is admitted
 * after the mainland settlement window; Yahoo still uses completed prior days.
 * OKX requires confirm=1. */
export async function fetchBars(input: Instrument, options: FetchOptions & {interval?:BarInterval; extendedDaily?: boolean; backtestHistory?: boolean} = {}): Promise<Bar[]> {
  const instrument = validateInstrument(input); const now = options.now?.() || new Date(); let bars: Bar[] = [];
  const interval=options.interval??'1d';
  const backtestHistory = options.backtestHistory && interval === '1d';
  const sinaDailyLimit = interval === '1d' && instrument.market === 'cn' && instrument.priceSource === 'sina' && /^(sh|sz)\d{6}$/.test(instrument.priceId)
    ? backtestHistory ? 1400 : options.extendedDaily ? 730 : 300
    : 300;
  if (!['1d','15m','1h','4h'].includes(interval)) throw new MarketError('MARKET_INTERVAL','Unsupported bar interval',400);
  if (!chartPeriods(instrument).includes(interval)) throw new MarketError('MARKET_INTERVAL','Intraday bars unavailable for this market',400);
  const duration={'1d':86400000,'15m':900000,'1h':3600000,'4h':14400000}[interval];
  if (instrument.priceSource === 'sina' && instrument.priceId === 'hf_XAU') {
    const body = await request('https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_data=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=XAU',options);
    const match = body.match(/var\s+_data\s*=\s*\((\[[\s\S]*\])\)\s*;?\s*$/);
    if (!match) throw new MarketError('MARKET_DATA','伦敦金参考日线格式无效');
    const rows = json(match[1]); if (!Array.isArray(rows)) throw new MarketError('MARKET_DATA','伦敦金参考日线格式无效');
    // Official trading hours extend into the next Beijing calendar day. Each
    // bar becomes available conservatively at next-day 08:00, never at its open.
    bars = rows.filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)).map(row=>({time:timeIso(Date.parse(`${row.date}T00:00:00Z`)+86_400_000),sessionDate:row.date,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume}));
  } else if (instrument.market === 'cn') {
    const rows = json(await request(`https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${instrument.priceId}&scale=${interval==='1d'?240:interval==='1h'?60:15}&ma=no&datalen=${sinaDailyLimit}`, options));
    if (!Array.isArray(rows)) throw new MarketError('MARKET_DATA', '新浪日线数据格式无效');
    if(interval!=='1d') {
      const allowed=interval==='1h'?['10:30','11:30','14:00','15:00']:['09:45','10:00','10:15','10:30','10:45','11:00','11:15','11:30','13:15','13:30','13:45','14:00','14:15','14:30','14:45','15:00'];
      bars=rows.filter(row=>typeof row.day==='string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/.test(row.day) && allowed.includes(row.day.slice(11,16)))
       .map(row=>({time:timeIso(row.day.replace(' ','T')+'+08:00'),open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume}))
       .filter(bar=>Date.parse(bar.time)<=now.getTime()-5000);
    } else {
      const session = mainlandSinaSession(instrument,now.getTime());
      const today = session?.date ?? marketDay(now,'cn');
      bars = rows.flatMap(row => {
        const date = typeof row.day === 'string' ? row.day.slice(0,10) : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today || (date === today && !session?.dailyDue)) return [];
        return [{ time: marketClose(date,'cn'), sessionDate: date, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume }];
      });
    }
  } else if (instrument.market === 'crypto') {
    const data = json(await request(`https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instrument.priceId)}&bar=${{'1d':'1Dutc','15m':'15m','1h':'1H','4h':'4H'}[interval]}&limit=300`, options));
    if (data.code !== '0' || !Array.isArray(data.data)) throw new MarketError('MARKET_DATA', 'OKX 日线数据格式无效');
    bars = data.data.filter((row: unknown[]) => row[8] === '1').map((row: any[]) => ({ time: timeIso(Number(row[0]) + duration), ...(interval==='1d'?{sessionDate:timeIso(Number(row[0])).slice(0,10)}:{}), open: row[1], high: row[2], low: row[3], close: row[4], volume: row[5] }));
  } else {
    const data = json(await request(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(instrument.priceId)}?interval=1d&range=${backtestHistory?'5y':'2y'}`, options));
    const result = data.chart?.result?.[0]; const quote = result?.indicators?.quote?.[0];
    if (!result?.timestamp || !quote || data.chart?.error) throw new MarketError('MARKET_DATA', 'Yahoo 日线数据格式无效');
    if (result.meta?.currency !== instrument.currency) throw new MarketError('MARKET_CURRENCY', '历史行情币种不一致');
    const today = marketDay(now, instrument.market);
    bars = result.timestamp.map((ts: number, index: number) => ({ day: marketDay(new Date(ts * 1000), instrument.market), index }))
      .filter((row: { day: string }) => row.day < today)
      .map(({ day, index }: { day: string; index: number }) => ({ time: /=(?:F|X)$/.test(instrument.priceId) ? timeIso(Date.parse(`${day}T00:00:00Z`)+86_400_000) : marketClose(day, instrument.market), sessionDate: day, open: quote.open[index], high: quote.high[index], low: quote.low[index], close: quote.close[index], volume: quote.volume?.[index] }));
  }
  const valid = bars.map(validatedBar).filter((bar): bar is Bar => !!bar && Date.parse(bar.time) <= now.getTime());
  const unique = [...new Map(valid.map(bar => [bar.time, bar])).values()].sort((a, b) => a.time.localeCompare(b.time));
  if (!unique.length) throw new MarketError('MARKET_EMPTY', '没有可用的已收盘日线，不能执行历史回放');
  return unique.slice(-Math.max(backtestHistory ? 1400 : 500, sinaDailyLimit));
}

/** Fetch older closed UTC daily candles for an explicit chart request. */
export async function fetchOlderCryptoDaily(input: Instrument, before: Pick<Bar, 'time'>, options: FetchOptions & {pageSize?:100|300} = {}): Promise<Bar[]> {
  const instrument = validateInstrument(input);
  const cursor = Date.parse(before.time) - 86_400_000;
  if (instrument.market !== 'crypto' || !Number.isFinite(cursor)) {
    throw new MarketError('MARKET_INTERVAL', '只能加载数字资产的早期日线', 400);
  }
  const limit=options.pageSize===300?300:100;
  const params = new URLSearchParams({ instId: instrument.priceId, bar: '1Dutc', limit: String(limit), after: String(cursor) });
  const data = json(await request(`https://www.okx.com/api/v5/market/history-candles?${params}`, options));
  if (data.code !== '0' || !Array.isArray(data.data)) throw new MarketError('MARKET_DATA', 'OKX 历史日线格式无效');
  const bars = new Map<string, Bar>();
  for (const row of data.data) {
    if (!Array.isArray(row) || row[8] !== '1') continue;
    const openedAt = Number(row[0]);
    if (!Number.isFinite(openedAt) || openedAt <= 0 || openedAt >= cursor || openedAt % 86_400_000 !== 0) continue;
    const bar = validatedBar({
      time: timeIso(openedAt + 86_400_000), sessionDate: timeIso(openedAt).slice(0, 10),
      open: row[1], high: row[2], low: row[3], close: row[4], volume: row[5],
    });
    if (bar) bars.set(bar.time, bar);
  }
  if(data.data.length && !bars.size)throw new MarketError('MARKET_DATA','历史日线未返回有效的已收盘日期，请稍后重试');
  return [...bars.values()].sort((a, b) => a.time.localeCompare(b.time)).slice(-limit);
}

function directCandidate(query: string, allowBareStock = false): Instrument | undefined {
  const direct = query.trim().toUpperCase();
  let raw: Record<string, unknown> | undefined;
  const cn = direct.match(/^(?:SSE:|SH)(\d{6})$/) || direct.match(/^(\d{6})\.SS$/);
  const sz = direct.match(/^(?:SZSE:|SZ)(\d{6})$/) || direct.match(/^(\d{6})\.SZ$/);
  if (cn || sz) { const code = (cn || sz)![1]; raw = { name: code, symbol: `${cn ? 'SSE' : 'SZSE'}:${code}`, type: /^[15]/.test(code) ? 'etf' : 'stock', ohlcId: `${code}.${cn ? 'SS' : 'SZ'}`, newsKeywords: [code] }; }
  else if (/^[A-Z0-9]{2,20}-(USDT|USDC|USD|BTC|ETH)$/.test(direct)) raw = { name: direct.split('-')[0], symbol: `OKX:${direct.replace('-', '')}`, type: 'crypto', ohlcId: direct, newsKeywords: [direct.split('-')[0]] };
  else if (/^(?:HKEX:\d{1,5}|\d{1,5}\.HK)$/.test(direct)) {
    const code = parseInt(direct.replace(/^HKEX:/, ''), 10);
    const ticker = `${String(code).padStart(4, '0')}.HK`;
    raw = { name: ticker, symbol: `HKEX:${code}`, type: 'stock', ohlcId: ticker, newsKeywords: [ticker] };
  }
  else if (allowBareStock && /^[A-Z][A-Z0-9.-]{0,9}$/.test(direct)) raw = { name: direct, symbol: direct, type: 'stock', ohlcId: direct, newsKeywords: [direct] };
  return raw && normalizeIdentifiedInstrument(raw);
}

function localCandidates(query: string): Instrument[] {
  const lower = query.toLowerCase().replace(/\s+/g, '');
  const hits = CATALOGUE.filter(item => [item.name, item.symbol, item.priceId, ...item.newsKeywords].some(s => s.toLowerCase().includes(lower) || (s.length > 1 && lower.includes(s.toLowerCase()))));
  if (hits.length) return hits.map(i => ({ ...i, newsKeywords: [...i.newsKeywords] }));
  const direct = directCandidate(query, true);
  return direct ? [direct] : [];
}

export async function searchInstruments(query: string, options: FetchOptions & { ai: AiClient; webAi?: AiClient; verify?: boolean; savedInstruments?: Instrument[] }): Promise<AssetSearchResult> {
  if (typeof query !== 'string' || !query.trim() || query.length > 300) throw new MarketError('SEARCH_INPUT', '请输入 1–300 字的标的名称或交易所代码', 400);
  const normalized = query.trim().toUpperCase();
  const constraints = assetSearchConstraints(query.trim());
  const codeMatches = (item: Instrument) => item.priceSource !== 'demo'
    && [item.symbol, item.priceId, item.ohlcId].some(code => code?.toUpperCase() === normalized);
  const savedExact = options.savedInstruments?.find(codeMatches);
  if (constraints.crypto?.derivative) throw new MarketError('CRYPTO_SPOT_ONLY','数字资产搜索目前仅支持 OKX 现货。',422);
  const legacyAlias = /^BINANCE:[A-Z0-9]+$/.test(normalized) && savedExact?.priceSource==='okx';
  if (constraints.crypto?.venue==='Binance' && !legacyAlias) {
    throw new MarketError('CRYPTO_VENUE_UNAVAILABLE','目前接入 OKX 现货行情，暂无法核对币安报价。',422);
  }
  const matchesQuery = (candidate: Instrument) => (!constraints.etf || candidate.type === 'etf') &&
    (!constraints.market || candidate.market === constraints.market) && (!constraints.currency || candidate.currency === constraints.currency);
  const exact = CATALOGUE.find(codeMatches) ?? savedExact;
  const requestedPair = constraints.crypto?.pair;
  const requested = requestedPair ? directCandidate(requestedPair) : directCandidate(query);
  const ranked = new Map<string, AssetSearchCandidate>();
  let method: AssetSearchResult['method'] = 'ai';
  let note: string|undefined;
  let searchError: unknown;
  function specify(candidate: AssetSearchCandidate) {
    if (matchesQuery(candidate) && !ranked.has(candidate.id)) ranked.set(candidate.id,candidate);
  }
  function addCandidates(content:string) {
    const parsed = parseJsonObject(content);
    const rows:unknown[] = Array.isArray(parsed.candidates) ? parsed.candidates.slice(0,5) : [parsed];
    for (const row of rows) {
      if (!row || typeof row!=='object' || Array.isArray(row)) continue;
      const fields = row as Record<string,unknown>;
      let candidate:Instrument;
      try { candidate=normalizeIdentifiedInstrument(fields); }
      catch (error) { if (rows.length===1) throw error; continue; }
      if (requested && candidate.id!==requested.id) continue;
      if (/^\d{6}$/.test(normalized) && (candidate.market!=='cn' || candidate.priceId.slice(2)!==normalized)) continue;
      const matchReason = typeof fields.matchReason==='string' ? fields.matchReason.trim().slice(0,120) : '';
      specify({...candidate,...(matchReason && {matchReason})});
    }
  }
  if (exact || requestedPair && requested) {
    const candidate = exact ?? requested!;
    const name = requestedPair && !exact
      ? CATALOGUE.find(item=>item.market==='crypto' && item.priceId.split('-')[0]===candidate.priceId.split('-')[0])?.name ?? candidate.name
      : candidate.name;
    specify({...candidate,name,newsKeywords:[...candidate.newsKeywords]});
    method='catalogue';
    if (legacyAlias) note='旧交易对代码已匹配，行情来自 OKX 现货。';
  } else {
    try {
      const result=await options.ai.complete({system:ASSET_IDENTIFY_PROMPT,prompt:JSON.stringify({query:query.trim()}),
        purpose:'asset-identify-ranked-v6',json:true,maxTokens:2400,reasoning:'off'});
      addCandidates(result.content);
    } catch (error) { searchError=error; }
    if (!ranked.size) {
      const offered=requested ? [requested] : localCandidates(query);
      for (const item of offered) specify(item);
      method='catalogue';
      note=searchError instanceof Error ? searchError.message : requested
        ? 'AI 返回的代码与输入不同，已按输入代码核验' : undefined;
    }
  }
  const attempted = new Set<string>();
  let candidates:AssetSearchCandidate[]=[];
  async function verifyPending(limit:number) {
    const pending=[...ranked.values()].filter(candidate=>!attempted.has(candidate.id)).slice(0,limit);
    const accepted=await Promise.all(pending.map(async suggested=>{
      attempted.add(suggested.id);
      const {quote:priorQuote,...definition}=suggested;
      const candidate:AssetSearchCandidate={...definition,verified:false};
      if (candidate.market==='crypto') candidate.symbol=`OKX:${candidate.priceId.replace('-','')}`;
      if (options.verify===false) {
        candidate.verificationNote='尚未向行情源验证；保存前请确认标的与币种';
        return candidate;
      }
      let name:string|undefined,type:string|undefined;
      let quoteSnapshot:Quote|undefined;
      let verificationNote:string;
      try {
        const {instrumentName,instrumentType,...quote}=await fetchQuote(candidate,{...options,includeInstrumentName:true});
        name=instrumentName;
        type=instrumentType;
        quoteSnapshot=quote;
        verificationNote=`行情代码已验证：${quote.price} ${quote.currency}，时点 ${quote.asOf}${quote.quality==='stale'?'（历史/休市报价）':''}`;
      } catch(error) {
        if (error instanceof MarketError && error.code==='MARKET_NO_TRADE') {
          name=error.instrumentName;
          verificationNote='行情代码已验证，当前没有成交报价。';
        } else {
          if (error instanceof MarketError && ['MARKET_NOT_FOUND','MARKET_CURRENCY','MARKET_IDENTITY'].includes(error.code)) return null;
          if (constraints.fund && !matchesFundName(undefined,constraints)) return null;
          candidate.verificationNote='行情连接暂不可用，标的未验证；请核对代码后再保存';
          return candidate;
        }
      }
      if (constraints.etf && candidate.priceSource==='yahoo' && type!=='ETF') return null;
      const identifiedName=verifiedFundName(candidate.priceId,name);
      if (constraints.fund && candidate.market==='cn' && identifiedName && !/ETF|LOF|基金/i.test(identifiedName)) return null;
      if (!matchesFundName(identifiedName,constraints)) return null;
      candidate.symbol=verifiedFundSymbol(candidate.priceId,identifiedName,candidate.symbol);
      const codeOnly=candidate.market==='cn' && candidate.name===candidate.priceId.slice(2) || candidate.name===candidate.priceId;
      if (identifiedName && (identifiedName!==name || codeOnly || constraints.benchmark || candidate.priceSource==='yahoo' && type==='ETF')) {
        if (identifiedName!==candidate.name && constraints.referenceFunds) candidate.matchReason=`跟踪${constraints.referenceFunds.index} 指数`;
        candidate.name=identifiedName;
      }
      if (type==='ETF' || constraints.fund && candidate.market==='cn' && /ETF/i.test(identifiedName ?? '')) candidate.type='etf';
      if (type==='EQUITY') candidate.type='stock';
      if (type==='INDEX') candidate.type='index';
      candidate.verified=true;
      candidate.verificationNote=verificationNote;
      if (quoteSnapshot) candidate.quote=quoteSnapshot;
      return candidate;
    }));
    for (const candidate of accepted) {
      if (!candidate) continue;
      const prior = !constraints.currency && candidate.market==='hk' && candidate.type==='etf' && candidate.verified
        ? candidates.findIndex(item=>item.market==='hk' && item.type==='etf' && item.verified &&
          item.name.toLowerCase()===candidate.name.toLowerCase() && item.currency!==candidate.currency)
        : -1;
      if (prior<0) candidates.push(candidate);
      else if (candidate.currency==='HKD') candidates[prior]=candidate;
    }
  }
  await verifyPending(5);
  const fund = constraints.reviewedLeveragedFund;
  const catalogueSize = constraints.market==='cn' && constraints.referenceFunds
    ? Object.keys(constraints.referenceFunds.names).length : 5;
  const minimum = fund || constraints.issuer ? 1 : constraints.multiple!==undefined ? 2
    : constraints.broad ? Math.min(catalogueSize,5) : constraints.currency || constraints.benchmark ? 1 : 0;
  const verifiedCount = () => options.verify===false ? candidates.length : candidates.filter(candidate=>candidate.verified).length;
  if (!exact && !requested && fund && verifiedCount()<minimum && attempted.size<10) {
    const unfilled = candidates.length===0;
    const {matchReason,...fields}=fund;
    specify({...normalizeIdentifiedInstrument(fields),matchReason});
    await verifyPending(1);
    if (unfilled && candidates.length) {method='catalogue';note=undefined;}
  }
  if (!exact && !requested && constraints.referenceFunds && (!constraints.market || constraints.market==='cn') && candidates.length<minimum
    && constraints.multiple===undefined && !constraints.direction && (constraints.broad || constraints.issuer)) {
    const {index,names}=constraints.referenceFunds;
    for (const [priceId,name] of Object.entries(names)) {
      if (constraints.issuer && !name.includes(constraints.issuer)) continue;
      const item=directCandidate(priceId);
      if (item) specify({...item,name,newsKeywords:[name,index.replaceAll(' ',''),priceId.slice(2)],matchReason:`跟踪${index} 指数`});
    }
    await verifyPending(Math.min(10-attempted.size,minimum-candidates.length+1));
  }
  if (!exact && !requested && options.webAi && verifiedCount()<minimum && attempted.size<10) {
    try {
      const knownCodes=[...ranked.values()].map(candidate=>candidate.symbol);
      const result=await options.webAi.complete({system:ASSET_IDENTIFY_WEB_PROMPT,prompt:JSON.stringify({query:query.trim(),knownCodes}),
        purpose:'asset-identify-sourced-v2',webSearch:true,json:true,maxTokens:2400,reasoning:'off'});
      addCandidates(result.content);
      const previous=candidates.length;
      await verifyPending(10-attempted.size);
      if (candidates.length>previous) {method='ai';note=undefined;}
    } catch (error) { searchError ??=error; }
  }
  if (!ranked.size) {
    throw new MarketError('SEARCH_UNAVAILABLE',`${searchError instanceof Error ? searchError.message : '未识别到符合描述的标的'}。可先输入明确代码，如 sh510300、159915.SZ、BTC-USDT。`,422);
  }
  candidates.sort((a,b)=>Number(b.verified)-Number(a.verified));
  candidates=candidates.slice(0,5);
  if (!candidates.length) throw new MarketError('ASSET_NOT_FOUND', '未找到符合描述且能核对的标的。可补充基金名称、交易所或代码。', 422);
  return { candidates, method, note };
}
