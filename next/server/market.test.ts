import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOGUE, fetchBars, fetchOlderCryptoDaily, fetchQuote, normalizeIdentifiedInstrument, searchInstruments, validateInstrument } from './market.ts';
import { verifiedFundName } from './asset-search-constraints.ts';
import type { AiClient, AssetSearchCandidate } from '../shared/contracts.ts';

const now = () => new Date('2026-11-13T07:01:00Z');
const asFetch = (fn: (...args: any[]) => Promise<Response>) => fn as typeof fetch;
const disabled: AiClient = { complete: async () => { throw new Error('AI 尚未启用'); } };
const aiAsset = { name: '沪深300ETF', symbol: 'SSE:510300', priceSource: 'yahoo', priceId: '510300.SS', ohlcId: '510300.SS', type: 'etf', newsKeywords: ['沪深300ETF', '510300', 'CSI 300 ETF'] };

test('legacy AI recognition schema retains exact symbol/market/news keywords and normalizes usable quote source', () => {
  const instrument = normalizeIdentifiedInstrument(aiAsset);
  assert.equal(instrument.priceId, 'sh510300'); assert.equal(instrument.priceSource, 'sina'); assert.equal(instrument.currency, 'CNY');
  assert.deepEqual(instrument.newsKeywords, aiAsset.newsKeywords); assert.equal(instrument.type, 'etf');
  const btc = normalizeIdentifiedInstrument({ name: '比特币', symbol: 'BINANCE:BTCUSDT', type: 'crypto', priceSource: 'coingecko', priceId: 'bitcoin', ohlcId: 'BTC-USDT', newsKeywords: ['Bitcoin', 'BTC'] });
  assert.equal(btc.priceSource, 'okx'); assert.equal(btc.currency, 'USDT'); assert.equal(btc.priceId, 'BTC-USDT');
});

test('identification cannot inject upstream URLs or mix currencies/markets', () => {
  assert.throws(() => normalizeIdentifiedInstrument({ ...aiAsset, ohlcId: 'https://127.0.0.1/secrets' }), { code: 'INSTRUMENT_INVALID' });
  assert.throws(() => validateInstrument({ ...CATALOGUE[3], currency: 'USD' }), { code: 'INSTRUMENT_INVALID' });
  assert.throws(() => validateInstrument({ ...CATALOGUE[0], priceId: 'sh510300&list=other' }), { code: 'INSTRUMENT_INVALID' });
  assert.throws(() => normalizeIdentifiedInstrument({ ...aiAsset, symbol: 'SSE:600519' }), { code: 'INSTRUMENT_INVALID' });
  assert.throws(() => normalizeIdentifiedInstrument({ ...aiAsset, priceId: '600519.SS' }), { code: 'INSTRUMENT_INVALID' });
  assert.throws(() => validateInstrument({ ...CATALOGUE[3], symbol: 'BINANCE:ETHUSDT' }), { code: 'INSTRUMENT_INVALID' });
});

test('Sina quote preserves source timestamp and does not relabel Friday close as Sunday fresh', async () => {
  const parts = Array(33).fill('0'); parts[0] = 'ETF'; parts[2] = '3.00'; parts[3] = '3.21'; parts[30] = '2026-11-13'; parts[31] = '15:00:00';
  const fetchImpl = asFetch(async (url, init) => { assert.equal(url, 'https://hq.sinajs.cn/list=sh510300'); assert.ok(init.headers.Referer); return new Response(`var hq_str_sh510300="${parts.join(',')}";`); });
  const current = await fetchQuote(CATALOGUE[0], { fetchImpl, now }); assert.equal(current.price, '3.21'); assert.equal(current.asOf, '2026-11-13T07:00:00.000Z'); assert.equal(current.quality, 'fresh');
  const closed = await fetchQuote(CATALOGUE[0], { fetchImpl, now: () => new Date('2026-11-15T07:01:00Z') }); assert.equal(closed.quality, 'stale'); assert.equal(closed.asOf, current.asOf);
});
test('legacy gold spot maps explicitly to CFD reference, with source time and conservative closed bars', async () => {
  const gold=normalizeIdentifiedInstrument({name:'现货黄金',symbol:'OANDA:XAUUSD',type:'index',ohlcId:'XAUUSD=X',newsKeywords:['黄金']});
  assert.equal(gold.priceId,'hf_XAU'); assert.match(gold.name,/CFD参考/); assert.match(gold.verificationNote!,/美元\/金衡盎司/);
  const fetchImpl=asFetch(async url=>url.includes('Daily') ? new Response('var _data=('+JSON.stringify([{date:'2026-11-13',open:'100',high:'110',low:'95',close:'105'},{date:'2026-11-14',open:'105',high:'110',low:'100',close:'108'}])+');') : new Response('var hq_str_hf_XAU="105,100,105,106,110,95,05:55:00,100,100,0,0,0,2026-11-14,XAU";'));
  const clock=()=>new Date('2026-11-14T12:00:00Z');
  const quote=await fetchQuote(gold,{fetchImpl,now:clock}); assert.equal(quote.asOf,'2026-11-13T21:55:00.000Z'); assert.equal(quote.quality,'stale'); assert.match(quote.source,/CFD/);
  const bars=await fetchBars(gold,{fetchImpl,now:clock}); assert.equal(bars.length,1); assert.equal(bars[0].time,'2026-11-14T00:00:00.000Z'); assert.equal(bars[0].sessionDate,'2026-11-13');
  assert.throws(()=>validateInstrument({...gold,currency:'CNY'}));
});

test('Sina mainland daily bars admit the current session only after the post-close publication window', async () => {
  const row = {open:'1',high:'1.12',low:'0.9',close:'1.08',volume:'10'};
  const data = [{...row,day:'2026-11-17'},{...row,day:'2026-11-18'},{...row,day:'2026-11-19'}];
  const read = (at: string, rows=data, extendedDaily = false) => fetchBars(CATALOGUE[0],{
    now:()=>new Date(at),extendedDaily,fetchImpl:asFetch(async()=>Response.json(rows)),
  });
  for (const at of ['2026-11-18T06:00:00Z','2026-11-18T07:30:00Z','2026-11-18T07:34:59Z']) {
    assert.deepEqual((await read(at)).map(bar=>bar.sessionDate),['2026-11-17']);
  }
  const closed = await read('2026-11-18T07:35:00Z');
  assert.deepEqual(closed.map(bar=>bar.sessionDate),['2026-11-17','2026-11-18']);
  assert.equal(closed.at(-1)?.time,'2026-11-18T07:00:00.000Z');
  assert.equal(closed.at(-1)?.close,'1.08');
  assert.equal((await read('2026-11-19T06:00:00Z',data,true)).at(-1)?.time,closed.at(-1)?.time);
  assert.equal((await read('2026-11-18T09:00:00Z',data.slice(0,1))).at(-1)?.sessionDate,'2026-11-17');
  for (const day of ['2026-10-07','2026-11-21']) {
    const rows = [{...row,day:'2026-09-30'},{...row,day}];
    assert.equal((await read(day+'T09:00:00Z',rows)).at(-1)?.sessionDate,'2026-09-30');
  }
});

test('zero/missing prices and future quote timestamps are rejected', async () => {
  const payload = (last: string, ts: string) => Response.json({ code: '0', data: [{ instId: 'BTC-USDT', last, open24h: '60000', ts }] });
  await assert.rejects(fetchQuote(CATALOGUE[3], { now, fetchImpl: asFetch(async () => payload('0', String(now().getTime()))) }), { code: 'MARKET_DATA' });
  await assert.rejects(fetchQuote(CATALOGUE[3], { now, fetchImpl: asFetch(async () => payload('65000', String(now().getTime() + 600_000))) }), { code: 'MARKET_DATA' });
});

test('OKX quote requires matching pair and keeps USDT distinct from USD', async () => {
  const quote = await fetchQuote(CATALOGUE[3], { now, fetchImpl: asFetch(async () => Response.json({ code: '0', data: [{ instId: 'BTC-USDT', last: '65000.10', open24h: '60000', ts: String(now().getTime()) }] })) });
  assert.equal(quote.currency, 'USDT'); assert.equal(quote.price, '65000.10'); assert.equal(quote.quality, 'fresh');
  await assert.rejects(fetchQuote(CATALOGUE[3], { now, fetchImpl: asFetch(async () => Response.json({ code: '0', data: [{ instId: 'ETH-USDT', last: '3000', ts: String(now().getTime()) }] })) }), { code: 'MARKET_NOT_FOUND' });
});
test('Yahoo daily change uses prior trading close, never the five-day chart baseline', async () => {
  const stock=normalizeIdentifiedInstrument({name:'Apple',symbol:'NASDAQ:AAPL',type:'stock',ohlcId:'AAPL',newsKeywords:['Apple']});
  const timestamp=['2026-11-11T14:30:00Z','2026-11-12T14:30:00Z','2026-11-13T14:30:00Z'].map(t=>Date.parse(t)/1000);
  const meta={currency:'USD',regularMarketPrice:121,regularMarketTime:Date.parse('2026-11-13T21:00:00Z')/1000,chartPreviousClose:90};
  const fixture=(extra: Record<string,unknown>={},close: (number|null)[]=[100,110,121])=>asFetch(async()=>Response.json({chart:{result:[{meta:{...meta,...extra},timestamp,indicators:{quote:[{close}]}}]}}));
  const clock=()=>new Date('2026-11-13T21:01:00Z');
  assert.equal((await fetchQuote(stock,{fetchImpl:fixture(),now:clock})).changePercent,'10.000000');
  assert.equal((await fetchQuote(stock,{fetchImpl:fixture({previousClose:100}),now:clock})).changePercent,'21.000000');
  assert.equal((await fetchQuote(stock,{fetchImpl:fixture({},[null,null,121]),now:clock})).changePercent,undefined);
});

test('daily Sina bars are sorted, current day excluded and time is market close', async () => {
  const rows = ['2026-11-12', '2026-11-13', '2026-11-11'].map(day => ({ day, open: '3', high: '3.3', low: '2.9', close: '3.2', volume: '100' }));
  const bars = await fetchBars(CATALOGUE[0], { now, fetchImpl: asFetch(async url => { assert.ok(String(url).includes('scale=240')); return Response.json(rows); }) });
  assert.equal(bars.length, 2); assert.equal(bars[0].time, '2026-11-11T07:00:00.000Z'); assert.equal(bars[1].time, '2026-11-12T07:00:00.000Z'); assert.equal(bars[0].sessionDate,'2026-11-11');
});

test('OKX history excludes incomplete candles and timestamps availability at day end', async () => {
  const ts = Date.parse('2026-11-11T00:00:00Z');
  const bars = await fetchBars(CATALOGUE[3], { now, fetchImpl: asFetch(async url => { assert.ok(String(url).includes('bar=1Dutc')); return Response.json({ code: '0', data: [[String(ts + 86400000), '3', '4', '2', '3.5', '1', '1', '1', '0'], [String(ts), '3', '4', '2', '3.5', '1', '1', '1', '1']] }); }) });
  assert.equal(bars.length, 1); assert.equal(bars[0].time, '2026-11-12T00:00:00.000Z'); assert.equal(bars[0].sessionDate,'2026-11-11');
});
test('Yahoo session labels remain trading dates while futures availability is conservatively later', async () => {
  const future=normalizeIdentifiedInstrument({name:'Gold reference',symbol:'COMEX:GC1!',type:'index',ohlcId:'GC=F',newsKeywords:['gold']});
  const fixture=asFetch(async()=>Response.json({chart:{result:[{meta:{currency:'USD'},timestamp:[Date.parse('2026-11-12T14:30:00Z')/1000],indicators:{quote:[{open:[100],high:[110],low:[90],close:[105]}]}}]}}));
  const bars=await fetchBars(future,{fetchImpl:fixture,now}); assert.equal(bars[0].sessionDate,'2026-11-12'); assert.equal(bars[0].time,'2026-11-13T00:00:00.000Z');
});

test('AI search uses natural-language prompt before catalogue and confirms quote availability', async () => {
  let prompt = '';
  const ai: AiClient = { complete: async input => { prompt = input.system + input.prompt; return { content: JSON.stringify(aiAsset), model: 'test' }; } };
  const parts = Array(33).fill('0'); parts[0] = 'CSI 300 ETF'; parts[2] = '3.0'; parts[3] = '3.2'; parts[30] = '2026-11-13'; parts[31] = '15:00:00';
  const result = await searchInstruments('华泰柏瑞的沪深300那个ETF', { ai, now, fetchImpl: asFetch(async () => new Response(`var hq_str_sh510300="${parts.join(',')}";`)) });
  assert.equal(result.method, 'ai'); assert.equal(result.candidates[0].verified, true); assert.ok(prompt.includes('newsKeywords')); assert.ok(prompt.includes('华泰柏瑞的沪深300那个ETF'));
});

test('descriptive search retains relevance order, validates offerings individually, and returns at most five candidates', async () => {
  const stock = (name: string, code: string, exchange = 'SSE') => ({
    name, type: 'stock', symbol: `${exchange}:${code}`, ohlcId: `${code}.${exchange === 'SSE' ? 'SS' : 'SZ'}`,
    newsKeywords: [name, code], matchReason: `白酒行业代表：${name}`,
  });
  const rows = [
    stock('贵州茅台', '600519'), stock('无行情', '999999'), stock('五粮液', '000858', 'SZSE'),
    stock('重复结果', '600519'), stock('泸州老窖', '000568', 'SZSE'), stock('超出结果上限', '600809'),
  ];
  const ai: AiClient = { complete: async input => {
    assert.match(input.system, /行业地位/);
    assert.deepEqual(JSON.parse(input.prompt), { query: '白酒第一股' });
    return { content: JSON.stringify({ candidates: rows }), model: 'test' };
  } };
  const checks: string[] = [];
  const parts = Array(33).fill('0');
  parts[2] = '10'; parts[3] = '11'; parts[30] = '2026-11-13'; parts[31] = '15:00:00';
  const result = await searchInstruments('白酒第一股', { ai, now, fetchImpl: asFetch(async url => {
    const id = String(url).match(/s[hz]\d{6}/)?.[0];
    assert.ok(id); checks.push(id);
    return new Response(`var hq_str_${id}="${id === 'sh999999' ? '' : parts.join(',')}";`);
  }) });
  assert.deepEqual(result.candidates.map(c => c.name), ['贵州茅台', '五粮液', '泸州老窖']);
  assert.ok(result.candidates.every(c => c.verified && c.matchReason?.includes(c.name)));
  assert.deepEqual(checks.sort(), ['sh600519', 'sh999999', 'sz000568', 'sz000858']);
  const five = await searchInstruments('行业龙头', { ai: { complete: async () => ({
    content: JSON.stringify({ candidates: [rows[0], rows[2], rows[4], rows[5], stock('古井贡酒', '000596', 'SZSE'), stock('舍得酒业', '600702')] }), model: 'test',
  }) }, verify: false });
  assert.equal(five.candidates.length, 5);
  assert.equal(five.candidates[0].symbol, 'SSE:600519');
  assert.equal(five.candidates[4].symbol, 'SZSE:000596');
});

test('explicit leveraged ETF search trusts provider identity and excludes opposite, lower-leverage and equity candidates', async () => {
  const instruments = {
    TSLS: ['Direxion Daily TSLA Bear 1X Shares', 'ETF'],
    TSLR: ['GraniteShares 2x Long TSLA Daily ETF', 'ETF'],
    TSLA: ['Tesla, Inc.', 'EQUITY'],
    TSLT: ['T-Rex 2X Long Tesla Daily Target ETF', 'ETF'],
    TSEP: ['GraniteShares 1.25x Long TSLA Daily ETF', 'ETF'],
  };
  const ai: AiClient = {complete: async () => ({content: JSON.stringify({candidates: Object.keys(instruments).map(symbol => ({
    name: 'AI 提议的两倍做多产品', symbol: `NASDAQ:${symbol}`, ohlcId: symbol, type: 'etf',
  }))}), model:'fixture'})};
  const checked: string[] = [];
  const result = await searchInstruments('特斯拉两倍做多ETF', {ai, now, fetchImpl:asFetch(async target => {
    const symbol = new URL(String(target)).pathname.split('/').at(-1)! as keyof typeof instruments;
    checked.push(symbol);
    const [longName, instrumentType] = instruments[symbol];
    const meta = {symbol, longName, instrumentType, currency:'USD', regularMarketPrice:10, regularMarketTime:Date.parse('2026-11-12T20:00:00Z')/1000};
    return Response.json({chart:{result:[{meta}]}});
  })});
  assert.equal(checked.length, 5);
  assert.deepEqual(result.candidates.map(item => [item.priceId,item.name,item.verified]), [
    ['TSLR',instruments.TSLR[0],true], ['TSLT',instruments.TSLT[0],true],
  ]);
});

test('Hong Kong fund search verifies the trading currency and name, prefers HKD among duplicate counters and honors explicit USD', async () => {
  const currencyById: Record<string, string> = {'9067.HK':'USD','3067.HK':'HKD','83088.HK':'CNY','3122.HK':'HKD'};
  const names: Record<string, string> = {'9067.HK':'iShares Hang Seng TECH ETF','3067.HK':'iShares Hang Seng TECH ETF','83088.HK':'ChinaAMC Hang Seng Tech Index ETF','3122.HK':'CSOP China Ultra Short-Term Bond ETF'};
  const ai: AiClient = {complete: async () => ({content: JSON.stringify({candidates: Object.keys(currencyById).map(id => ({
    name:'错误品牌', symbol:`HKEX:${id.split('.')[0]}`,ohlcId:id,type:'etf',
  }))}),model:'fixture'})};
  const checks: string[] = [];
  const fetchImpl = asFetch(async target => {
    const symbol = new URL(String(target)).pathname.split('/').at(-1)!;
    checks.push(symbol);
    return Response.json({chart:{result:[{meta:{symbol,instrumentType:'ETF',longName:names[symbol],currency:currencyById[symbol],regularMarketPrice:10,regularMarketTime:Date.parse('2026-11-12T08:00:00Z')/1000}}]}});
  });
  const quote = (item: AssetSearchCandidate) => [item.symbol,item.currency,item.name,item.verified];
  const result = await searchInstruments('港股恒生科技ETF', {ai, now, fetchImpl});
  assert.deepEqual(result.candidates.map(quote), [
    ['HKEX:3067','HKD',names['3067.HK'],true], ['HKEX:83088','CNY',names['83088.HK'],true],
  ]);
  checks.length = 0;
  const usd = await searchInstruments('港股恒生科技ETF美元柜台', {ai, now, fetchImpl});
  assert.deepEqual(usd.candidates.map(quote), [['HKEX:9067','USD',names['9067.HK'],true]]);
  assert.deepEqual(checks, ['9067.HK']);
  assert.throws(() => normalizeIdentifiedInstrument({name:'错配',symbol:'HKEX:3033',ohlcId:'9067.HK',type:'etf'}), /柜台代码/);
  assert.throws(() => normalizeIdentifiedInstrument({name:'错配',symbol:'NASDAQ:TSLL',ohlcId:'TSLS',type:'etf'}), /行情代码/);
});

test('a missing requested trading counter can be found via bounded native search and is still verified by the quote source', async () => {
  const hongKong = (id: string) => ({name:'iShares Hang Seng TECH ETF',symbol:`HKEX:${id}`,ohlcId:`${id}.HK`,type:'etf'});
  const fixture = (candidates: object[]) => ({content:JSON.stringify({candidates}),model:'fixture'});
  const ai: AiClient = {complete:async()=>fixture([hongKong('3067')])};
  let calls=0;
  const webAi: AiClient = {complete:async input=>{
    calls++;
    assert.equal(input.webSearch,true);
    assert.deepEqual(JSON.parse(input.prompt),{query:'香港上市恒生科技ETF的美元柜台',knownCodes:[]});
    return fixture([hongKong('9067'),hongKong('3067')]);
  }};
  const fetchImpl = asFetch(async url=>{
    assert.match(String(url),/\/9067\.HK\?/);
    const meta={symbol:'9067.HK',longName:'iShares Hang Seng TECH ETF',instrumentType:'ETF',currency:'USD',regularMarketPrice:10,regularMarketTime:Date.parse('2026-11-12T08:00:00Z')/1000};
    return Response.json({chart:{result:[{meta}]}});
  });
  const results=await searchInstruments('香港上市恒生科技ETF的美元柜台',{ai,webAi,now,fetchImpl});
  assert.deepEqual(results.candidates.map(c=>[c.symbol,c.currency,c.verified]),[['HKEX:9067','USD',true]]);
  assert.equal(calls,1);
  await searchInstruments('sh510300',{ai,webAi,verify:false});
  assert.equal(calls,1,'exact catalogue lookup does not spend a web search');
});

test('explicit crypto pairs preserve their quote currency, confirm the actual venue, and reject derivatives',async()=>{
  let aiCalls=0,quotes=0;
  const ai:AiClient={complete:async()=>{
    aiCalls++;
    return {content:JSON.stringify({name:'狗狗币',symbol:'BINANCE:DOGEUSDT',type:'crypto',ohlcId:'DOGE-USDT'}),model:'fixture'};
  }};
  const fetchImpl=asFetch(async url=>{
    quotes++;
    const instId=new URL(String(url)).searchParams.get('instId');
    assert.ok(instId==='BTC-USDC'||instId==='DOGE-USDT'||instId==='BTC-USDT');
    return Response.json({code:'0',data:[{instType:'SPOT',instId,last:'1',open24h:'1',ts:String(now().getTime())}]});
  });
  const search=(query:string)=>searchInstruments(query,{ai,now,fetchImpl});
  const btc=await search('用 USDC 报价的比特币现货');
  assert.deepEqual(btc.candidates.map(c=>[c.priceId,c.symbol,c.currency,c.verified]),[['BTC-USDC','OKX:BTCUSDC','USDC',true]]);
  await search('OKX:BTC/USDC');
  assert.equal(aiCalls,0);
  await assert.rejects(search('DOGE-USDT 永续合约'),{code:'CRYPTO_SPOT_ONLY'});
  await assert.rejects(search('币安 DOGEUSDT 现货'),{code:'CRYPTO_VENUE_UNAVAILABLE'});
  assert.equal(quotes,2);
  const spot=await search('狗狗币现货，不是合约');
  assert.equal(spot.candidates[0].symbol,'OKX:DOGEUSDT');
  assert.equal(aiCalls,1);
  const saved={...CATALOGUE[3],symbol:'BINANCE:BTCUSDT'};
  const legacy=await searchInstruments(saved.symbol,{ai,now,fetchImpl,savedInstruments:[saved]});
  assert.equal(legacy.candidates[0].symbol,'OKX:BTCUSDT');
  assert.match(legacy.note ?? '',/旧交易对代码/);
  assert.equal(saved.symbol,'BINANCE:BTCUSDT');
});

test('mainland Nasdaq-100 search verifies index and market, corrects issuers, and keeps the expected five with named quote metadata',async()=>{
  const ai:AiClient={complete:async()=>({model:'fixture',content:JSON.stringify({candidates:[
    {name:'广发纳斯达克100ETF',symbol:'SZSE:159938',type:'etf',ohlcId:'159938.SZ'},
    {name:'华安纳斯达克100ETF',symbol:'SZSE:159941',type:'etf',ohlcId:'159941.SZ'},
    {name:'Invesco QQQ',symbol:'NASDAQ:QQQ',type:'etf',ohlcId:'QQQ'},
  ]})})};
  const names:Record<string,string>={
    sz159938:'d2bdd2a9', // 医药
    sz159941:'c4c9d6b8455446', // 纳指ETF
    sh513100:'c4c9d6b8455446b9facca9', // 纳指ETF国泰
    sz159696:'c4c9313030455446', // 纳100ETF
    sh513300:'c4c9cbb9b4efbfcb455446bbaacfc4', // 纳斯达克ETF华夏
    sz159632:'c4c9cbb9b4efbfcb', // 纳斯达克
    sh513110:'c4c9d6b8455446bbaacca9b0d8c8f0', // 纳指ETF华泰柏瑞
  };
  const checked:string[]=[];
  const fetchImpl=asFetch(async url=>{
    const id=String(url).match(/s[hz]\d{6}/)?.[0];
    assert.ok(id && names[id]);checked.push(id);
    const parts=Array(33).fill('0');
    parts[2]='3';parts[3]=id==='sh513100'?'0':'3.2';parts[30]='2026-11-13';parts[31]='15:00:00';
    return new Response(Buffer.concat([Buffer.from(`var hq_str_${id}="`),Buffer.from(names[id],'hex'),Buffer.from(`,${parts.slice(1).join(',')}";`)]));
  });
  const search=(query:string)=>searchInstruments(query,{ai,now,fetchImpl,webAi:{complete:async()=>{throw new Error('The known funds should fill the results without another model call');}}});
  const result=await search('跟踪纳斯达克100的A股场内基金');
  assert.equal(result.candidates.length,5);
  assert.equal(result.candidates[0].name,'广发纳斯达克100ETF');
  assert.equal(result.candidates.some(c=>c.priceId==='sz159938'),false);
  assert.ok(result.candidates.every(c=>c.market==='cn'&&c.currency==='CNY'&&c.verified));
  assert.match(result.candidates.find(c=>c.priceId==='sh513100')?.verificationNote ?? '',/没有成交报价/);
  assert.equal(checked.length,7);
  const issued=await search('华安纳斯达克100ETF');
  assert.deepEqual(issued.candidates.map(c=>c.priceId),['sz159632']);
});

test('a broad index search refills verified alternatives after quote validation and never rechecks rejected codes',async()=>{
  const etf=(code:string)=>({name:'中证500ETF',symbol:`SSE:${code}`,type:'etf',ohlcId:`${code}.SS`});
  const initial=['510500','510510','512500','560500','515390'];
  const ai:AiClient={complete:async()=>({model:'fixture',content:JSON.stringify({candidates:initial.map(etf)})})};
  const asked:string[][]=[];
  const webAi:AiClient={complete:async input=>{
    assert.equal(input.webSearch,true);
    asked.push(JSON.parse(input.prompt).knownCodes);
    return {model:'fixture',content:JSON.stringify({candidates:['510500','515390','510580'].map(etf)})};
  }};
  const checks:string[]=[];
  const result=await searchInstruments('场内跟踪中证500的ETF',{ai,webAi,now,fetchImpl:asFetch(async url=>{
    const id=String(url).match(/sh\d{6}/)?.[0];
    assert.ok(id);checks.push(id);
    const parts=Array(33).fill('0');
    parts[0]=id==='sh515390'?'CSI 300 ETF':'CSI 500 ETF';parts[2]='3';parts[3]='3.2';parts[30]='2026-11-13';parts[31]='15:00:00';
    return new Response(`var hq_str_${id}="${parts.join(',')}";`);
  })});
  assert.equal(result.candidates.length,5);
  assert.equal(result.candidates[0].priceId,'sh510500');
  assert.equal(result.candidates.at(-1)?.priceId,'sh510580');
  assert.equal(checks.length,new Set(checks).size);
  assert.deepEqual(asked,[initial.map(code=>`SSE:${code}`)]);
});

test('mainland CSI 300 broad lookup fills an omitted exchange abbreviation from the matching fund catalogue',async()=>{
  const first=['510300','510330','510310','515330'];
  const ai:AiClient={complete:async()=>({model:'fixture',content:JSON.stringify({candidates:first.map(code=>({
    name:'沪深300ETF',symbol:`SSE:${code}`,type:'etf',ohlcId:`${code}.SS`,
  }))})})};
  const result=await searchInstruments('场内跟踪沪深300的ETF',{ai,now,fetchImpl:asFetch(async url=>{
    const id=String(url).match(/s[hz]\d{6}/)?.[0];
    assert.ok(id);
    const parts=Array(33).fill('0');
    parts[0]=id==='sz159919'?'300ETF':'CSI 300 ETF';parts[2]='3';parts[3]='3.2';parts[30]='2026-11-13';parts[31]='15:00:00';
    return new Response(`var hq_str_${id}="${parts.join(',')}";`);
  })});
  assert.deepEqual(result.candidates.map(item=>item.priceId),[...first.map(code=>'sh'+code),'sz159919']);
  assert.equal(result.candidates.at(-1)?.name,'嘉实沪深300ETF');
});

test('mainland S&P 500 search rejects an existing off-index code and fills the verified issuer names',async()=>{
  assert.equal(verifiedFundName('sz159612','国泰标普'),'国泰标普500ETF');
  assert.equal(verifiedFundName('sh513660','恒生通'),'恒生通');
  const fund=(id:string)=>({name:'标普500ETF',symbol:id.startsWith('sh')?`SSE:${id.slice(2)}`:`SZSE:${id.slice(2)}`,
    type:'etf',priceId:id});
  const ai: AiClient = {complete:async()=>({model:'fixture',content:JSON.stringify({
    candidates:['sh513500','sh513650','sz159655','sh513660'].map(fund),
  })})};
  const names:Record<string,string> = {sh513500:'S&P 500',sh513650:'S&P 500 ETF',sz159655:'S&P 500 ETF',sh513660:'Hang Seng ETF',sz159612:'S&P 500 ETF'};
  const checks:string[]=[];
  const result=await searchInstruments('A股场内跟踪标普500的ETF',{ai,now,fetchImpl:asFetch(async url=>{
    const id=String(url).match(/s[hz]\d{6}/)?.[0];
    assert.ok(id && names[id]);checks.push(id);
    const parts=Array(33).fill('0');parts[0]=names[id];parts[2]='3';parts[3]='3.2';parts[30]='2026-11-13';parts[31]='15:00:00';
    return new Response(`var hq_str_${id}="${parts.join(',')}";`);
  }),webAi:{complete:async()=>{assert.fail('four known listings should not need another AI request');}}});
  assert.ok(checks.includes('sh513660'));
  assert.deepEqual(result.candidates.map(c=>[c.priceId,c.name,c.verified]),[
    ['sh513500','博时标普500ETF',true],['sh513650','南方标普500ETF',true],
    ['sz159655','华夏标普500ETF',true],['sz159612','国泰标普500ETF',true],
  ]);
  assert.ok(result.candidates.every(c=>c.quote?.instrumentId===c.id && c.quote.price==='3.2'));
  assert.ok(!('quote' in validateInstrument(result.candidates[0])));
  const withoutRefresh=await searchInstruments('SSE:513500',{
    ai,verify:false,savedInstruments:result.candidates,
  });
  assert.equal(withoutRefresh.candidates[0].quote,undefined);
});

test('colloquial Nasdaq leverage recognizes QLD from its provider name and rejects a long single-stock fund',async()=>{
  const names:Record<string,[string,string]> = {
    TSLL:['Direxion Daily TSLA Bull 2X Shares','ETF'],
    QQQ:['Invesco QQQ Trust','ETF'],
    QLD:['ProShares Ultra QQQ','ETF'],
  };
  const ai: AiClient={complete:async()=>({model:'fixture',content:JSON.stringify({candidates:['TSLL','QQQ'].map(ohlcId=>({
    name:'AI 候选',symbol:`NASDAQ:${ohlcId}`,ohlcId,type:'etf',
  }))})})};
  const fetchImpl=asFetch(async target=>{
    const symbol=new URL(String(target)).pathname.split('/').at(-1)!;
    assert.ok(names[symbol]);
    const [longName,instrumentType]=names[symbol];
    return Response.json({chart:{result:[{meta:{symbol,longName,instrumentType,currency:'USD',regularMarketPrice:10,regularMarketTime:Date.parse('2026-11-12T20:00:00Z')/1000}}]}});
  });
  const result=await searchInstruments('剔除特斯拉，我想找美股做两倍多的纳指ETF',{ai,now,fetchImpl});
  assert.deepEqual(result.candidates.map(c=>[c.symbol,c.priceId,c.verified]),[['NYSEARCA:QLD','QLD',true]]);
  assert.match(result.candidates[0].name,/每日2倍做多/);
  await assert.rejects(searchInstruments('纳指综合指数两倍多ETF',{ai,now,fetchImpl}),{code:'ASSET_NOT_FOUND'});
});

test('a deduplicated Hong Kong index search refills candidates past a rejected first web result', async()=>{
  const hk=(id:string)=>({name:'查询结果',symbol:`HKEX:${id}`,type:'etf',ohlcId:`${id}.HK`});
  const fixture=(ids:string[])=>({model:'fixture',content:JSON.stringify({candidates:ids.map(hk)})});
  const ai: AiClient={complete:async()=>fixture(['9086','3086','3034','2834','3122'])};
  const webAi: AiClient={complete:async()=>fixture(['3123','3101','3102'])};
  const names:Record<string,string>={
    '9086.HK':'ChinaAMC Nasdaq 100 ETF','3086.HK':'ChinaAMC Nasdaq 100 ETF','3034.HK':'CSOP Nasdaq 100 ETF',
    '2834.HK':'iShares Nasdaq 100 ETF','3122.HK':'Bond Fund ETF','3123.HK':'Preferred Shares ETF',
    '3101.HK':'Fixture A Nasdaq 100 ETF','3102.HK':'Fixture B Nasdaq 100 ETF',
  };
  const result=await searchInstruments('能在港股买到的跟踪纳指100的ETF',{ai,webAi,now,fetchImpl:asFetch(async target=>{
    const symbol=new URL(String(target)).pathname.split('/').at(-1)!;
    assert.ok(names[symbol]);
    return Response.json({chart:{result:[{meta:{symbol,longName:names[symbol],instrumentType:'ETF',
      currency:symbol==='9086.HK'?'USD':'HKD',regularMarketPrice:10,regularMarketTime:Date.parse('2026-11-12T08:00:00Z')/1000}}]}});
  })});
  assert.deepEqual(result.candidates.map(c=>c.symbol),['HKEX:3086','HKEX:3034','HKEX:2834','HKEX:3101','HKEX:3102']);
});

test('disabled AI falls back honestly to catalogue/direct codes, unsupported names do not invent assets', async () => {
  const known = await searchInstruments('比特币', { ai: disabled, verify: false }); assert.equal(known.method, 'catalogue'); assert.equal(known.candidates[0].verified, false); assert.ok(known.note?.includes('AI'));
  const code = await searchInstruments('sh512100', { ai: disabled, verify: false }); assert.equal(code.candidates[0].priceId, 'sh512100');
  await assert.rejects(searchInstruments('完全不存在的神奇股票', { ai: disabled, verify: false }), { code: 'SEARCH_UNAVAILABLE' });
});

test('nonexistent AI symbol is rejected instead of returning a savable hallucinated asset', async () => {
  const ai: AiClient = { complete: async () => ({ content: JSON.stringify({ ...aiAsset, priceId: '999999.SS', ohlcId: '999999.SS', symbol: 'SSE:999999' }), model: 'test' }) };
  await assert.rejects(searchInstruments('某未知ETF', { ai, fetchImpl: asFetch(async () => new Response('var hq_str_sh999999="";')) }), { code: 'ASSET_NOT_FOUND' });
});

test('a new qualified code keeps its requested market and ticker when AI returns another instrument', async () => {
  const ai: AiClient = { complete: async () => ({ content: JSON.stringify(aiAsset), model: 'fixture' }) };
  const checked: string[] = [];
  const fetchImpl = asFetch(async url => {
    checked.push(String(url));
    return new Response('var hq_str_sh512880="";');
  });
  const direct = await searchInstruments('512880.SS', { ai, verify: false });
  assert.equal(direct.method, 'catalogue');
  assert.equal(direct.candidates[0]?.symbol, 'SSE:512880');
  assert.match(direct.note ?? '', /代码与输入不同/);
  await assert.rejects(searchInstruments('sh512880', { ai, fetchImpl }), { code: 'ASSET_NOT_FOUND' });
  assert.equal(checked.length, 1);
  assert.match(checked[0], /sh512880/);
  const parts = Array(33).fill('0');
  parts[2] = '1.2';
  parts[3] = '1.3';
  parts[30] = '2026-11-13';
  parts[31] = '15:00:00';
  const payload = Buffer.concat([
    Buffer.from('var hq_str_sh512880="'),
    Buffer.from('d6a4c8af455446', 'hex'), // 证券ETF in the provider's GB18030 encoding.
    Buffer.from(`,${parts.slice(1).join(',')}";`),
  ]);
  const named = await searchInstruments('sh512880', {
    ai, now, fetchImpl: asFetch(async () => new Response(new Uint8Array(payload))),
  });
  assert.equal(named.candidates[0]?.name, '证券ETF');
  assert.equal(named.candidates[0]?.symbol, 'SSE:512880');
  assert.equal(named.candidates[0]?.verified, true);
});

test('older OKX daily candles use an exclusive open timestamp and keep only valid closed rows', async () => {
  const openedAt = Date.parse('2026-10-01T00:00:00Z'), day = 86_400_000;
  const row = (ms: number, closed = '1') => [String(ms), '3', '4', '2', '3.5', '1', '1', '1', closed];
  const rows = [row(openedAt), row(openedAt - day), row(openedAt - day), row(openedAt - 2 * day, '0'), row(openedAt - 3 * day)];
  const bars = await fetchOlderCryptoDaily(CATALOGUE[3], {
    time: '2026-10-02T00:00:00.000Z',
  }, { fetchImpl: asFetch(async url => {
    const request = new URL(String(url));
    assert.equal(request.pathname, '/api/v5/market/history-candles');
    assert.equal(request.searchParams.get('after'), String(openedAt));
    assert.equal(request.searchParams.get('bar'), '1Dutc');
    return Response.json({ code: '0', data: rows });
  }) });
  assert.deepEqual(bars.map(bar => bar.sessionDate), ['2026-09-28', '2026-09-30']);
});

test('early-history fetch returns an empty page when the provider has reached its oldest candle', async () => {
  const bars = await fetchOlderCryptoDaily(CATALOGUE[3], { time: '2025-01-02T00:00:00.000Z' },
    { fetchImpl: asFetch(async () => Response.json({ code: '0', data: [] })) });
  assert.deepEqual(bars, []);
});

test('exact exchange codes use the matched asset without allowing AI to substitute another code', async () => {
  let aiCalls = 0;
  const ai: AiClient = { complete: async () => { aiCalls++; throw new Error('Exact code needs no model'); } };
  const parts = Array(33).fill('0');
  parts[2] = '3.0';
  parts[3] = '3.2';
  parts[30] = '2026-11-13';
  parts[31] = '15:00:00';
  const result = await searchInstruments(' sse:510300 ', {
    ai, now, fetchImpl: asFetch(async url => {
      assert.match(String(url), /sh510300/);
      return new Response(`var hq_str_sh510300="${parts.join(',')}";`);
    }),
  });
  assert.equal(aiCalls, 0);
  assert.equal(result.method, 'catalogue');
  assert.equal(result.candidates[0]?.id, 'cn:sh510300');
  assert.equal(result.candidates[0]?.verified, true);
  const saved = normalizeIdentifiedInstrument({ ...aiAsset, name: '半导体ETF', symbol: 'SSE:512480', priceId: '512480.SS', ohlcId: '512480.SS' });
  const savedResult = await searchInstruments('SH512480', {
    ai, now, savedInstruments: [saved], fetchImpl: asFetch(async url => {
      assert.match(String(url), /sh512480/);
      return new Response(`var hq_str_sh512480="${parts.join(',')}";`);
    }),
  });
  assert.equal(savedResult.method, 'catalogue');
  assert.equal(savedResult.candidates[0]?.id, saved.id);
  assert.equal(savedResult.candidates[0]?.verified, true);
  assert.equal(aiCalls, 0);
});

test('Sina zero trade with an identified instrument verifies search without inventing a current price', async () => {
  const parts = Array(33).fill('0');
  parts[0] = '南方中证500ETF';
  parts[2] = '6.334';
  parts[3] = '0.000';
  parts[30] = '2026-11-17';
  parts[31] = '09:12:47';
  const fetchImpl = asFetch(async () => new Response(`var hq_str_sh510500="${parts.join(',')}";`));
  const match = await searchInstruments('SSE:510500', { ai: disabled, now, fetchImpl });
  assert.equal(match.candidates[0]?.verified, true);
  assert.match(match.candidates[0]?.verificationNote ?? '', /没有成交报价/);
  await assert.rejects(fetchQuote(CATALOGUE[1], { now, fetchImpl }), { code: 'MARKET_NO_TRADE' });
});
