import assert from 'node:assert/strict';
import test from 'node:test';
import { backtestStrategy, strategyInputs } from './strategy-backtest.ts';
import { createStrategyHistory } from './strategy-history.ts';
import { factorValues } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { dayMs } from '../shared/mainland-session.ts';
import { strategyCalendarCovers, strategyGap, strategyRangeClipped } from '../shared/strategy-data.ts';
import { equityIndexAt } from '../web/strategy-equity.ts';
import type { AddressInfo } from 'node:net';
import { createApplication } from './app.ts';
import { Store } from './store.ts';

const bars = [
  {open:'100',close:'90'}, {open:'80',close:'110'},
  {open:'120',close:'90'}, {open:'100',close:'90'},
].map((prices,i)=>({...prices,high:'150',low:'70',time:`2026-11-0${i+2}T00:00:00Z`,sessionDate:`2026-11-0${i+1}`}));

test('threshold signals fill on the next open, charge both sides, and leave last-day signals unfilled',()=>{
  const input=strategyInputs({capital:'1010',buy:'90',sell:'110',feeBps:'100',to:'2026-11-03'});
  const result=backtestStrategy(input,bars);
  assert.deepEqual(result.trades,[
    {side:'buy',signalDay:'2026-11-01',fillDay:'2026-11-02',price:'80',units:'12.5',fee:'10'},
    {side:'sell',signalDay:'2026-11-02',fillDay:'2026-11-03',price:'120',units:'12.5',fee:'15'},
  ]);
  assert.equal(result.summary.endingEquity,'1485');
  assert.equal(result.summary.fees,'25');
  assert.equal(result.summary.heldAtEnd,false);
  assert.deepEqual(result.summary.pending,{side:'buy',signalDay:'2026-11-03'});
  assert.equal(result.points[0].equity,'1010');
  assert.equal(result.points[0].benchmark,'900');
});

test('date start begins in cash and open positions are marked at the last close without inferring intraday trades',()=>{
  const result=backtestStrategy(strategyInputs({capital:'1000',buy:'90',sell:'110',from:'2026-11-03'}),bars);
  assert.equal(result.trades.length,1);
  assert.equal(result.trades[0].side,'buy');
  assert.equal(result.summary.endingEquity,'900');
  assert.equal(result.summary.maxDrawdownPercent,'10');
  assert.equal(result.summary.heldAtEnd,true);
  assert.equal(backtestStrategy(strategyInputs({capital:'1000',buy:'85',sell:'130'}),bars).trades.length,0);
  assert.throws(()=>strategyInputs({capital:'1000',buy:'110',sell:'90'}),/买入价必须/);
  assert.throws(()=>strategyInputs({capital:'1000',buy:'90',sell:'110',to:'2026-11-31'}),/日期/);
  assert.throws(()=>backtestStrategy(strategyInputs({capital:'1000',buy:'90',sell:'110',from:'2026-11-04'}),bars),/至少需要两根/);
});

test('factor strategies warm up only from past closes and wait for the next open',()=>{
  const history = Array.from({length:24},(_,i)=>{
    const time=new Date(Date.UTC(2026,10,i+1)).toISOString();
    const close=String(i<20?120-i: i===20?91:180);
    return {time,sessionDate:time.slice(0,10),open:close,high:close,low:close,close};
  });
  for(const [metric,buy,sell] of [['rsi','30','70'],['maDeviation','-2','10']] as const){
    const inputs=strategyInputs({capital:'10000',buy,sell,metric,from:'2026-11-21'});
    const result=backtestStrategy(inputs,history);
    assert.equal(result.summary.warmupBars,20);
    assert.equal(result.summary.unavailableBars,0);
    assert.equal(result.points[0].equity,'10000');
    assert.equal(result.points[0].factor,factorValues(history.slice(0,21))[metric]);
    assert.equal(result.trades[0].signalDay,'2026-11-21');
    assert.equal(result.trades[0].fillDay,'2026-11-22');
    assert.equal(result.trades[0].price,history[21].open);
    const noWarmup=backtestStrategy(inputs,history.slice(20));
    assert.equal(noWarmup.summary.unavailableBars,4);
    assert.equal(noWarmup.trades.length,0);
  }
  assert.throws(()=>strategyInputs({metric:'rsi',capital:'1000',buy:'-1',sell:'70'}),/RSI/);
  assert.throws(()=>strategyInputs({metric:'unknown',capital:'1000',buy:'1',sell:'2'}),/指标无效/);
});

function cryptoBar(day: number) {
  return { time:new Date(day + 86400000).toISOString(), sessionDate:new Date(day).toISOString().slice(0,10), open:'100',high:'105',low:'95',close:'101' };
}

test('missing UTC sessions expire buy and sell orders without moving execution to a later open', () => {
  const history = [90, 120, 89, 110, 124, 125].map((value, index) => {
    const n = [1, 3, 4, 5, 7, 8][index];
    return { ...cryptoBar(Date.UTC(2026, 10, n)), open: '100', close: String(value) };
  });
  const result = backtestStrategy(strategyInputs({ capital: '1000', buy: '90', sell: '110', feeBps: '100' }), history, 'utc-daily');
  assert.deepEqual(result.gaps.map(gap => gap.from), ['2026-11-02', '2026-11-06']);
  assert.deepEqual(result.skippedSignals, [
    { side: 'buy', signalDay: '2026-11-01', expectedFillDay: '2026-11-02' },
    { side: 'sell', signalDay: '2026-11-05', expectedFillDay: '2026-11-06' },
  ]);
  assert.deepEqual(result.trades.map(({ side, signalDay, fillDay }) => [side, signalDay, fillDay]), [
    ['buy', '2026-11-04', '2026-11-05'],
    ['sell', '2026-11-07', '2026-11-08'],
  ]);
  assert.equal(result.points[1].equity, '1000');
  assert.equal(result.summary.pending, null);
});

test('RSI and moving average deviation warm up again after a known input gap', () => {
  const dates = Array.from({length:44}, (_, index) => Date.UTC(2026, 9, 1 + index + (index >= 22 ? 2 : 0)));
  const history = dates.map((date, index) => ({...cryptoBar(date), close: String(100 - index)}));
  for (const [metric, buy, sell, minimum] of [['rsi', '25', '75', 15], ['maDeviation', '-2', '8', 20]] as const) {
    const input = strategyInputs({capital:'1000',buy,sell,metric,from:'2026-10-22'});
    const result = backtestStrategy(input, history, 'utc-daily');
    assert.equal(result.summary.warmupBars, 21);
    assert.equal(result.summary.unavailableBars, minimum - 1);
    assert.equal(result.points[0].factor, factorValues(history.slice(0,22))[metric]);
    assert.equal(result.points[1].factor, null);
    assert.equal(result.points[minimum].factor, factorValues(history.slice(22,22+minimum))[metric]);
    assert.equal(result.skippedSignals.length, 1);
    const afterGap = backtestStrategy({...input, from:'2026-10-25'}, history, 'utc-daily');
    assert.equal(afterGap.summary.warmupBars, 0);
    assert.equal(afterGap.gaps.length, 0);
  }
});

test('five-year mainland closures exclude scheduled weekends and holidays, without extrapolating earlier calendars', () => {
  for (const [previous, next] of [
    ['2021-09-17','2021-09-22'], ['2022-09-30','2022-10-10'], ['2023-09-28','2023-10-09'],
    ['2024-02-08','2024-02-19'], ['2025-01-27','2025-02-05'], ['2026-04-03','2026-04-07'],
  ]) assert.equal(strategyGap('mainland', previous, next), null);
  assert.deepEqual(strategyGap('mainland','2026-09-30','2026-10-09'), {
    after:'2026-09-30', before:'2026-10-09', from:'2026-10-08', to:'2026-10-08', missingDays:1,
  });
  assert.equal(strategyGap('mainland','2020-09-30','2020-10-09'), null);
  assert.equal(strategyCalendarCovers('mainland','2020-09-30','2026-10-09'), false);
  assert.equal(strategyGap('observed','2026-11-06','2026-11-10'), null);
  assert.equal(strategyRangeClipped('mainland',Date.parse('2026-04-03')+dayMs,Date.parse('2026-04-06')), false);
  assert.equal(strategyRangeClipped('utc-daily',Date.parse('2026-04-03')+dayMs,Date.parse('2026-04-06')), true);
});

test('chart hit testing snaps to the closest dated point on each side of a gap', () => {
  const dates = [0, 1, 8, 9, 10];
  assert.equal(equityIndexAt(.38, dates), 1);
  assert.equal(equityIndexAt(.45, dates), 2);
  assert.equal(equityIndexAt(.98, dates), 4);
  assert.equal(equityIndexAt(-1, dates), 0);
});

test('HTTP backtest reports a missing scheduled ETF open while treating the selected weekend boundary as closed', async () => {
  const store = new Store();
  const instrument = CATALOGUE[0];
  const token = 'strategy-fixture-secret-long-enough';
  const now = () => new Date('2026-10-10T12:00:00Z');
  store.put('instruments', instrument);
  store.put('positions', { id: 'etf', instrumentId: instrument.id });
  const days = ['2026-09-29', '2026-09-30', '2026-10-09'];
  const history = days.map((day, index) => ({
    ...cryptoBar(Date.parse(day)), time: day + 'T07:00:00Z', close: index === 1 ? '90' : '110',
  }));
  const { app } = createApplication({ store, token, now, engineOptions: { barFetcher: async () => history }, fetchImpl:async url=>{
    assert.match(String(url), /fundf10\.eastmoney\.com/);
    return new Response(null,{status:503});
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/strategy-backtests`, {
      method:'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type':'application/json' },
      body: JSON.stringify({positionId:'etf', buy:'95', sell:'115', capital:'1000', from:'2026-09-29', to:'2026-10-11'}),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.coverage.calendar, 'mainland');
    assert.equal(result.coverage.calendarChecked, true);
    assert.equal(result.coverage.endClipped, false);
    assert.equal(result.coverage.missingDays, 1);
    assert.deepEqual(result.skippedSignals, [{side:'buy',signalDay:'2026-09-30',expectedFillDay:'2026-10-08'}]);
    assert.deepEqual(result.trades, []);
    assert.deepEqual(store.list('rules'), []);
    assert.deepEqual(store.list('events'), []);
    assert.deepEqual(store.list('deliveries'), []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test('backtests request only the necessary older pages, use an exclusive cursor, and share a completed archive', async () => {
  const now = () => new Date('2026-11-10T12:00:00Z');
  const recent = Array.from({length:300},(_,index)=>cryptoBar(Date.UTC(2026,10,9+index-299)));
  const observed: number[] = [];
  const fetchImpl: typeof fetch = async target => {
    const url = new URL(String(target));
    assert.equal(url.pathname,'/api/v5/market/history-candles');
    assert.equal(url.searchParams.get('bar'),'1Dutc');
    const cursor = Number(url.searchParams.get('after'));
    observed.push(cursor);
    const reported = Array.from({length:101},(_,index)=>[String(cursor-index*86400000),'100','105','95','101','20','0','0','1']);
    return Response.json({code:'0',data:reported});
  };
  const load = createStrategyHistory(async()=>recent,{now,fetchImpl});
  const request = (from?:string,to?:string,metric='price')=>strategyInputs({buy:'20',sell:'80',capital:'1000',from,to,metric});
  assert.equal((await load(CATALOGUE[3],request('2026-10-01'),false)).bars.length,300);
  assert.equal(observed.length,0);
  const past = request('2022-02-01','2022-06-30','rsi');
  const [left,right] = await Promise.all([load(CATALOGUE[3],past,false), load(CATALOGUE[3],past,false)]);
  assert.deepEqual(left,right);
  assert.deepEqual(observed,[Date.UTC(2022,6,1),Date.UTC(2022,6,1)-100*86400000]);
  assert.deepEqual(backtestStrategy(past,left.bars).summary.start,'2022-02-01');
  assert.equal(backtestStrategy(past,left.bars).summary.end,'2022-06-30');
  assert.equal(backtestStrategy(past,left.bars).summary.unavailableBars,0);
  assert.equal(left.archiveIncomplete,false);
  await load(CATALOGUE[3],past,false);
  assert.equal(observed.length,2);
});

test('long ETF history reuses the active source, keeps the current tail, and reports failed extensions', async () => {
  const recent = [cryptoBar(Date.UTC(2026,10,5)),cryptoBar(Date.UTC(2026,10,9))];
  const now = () => new Date('2026-11-10T00:00:00Z');
  let calls = 0;
  const fetchImpl: typeof fetch = async target => {
    calls++;
    const url = new URL(String(target));
    if (url.host.startsWith('quotes.sina')) {
      assert.equal(url.searchParams.get('datalen'),'1400');
      return Response.json(['2023-08-14','2026-11-05','2026-11-06','2026-11-10'].map(day=>({day,open:'99',high:'107',low:'95',close:'105'})));
    }
    assert.equal(url.searchParams.get('range'),'5y');
    return new Response(null,{status:503});
  };
  const load = createStrategyHistory(async()=>recent,{now,fetchImpl});
  const input = strategyInputs({buy:'99',sell:'110',capital:'1000',from:'2022-01-01'});
  const cn = await load(CATALOGUE[0],input,false);
  assert.deepEqual(cn.bars.map(bar=>[bar.sessionDate,bar.open]),[
    ['2023-08-14','99'], ['2026-11-05','100'], ['2026-11-06','99'], ['2026-11-09','100'],
  ]);
  assert.equal(cn.archiveIncomplete,false);
  const us={...CATALOGUE[0],id:'us:ETF',priceId:'ETF',symbol:'NASDAQ:ETF',market:'us',currency:'USD',priceSource:'yahoo'} as const;
  assert.deepEqual(await load(us,input,true),{bars:recent,archiveIncomplete:true});
  await load(us,input,true);
  assert.equal(calls,3,'partial results are not cached as successful archives');
});
