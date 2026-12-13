import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Bar, EventRecord, Instrument } from '../shared/contracts.ts';
import { createApplication } from './app.ts';
import { rememberOlderDailyPage } from './chart-history.ts';
import { Store } from './store.ts';
import { triggerPriceContext } from './trigger-price-context.ts';

const btc: Instrument = {id:'btc',name:'BTC',symbol:'BINANCE:BTCUSDT',market:'crypto',type:'crypto',
  currency:'USDT',priceSource:'okx',priceId:'BTC-USDT',newsKeywords:[]};
const quote = {instrumentId:btc.id,price:'104.00000001',currency:btc.currency,asOf:'2026-11-16T23:59:59.000Z',source:'OKX',quality:'fresh'};
const event: EventRecord = {id:'trigger:1',kind:'rule',title:'原规则',body:'触发说明',occurredAt:'2026-11-17T00:00:00.000Z',
  channelIds:[],positionId:'removed',evidence:{quote,position:{instrumentId:btc.id},rule:{metric:'rsi'}}};
const bar = (day:number,close:string): Bar => ({time:`2026-11-${day+1}T00:00:00.000Z`,sessionDate:`2026-11-${day}`,
  open:close,high:close,low:close,close});
const series = [bar(15,'100'),bar(16,'110'),bar(17,'112'),bar(18,'115')];
const now = new Date('2026-11-18T12:00:00.000Z');

test('trigger chart anchors to the recorded evaluation, independent of live position and quote', () => {
  const store = new Store();
  try {
    store.put('instruments',btc);
    store.put('events',event);
    store.put('positions',{id:'removed',instrumentId:'another'});
    const result = triggerPriceContext(store,event.id,now,instrument=>{
      assert.equal(instrument.id,btc.id);
      return series;
    });
    assert.equal(result.status,'available');
    if (result.status!=='available') return;
    assert.equal(result.source,'OKX');
    assert.equal(result.comparison.closeAtOrBefore.session,'2026-11-16');
    assert.equal(result.comparison.closeAtOrBefore.close,'110');
    assert.equal(result.comparison.closeAfter?.close,'112');
    assert.deepEqual(result.candles.map(row=>row[4]),['100','110','112']);
  } finally { store.close(); }
});

test('retained daily pages cover older triggers, with explicit missing-history boundaries', () => {
  const store = new Store();
  try {
    store.put('instruments',btc);
    store.put('events',event);
    const recent = series.slice(2);
    assert.deepEqual(triggerPriceContext(store,event.id,now,()=>recent),{status:'before-history',earliest:'2026-11-17'});
    assert.deepEqual(triggerPriceContext(store,event.id,now,()=>[]),{status:'no-history'});
    rememberOlderDailyPage(store,btc,recent[0].time,series.slice(0,2));
    const result = triggerPriceContext(store,event.id,now,()=>recent);
    assert.equal(result.status,'available');
    if (result.status==='available') assert.deepEqual(result.candles.map(row=>row[4]),['100','110','112']);
    const beforeNext = triggerPriceContext(store,event.id,new Date('2026-11-17T13:00:00.000Z'),()=>recent);
    assert.equal(beforeNext.status,'available');
    if (beforeNext.status==='available') assert.equal(beforeNext.comparison.closeAfter,null);
    const original = store.get('events',event.id);
    assert.deepEqual(original,event);
    store.put('events',{...event,evidence:{quote,position:{instrumentId:'another'}}});
    assert.deepEqual(triggerPriceContext(store,event.id,now,()=>assert.fail('Unbound snapshot cannot read prices')),{status:'missing-quote'});
    store.put('events',{...event,evidence:{quote:{...quote,currency:'CNY'}}});
    assert.deepEqual(triggerPriceContext(store,event.id,now,()=>assert.fail('Currency mismatch cannot read prices')),{status:'instrument-unavailable'});
  } finally { store.close(); }
});

test('historical candle HTTP route reads authenticated rule records without requesting new prices or writing history', async ()=>{
  const store = new Store(), token = 'isolated-trigger-chart-token';
  store.put('instruments',btc);
  store.put('events',event);
  store.put('events',{...event,id:'test-notification',kind:'test'});
  store.put('bars',{id:btc.id,bars:series,fetchedAt:now.toISOString()});
  const {app} = createApplication({store,token,now:()=>now,
    fetchImpl:(async()=>assert.fail('Historical chart uses only saved prices')) as typeof fetch});
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/events/`;
  const read = (id:string,authenticated=true)=>fetch(base+encodeURIComponent(id)+'/daily-context',{
    headers:authenticated ? {Authorization:`Bearer ${token}`} : {},
  });
  try {
    assert.equal((await read(event.id,false)).status,401);
    assert.equal((await read('test-notification')).status,404);
    assert.equal((await read('another-workspace-id')).status,404);
    const response = await read(event.id);
    assert.equal(response.status,200);
    assert.equal((await response.json()).comparison.closeAtOrBefore.close,'110');
    assert.equal(store.list('eventViews').length,0);
    assert.equal(store.list('deliveries').length,0);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
