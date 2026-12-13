import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Bar, Instrument, Quote } from '../shared/contracts.ts';
import type { ChartPriceBasis } from '../shared/chart-price-basis.ts';
import { mainlandLastClosedDate } from '../shared/mainland-session.ts';
import { createApplication } from './app.ts';
import { createPosition } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { rememberOlderDailyPage } from './chart-history.ts';
import { parseFundActions } from './strategy-fund-actions.ts';
import { Store } from './store.ts';
import { directionAtReference, fundChartReference, fundChartReminderPrice, priceAlertFromClose } from '../web/price-target.ts';

const etf: Instrument = {...CATALOGUE[0],id:'test:512480',symbol:'SSE:512480',priceId:'sh512480',type:'etf',market:'cn',priceSource:'sina',currency:'CNY'};
const btc = CATALOGUE.find(item=>item.market==='crypto')!;
const now = () => new Date('2026-11-19T08:00:00Z');
const source = `<title>半导体(512480)基金分红送配</title>
<table><thead><tr><th>权益登记日</th><th>除息日</th><th>每10份分红</th><th>分红发放日</th></tr></thead><tbody><tr><td>暂无分红信息</td></tr></tbody></table>
<table><thead><tr><th>拆分折算日</th><th>拆分类型</th><th>拆分折算比例</th></tr></thead><tbody><tr><td>基金</td><td>2026-07-02</td><td>份额拆分</td><td>1:2</td></tr></tbody></table>`;
const candle = (sessionDate:string, close:string):Bar => ({
  time:sessionDate+'T07:00:00.000Z',sessionDate,open:close,high:close,low:close,close,
});

async function scenario(verify: boolean, use: (read:(id:string,day:string,signedIn?:boolean)=>Promise<Response>, requests:()=>number)=>Promise<void>,
  {seedVerified=false, lastClose=false}: {seedVerified?:boolean;lastClose?:boolean} = {}) {
  const store = new Store();
  for (const instrument of [etf,btc]) {
    store.put('instruments',instrument);
    store.put('positions',{...createPosition({holdingEnabled:false},instrument.id),id:instrument.id});
  }
  const recent = [candle('2026-07-02','10'),candle('2026-07-03','5'),candle('2026-11-18','6')];
  if (lastClose) recent.push(candle('2026-11-19','0.779'));
  store.put('bars',{id:etf.id,bars:recent,fetchedAt:now().toISOString()});
  rememberOlderDailyPage(store,etf,recent[0].time,[candle('2021-03-25','20')]);
  if (seedVerified) store.put('verifiedFundActions',{id:'512480',checkedAt:now().getTime()-7_200_000,rows:parseFundActions(source,'512480')});
  let requests=0;
  const {app} = createApplication({store,now,token:'chart-basis-test-token',fetchImpl:async address=>{
    requests++;
    assert.equal(String(address),'https://fundf10.eastmoney.com/fhsp_512480.html');
    return verify ? new Response(source) : new Response('unavailable',{status:503});
  }});
  const listener = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>listener.once('listening',resolve));
  try {
    const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    await use((id,day,signedIn=true)=>fetch(`${origin}/api/v1/positions/${encodeURIComponent(id)}/chart-price-basis?date=${encodeURIComponent(day)}`,{
      headers:signedIn ? {Authorization:'Bearer chart-basis-test-token'} : undefined,
    }),()=>requests);
  } finally {
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
    store.close();
  }
}

test('compute an ETF chart threshold in the current unit using only splits after the selected day',async()=>{
  await scenario(true,async read=>{
    const response = await read(etf.id,'2026-07-02');
    assert.equal(response.status,200);
    const adjusted = await response.json();
    assert.equal(adjusted.status,'adjusted');
    assert.deepEqual(adjusted.splits,[{day:'2026-07-03',ratio:'2'}]);
    const price = fundChartReminderPrice('10',adjusted);
    assert.equal(price,'5');
    assert.deepEqual(priceAlertFromClose(price!,{price:'6',quality:'fresh'}),{threshold:'5',operator:'below'});
    assert.equal(fundChartReminderPrice('2.701',adjusted),'1.351');
    assert.deepEqual(await (await read(etf.id,'2026-07-03')).json(),{status:'same'});
    const multiple = await (await read(etf.id,'2021-03-25')).json();
    assert.equal(multiple.ratio,'4');
    assert.equal(fundChartReminderPrice('20',multiple),'5');
    assert.deepEqual(await (await read(etf.id,'2020-01-01')).json(),{status:'unavailable'});
    assert.equal((await read(etf.id,'2026-02-30')).status,400);
    assert.equal((await read(btc.id,'2026-07-02')).status,422);
    assert.equal((await read(etf.id,'2026-07-02',false)).status,401);
  });
});

test('partial issuer evidence is insufficient for a default threshold',async()=>{
  await scenario(false,async (read,requests)=>{
    assert.deepEqual(await (await read(etf.id,'2026-11-19')).json(),{status:'same'});
    assert.equal(requests(),0);
    const pending: ChartPriceBasis = await (await read(etf.id,'2026-07-02')).json();
    assert.equal(pending.status,'unavailable');
    assert.equal(fundChartReminderPrice('10',pending),null);
  });
});

test('the chart reuses recently verified same-day fund data without waiting for the supplier',async()=>{
  await scenario(false,async (read,requests)=>{
    const result = await (await read(etf.id,'2026-07-02')).json();
    assert.equal(result.ratio,'2');
    assert.equal(requests(),0);
  },{seedVerified:true});
});

test('an ETF draft uses the confirmed latest close when the quote is stale',async()=>{
  await scenario(true,async read=>{
    const verified:ChartPriceBasis = await (await read(etf.id,'2026-07-02')).json();
    const quote:Quote = {instrumentId:etf.id,price:'1.7',currency:'CNY',quality:'stale',source:'sina',asOf:'2026-11-18T07:00:00Z',receivedAt:'2026-11-18T07:00:00Z'};
    const basis = fundChartReference(quote,verified);
    assert.deepEqual(basis,{kind:'close',price:'0.779',observedAt:'2026-11-19'});
    assert.equal(directionAtReference('1.35',basis),'above');
    assert.equal(directionAtReference('0.779',basis),undefined);
    assert.equal(directionAtReference('1.35',fundChartReference({...quote,quality:'fresh'},verified)),'below');
  },{lastClose:true});
});

test('the latest expected close excludes weekends, lunchtime and the daily publication buffer',()=>{
  assert.equal(mainlandLastClosedDate(Date.parse('2026-11-21T08:00:00Z')),'2026-11-20');
  assert.equal(mainlandLastClosedDate(Date.parse('2026-11-19T04:00:00Z')),'2026-11-18');
  assert.equal(mainlandLastClosedDate(Date.parse('2026-11-19T07:34:59Z')),'2026-11-18');
  assert.equal(mainlandLastClosedDate(Date.parse('2026-11-19T07:35:00Z')),'2026-11-19');
  assert.equal(mainlandLastClosedDate(Date.parse('2027-01-01T08:00:00Z')),null);
});
