import assert from 'node:assert/strict';
import test from 'node:test';
import type { Instrument, Quote } from '../shared/contracts.ts';
import { cardQuoteStatus, scheduledQuotePause, type QuoteHealth } from '../web/quote-session.ts';
import { ruleStatus } from '../web/rule-status.ts';
import { createPosition, positionView } from './domain.ts';

const cn: Instrument = {id:'SSE:512480',symbol:'SSE:512480',name:'半导体 ETF',market:'cn',type:'etf',currency:'CNY',priceSource:'sina',priceId:'sh512480',newsKeywords:[]};
const us: Instrument = {...cn,id:'NASDAQ:AAPL',symbol:'NASDAQ:AAPL',name:'苹果',market:'us',type:'stock',currency:'USD',priceSource:'yahoo',priceId:'AAPL'};

test('card quote status does not mistake provider failures or no-trade for a scheduled pause', () => {
  assert.equal(cardQuoteStatus('fresh',undefined,null),null);
  assert.deepEqual(cardQuoteStatus('stale',undefined,'午间休市'),{label:'午间休市',tone:'muted'});
  assert.deepEqual(cardQuoteStatus('stale',{id:cn.id,error:'provider failure'},'午间休市'),{label:'行情更新失败',tone:'warning'});
  assert.deepEqual(cardQuoteStatus('fresh',{id:cn.id,status:'no_trade'},null),{label:'暂无新成交',tone:'muted'});
  assert.deepEqual(cardQuoteStatus(undefined,{id:cn.id,error:'provider failure'},null),{label:'行情读取失败',tone:'warning'});
  assert.deepEqual(cardQuoteStatus('stale',undefined,null),{label:'报价待更新',tone:'warning'});
});

function label(instrument: Instrument, asOf: string, observed: string, healthPatch: Partial<QuoteHealth> = {}) {
  const quote: Quote = {instrumentId:instrument.id,price:'1',currency:instrument.currency,asOf,receivedAt:observed,source:instrument.priceSource,quality:'stale'};
  const view = positionView(createPosition({holdingEnabled:false},instrument.id), instrument, quote);
  return scheduledQuotePause(view, {id:instrument.id,asOf,checkedAt:observed,...healthPatch}, Date.parse(observed), 300);
}

test('a successful A-share observation labels the lunch break only for a same-morning quote', () => {
  const morning='2026-11-17T03:30:00Z';
  assert.equal(label(cn, morning, '2026-11-17T04:28:30Z'), '午间休市');
  assert.equal(label(cn, morning, '2026-11-17T05:01:00Z'), null);
  assert.equal(label(cn, '2026-11-16T03:30:00Z', '2026-11-17T04:28:30Z'), null);
  assert.equal(label(cn, '2026-11-17T02:30:00Z', '2026-11-17T04:28:30Z'), null);
});

test('market session context cannot mask source errors, no-trade receipts, or a stalled poll', () => {
  const morning='2026-11-17T03:30:00Z', observed='2026-11-17T04:28:30Z';
  for (const patch of [{error:'provider failed'},{status:'no_trade'},{status:'older_quote',error:null},{status:'quote_error',error:null},{checkedAt:'2026-11-17T04:00:00Z'},{asOf:'2026-11-17T03:20:00Z'}]) {
    assert.equal(label(cn, morning, observed, patch), null);
  }
});

test('mainland close uses end-of-session quotes, including delayed Sina timestamps', () => {
  const close='2026-11-18T07:34:59Z', evening='2026-11-18T11:13:05Z';
  for(const type of ['etf','stock','index'] as const) assert.equal(label({...cn,type},close,evening),'已收盘');
  assert.equal(label(cn,'2026-11-18T07:00:00Z','2026-11-18T07:29:59Z'),null);
  assert.equal(label(cn,'2026-11-18T07:00:00Z','2026-11-18T07:30:00Z'),'已收盘');
  assert.equal(label(cn,'2026-11-18T06:56:00Z',evening),null);
  assert.equal(label(cn,'2026-11-18T09:00:00Z',evening),null);
  assert.equal(label({...cn,market:'crypto',type:'crypto',priceSource:'okx'},close,evening),null);
  assert.equal(label({...cn,priceSource:'yahoo'},close,evening),null);
  assert.equal(label(cn,close,'2026-11-19T11:13:00Z'),null);
  assert.equal(label(cn,close,evening,{status:'older_quote',error:null}),null);
  assert.equal(label(cn,close,'2026-11-18T07:40:00Z',{checkedAt:'2026-11-18T07:32:00Z'}),null);
  assert.equal(label(cn,close,evening,{status:'history_error',error:'日线读取失败'}),'已收盘');
  assert.deepEqual(cardQuoteStatus('stale',{id:cn.id,status:'history_error',error:'日线读取失败'},'已收盘'),{label:'已收盘',tone:'muted'});
  assert.equal(ruleStatus({enabled:true,mode:'cross',metric:'price'},undefined,undefined,'stale').label,'等待新行情');
  assert.equal(ruleStatus({enabled:true,mode:'cross',metric:'rsi'},undefined,undefined,'stale',{status:'history_error'}).label,'等待日线更新');
});

test('mainland closures require the latest trading date and expire at the next opening auction', () => {
  const friday='2026-11-20T07:35:00Z';
  assert.equal(label(cn,friday,'2026-11-22T09:00:00Z'),'周末休市');
  assert.equal(label(cn,friday,'2026-11-23T01:14:59Z'),'开盘前');
  assert.equal(label(cn,friday,'2026-11-23T01:15:00Z'),null);
  assert.equal(label(cn,friday,'2026-11-24T01:14:59Z'),null);
  const lastBeforeHoliday='2026-09-30T07:35:00Z';
  assert.equal(label(cn,lastBeforeHoliday,'2026-10-07T08:00:00Z'),'节假日休市');
  assert.equal(label(cn,lastBeforeHoliday,'2026-10-08T01:14:59Z'),'开盘前');
  assert.equal(label(cn,lastBeforeHoliday,'2026-10-08T01:15:00Z'),null);
  assert.equal(label(cn,'2026-09-29T07:35:00Z','2026-10-07T08:00:00Z'),null);
  assert.equal(label(cn,'2026-10-07T03:30:00Z','2026-10-07T04:00:00Z'),null);
});

test('US shares use New York regular hours across daylight-saving time without labeling futures or old quotes', () => {
  assert.equal(label(us, '2026-11-16T21:00:00Z', '2026-11-17T04:28:30Z'), '常规交易时段外');
  assert.equal(label(us, '2026-07-20T20:00:00Z', '2026-07-20T21:00:00Z'), '常规交易时段外');
  assert.equal(label(us, '2026-07-20T13:32:00Z', '2026-07-20T14:02:00Z'), null);
  assert.equal(label(us, '2026-11-13T21:00:00Z', '2026-11-17T04:28:30Z'), null);
  assert.equal(label({...us, type:'index'}, '2026-11-16T21:00:00Z', '2026-11-17T04:28:30Z'), null);
});
