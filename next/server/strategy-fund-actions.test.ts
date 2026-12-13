import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bar } from '../shared/contracts.ts';
import type { StrategyFundAction } from '../shared/strategy-data.ts';
import { CATALOGUE } from './market.ts';
import { backtestStrategy, strategyInputs } from './strategy-backtest.ts';
import { createFundActionReader, fundActionCoverage, knownFundSuspensions, parseFundActions } from './strategy-fund-actions.ts';
import { strategyRangeClipped } from '../shared/strategy-data.ts';
import { Store } from './store.ts';

const bars = (dates: string[], closes: string[], opens = closes): Bar[] => dates.map((day,i)=>({
  time:day+'T07:00:00Z',sessionDate:day,open:opens[i],close:closes[i],high:'20',low:'1',
}));
const table = (columns: string[], data: string[][]) => `<table><thead><tr>${columns.map(column=>`<th>${column}</th>`).join('')}</tr></thead><tbody>${data.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
function page(code: string, dividends: string[][], splits: string[][]) {
  return `<title>基金(${code})基金分红送配 _ 基金档案</title>` +
    table(['年份','权益登记日','除息日','每10份分红','分红发放日'],dividends) +
    table(['年份','拆分折算日','拆分类型','拆分折算比例'],splits);
}

test('mainland fund history keeps ex-date and pay-date distinct, preferring the verified issuer split date', () => {
  const listing = page('512480', [['2026年','2026-06-08','2026-06-09','每10份派现金1.2300元','2026-06-10']], [
    ['2026年','2026-07-02','份额分拆','1:2.0000'],
  ]);
  const series = bars(['2026-06-08','2026-06-09','2026-07-02','2026-07-03'],['6','6','6','3']);
  const catalog = parseFundActions(listing,'512480');
  assert.throws(()=>parseFundActions(listing,'510300'),/代码不符/);
  assert.deepEqual(catalog.dividends,[{kind:'dividend',day:'2026-06-09',cashPerUnit:'0.123',payDay:'2026-06-10'}]);
  const fund=fundActionCoverage('512480',catalog,series,'2026-07-03');
  assert.equal(fund.status,'available');
  assert.deepEqual(fund.actions.map(item=>[item.kind,item.day]),[['dividend','2026-06-09'],['split','2026-07-03']]);
  assert.equal(fundActionCoverage('512480',null,series,'2026-07-03').status,'partial');
});

test('non-issuer split dates require a corroborating opening price with adjacent exchange sessions', () => {
  const listing=page('510300',[['暂无分红信息!']],[['2026年','2026-07-02','份额分拆','1:2']]);
  const source=parseFundActions(listing,'510300');
  assert.equal(source.incomplete,false);
  const verified=fundActionCoverage('510300',source,bars(['2026-07-01','2026-07-02','2026-07-03'],['6','6','3']), '2026-07-03');
  assert.deepEqual(verified.actions,[{kind:'split',source:'ohlc',ratio:'2',day:'2026-07-03'}]);
  const missing=fundActionCoverage('510300',source,bars(['2026-07-01','2026-07-03'],['6','3']), '2026-07-03');
  assert.equal(missing.status,'partial');
  assert.deepEqual(missing.actions,[]);
  assert.equal(parseFundActions(listing.replace('暂无分红信息!','正在读取'),'510300').incomplete,true);
});

test('the mainland fund source shares a bounded request and skips crypto', async () => {
  let requests=0;
  const read=createFundActionReader({now:()=>new Date('2026-06-10T09:00:00Z'),fetchImpl:async target=>{
    assert.equal(String(target),'https://fundf10.eastmoney.com/fhsp_510300.html');
    requests++;
    return new Response(page('510300',[['暂无分红信息!']],[['暂无拆分信息!']]));
  }});
  const [left,right]=await Promise.all([read(CATALOGUE[0]),read(CATALOGUE[0])]);
  assert.deepEqual(left,right);
  assert.equal(left?.data?.incomplete,false);
  assert.equal(await read(CATALOGUE[3]),null);
  assert.equal(requests,1);
});

test('the mainland fund source retries one transient connection failure and shares the recovered result', async () => {
  let attempts=0;
  const read=createFundActionReader({now:()=>new Date('2026-06-10T09:00:00Z'),fetchImpl:async()=>{
    if (++attempts===1) throw new TypeError('socket closed');
    return new Response(page('510300',[['暂无分红信息!']],[['暂无拆分信息!']]));
  }});
  const results=await Promise.all([read(CATALOGUE[0]),read(CATALOGUE[0]),read(CATALOGUE[0])]);
  assert.ok(results.every(result=>result?.data?.incomplete===false));
  assert.equal(attempts,2);
});

test('a new fund reader reuses a stored snapshot and only falls back within its verified market day', async () => {
  const store=new Store();
  let now=new Date('2026-06-10T11:55:00Z');
  const instrument=CATALOGUE[0];
  const options={store,now:()=>now};
  try {
    const first=createFundActionReader({...options,fetchImpl:async()=>new Response(page('510300',[['暂无分红信息!']],[['暂无拆分信息!']]))});
    const saved=await first(instrument);
    assert.equal(saved?.data?.incomplete,false);
    let attempts=0;
    const restarted=createFundActionReader({...options,fetchImpl:async()=>{attempts++;throw new TypeError('socket closed');}});
    assert.deepEqual(await restarted(instrument),saved);
    assert.equal(attempts,0);
    now=new Date('2026-06-10T13:00:00Z');
    const [left,right]=await Promise.all([restarted(instrument),restarted(instrument)]);
    assert.deepEqual(left,saved);
    assert.deepEqual(right,saved);
    assert.equal(attempts,2);
    now=new Date('2026-06-10T16:01:00Z');
    assert.equal((await restarted(instrument))?.data,null);
    assert.equal(attempts,4);
  } finally { store.close(); }
});

test('split-adjusted signals use final share units and raw fills, dividends settle after sale and cannot be spent early', () => {
  const series=bars(['2026-06-01','2026-06-02','2026-06-03','2026-06-04','2026-06-05','2026-06-08','2026-06-09'],
    ['10','10','5','6','5','5','5'],['10','10','5','6','6','5','5']);
  const events:StrategyFundAction[]=[
    {kind:'split',day:'2026-06-03',ratio:'2',source:'issuer'},
    {kind:'dividend',day:'2026-06-04',payDay:'2026-06-09',cashPerUnit:'1'},
  ];
  const input=strategyInputs({capital:'1000',buy:'5.1',sell:'6'});
  const result=backtestStrategy(input,series,'mainland',events);
  assert.equal(result.points[0].factor,'5');
  assert.deepEqual(result.trades.map(({side,fillDay,price,units})=>[side,fillDay,price,units]),[
    ['buy','2026-06-02','10','100'],['sell','2026-06-05','6','200'],['buy','2026-06-08','5','240'],
  ]);
  assert.deepEqual(result.points.map(p=>p.equity),['1000','1000','1000','1400','1400','1400','1400']);
  assert.deepEqual(result.points.map(p=>p.benchmark),['1000','1000','1000','1400','1200','1200','1200']);
  const firstExDay=backtestStrategy({...input,from:'2026-06-04'},series,'mainland',events);
  assert.equal(firstExDay.points[0].benchmark,'1000');
  assert.equal(firstExDay.points.at(-1)?.benchmark,'833.3333333333333333333333333333333333335');
});

test('a simultaneous split and dividend leaves technical factors neutral across the ex-date', () => {
  const dates = Array.from({length:24},(_,i)=>new Date(Date.UTC(2026,4,1+i)).toISOString().slice(0,10));
  const ex=dates[20];
  const series=bars(dates,dates.map((_,i)=>i<20?'10':'4.5'));
  const events:StrategyFundAction[]=[
    {kind:'split',day:ex,ratio:'2',source:'issuer'},
    {kind:'dividend',day:ex,payDay:dates.at(-1)!,cashPerUnit:'1'},
  ];
  for(const [metric,buy,sell,neutral] of [['rsi','25','75','50'],['maDeviation','-5','5','0']] as const){
    const result=backtestStrategy(strategyInputs({capital:'1000',buy,sell,metric}),series,'utc-daily',events);
    assert.equal(result.points[20].factor,neutral);
    assert.equal(result.points[23].factor,neutral);
    assert.deepEqual(result.trades,[]);
  }
});

test('an ex-date open uses post-split units and a backtest ending earlier uses its original unit', () => {
  const series = bars(['2026-07-01','2026-07-02','2026-07-03','2026-07-06'], ['12','10','5','5']);
  const events: StrategyFundAction[] = [{kind:'split',day:'2026-07-03',ratio:'2',source:'issuer'}];
  const input = strategyInputs({capital:'1000',buy:'5',sell:'8'});
  const throughSplit = backtestStrategy(input, series, 'mainland', events);
  assert.equal(throughSplit.trades[0].signalDay,'2026-07-02');
  assert.equal(throughSplit.trades[0].fillDay,'2026-07-03');
  assert.equal(throughSplit.trades[0].units,'200');
  assert.equal(throughSplit.trades[0].price,'5');
  const earlier = backtestStrategy({...input,to:'2026-07-02'},series,'mainland',events);
  assert.deepEqual(earlier.points.map(point=>point.factor),['12','10']);
  assert.equal(earlier.summary.pending,null);
});

test('an issuer-confirmed suspension holds the signal for reopening, while an unexplained absence expires it', () => {
  const series = bars(['2021-03-24','2021-03-25','2021-03-29','2021-03-30'], ['2.1','1.8','0.9','0.9']);
  const events = fundActionCoverage('512480',null,series,'2021-03-30').actions;
  const input = strategyInputs({capital:'1000',buy:'0.9',sell:'1.2'});
  const suspended = backtestStrategy(input,series,'mainland',events);
  assert.equal(suspended.trades[0].signalDay,'2021-03-25');
  assert.equal(suspended.trades[0].fillDay,'2021-03-29');
  assert.equal(suspended.gaps.length,0);
  assert.equal(suspended.skippedSignals.length,0);
  const ordinary = backtestStrategy(input,series,'mainland',[{kind:'split',source:'issuer',day:'2021-03-26',ratio:'2'}]);
  assert.equal(ordinary.skippedSignals[0].expectedFillDay,'2021-03-26');
  const day = Date.parse('2021-03-26');
  assert.equal(strategyRangeClipped('mainland',day,day,knownFundSuspensions('512480')),false);
});
