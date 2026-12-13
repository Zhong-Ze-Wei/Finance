import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bar, PositionView } from '../shared/contracts.ts';
import { boardCardLists, mergeBoardDraft, nearbyVisibleId, orderedIds, selectedVisibleId, visibleIds, moveCard, moveVisibleCard, toggleCard } from '../web/board.ts';
import { barDate, chartBars, chartCloseChange, chartCoverageNote, chartRangeWindow, limitChartBars, pannedChartBars, selectedBarIndex, stepChartSelection } from '../web/chart-data.ts';
import { formatPrice } from '../web/api.ts';
import { LatestRequest } from '../web/request-state.ts';

test('board client: restored order survives new and removed assets without duplicates', () => {
  assert.deepEqual(orderedIds(['btc', 'gold', 'etf', 'new'], ['etf', 'removed', 'btc', 'etf', 'gold']), ['etf', 'btc', 'gold', 'new']);
});

test('board merge preserves separate changes, additions and deletions while using the newest version', () => {
  const base = {version:1,order:['a','b','c','d','deleted'],hiddenIds:['b','deleted']};
  const draft = {...base,order:['b','a','c','d','deleted'],hiddenIds:['a','deleted']};
  const latest = {version:2,order:['a','b','d','c','new'],hiddenIds:['b','c','new']};
  assert.deepEqual(mergeBoardDraft(base,draft,latest),
    {version:2,order:['b','a','d','c','new'],hiddenIds:['a','c','new']});
  assert.deepEqual(latest.hiddenIds,['b','c','new']);
});

test('contradictory reorder keeps the draft instead of quietly overwriting either board', () => {
  const base = {version:1,order:['a','b','c'],hiddenIds:[]};
  const latest = {version:2,order:['a','c','b'],hiddenIds:[]};
  const draft = {...base,order:['b','a','c']};
  assert.equal(mergeBoardDraft(base,draft,latest),null);
  assert.deepEqual(mergeBoardDraft(base,base,latest),latest);
});

test('board client: hiding an asset only affects visibility and selection falls back in saved order', () => {
  const order = ['etf', 'btc', 'gold'];
  const hidden = toggleCard(order, [], 'etf');
  assert.deepEqual(order, ['etf', 'btc', 'gold']);
  const visible = visibleIds(order, { order, hiddenIds: hidden });
  assert.deepEqual(visible, ['btc', 'gold']);
  assert.equal(selectedVisibleId('etf', visible), 'btc');
  assert.equal(selectedVisibleId('gold', visible), 'gold');
  assert.deepEqual(toggleCard(order, hidden, 'etf'), []);
});

test('board client: all hidden and deleted selected asset never leave stale detail selected', () => {
  assert.equal(selectedVisibleId('deleted', ['btc']), 'btc');
  assert.equal(selectedVisibleId('btc', visibleIds(['btc'], { order: ['btc'], hiddenIds: ['btc'] })), null);
  assert.equal(selectedVisibleId(null, []), null);
});

test('board client: keyboard or drag reorder preserves hidden assets and does not mutate the original draft', () => {
  const order = ['etf', 'hidden', 'btc'];
  assert.deepEqual(moveCard(order, 'btc', 'etf'), ['btc', 'etf', 'hidden']);
  assert.deepEqual(moveCard(order, 'etf', 'btc'), ['hidden', 'btc', 'etf']);
  assert.deepEqual(moveCard(order, 'unknown', 'btc'), order);
  assert.deepEqual(toggleCard(order, ['hidden'], 'unknown'), ['hidden']);
  assert.deepEqual(order, ['etf', 'hidden', 'btc']);
});

test('shared board category filters both lists while keeping separate ranks and sort slots', () => {
  const positions = [
    {id:'btc', instrument:{name:'BTC', symbol:'OKX:BTCUSDT', priceId:'BTC-USDT', type:'crypto', market:'crypto'}},
    {id:'etf', instrument:{name:'半导体ETF', symbol:'SSE:512480', priceId:'sh512480', type:'etf', market:'cn'}},
    {id:'eth', instrument:{name:'ETH', symbol:'OKX:ETHUSDT', priceId:'ETH-USDT', type:'crypto', market:'crypto'}},
    {id:'gold', instrument:{name:'黄金', symbol:'OANDA:XAUUSD', priceId:'GC=F', type:'index', market:'us'}},
    {id:'hidden-stock', instrument:{name:'英伟达', symbol:'NASDAQ:NVDA', priceId:'NVDA', type:'stock', market:'us'}},
  ] as PositionView[];
  const order = ['btc', 'gold', 'etf', 'hidden-stock', 'eth'];
  const hidden = ['gold', 'hidden-stock'];
  const library = boardCardLists(positions, order, hidden, 'commodity', '');
  assert.deepEqual(library.shown, []);
  assert.deepEqual(library.library.map(position=>position.id), ['gold']);
  const search = boardCardLists(positions, order, hidden, 'etf', '５１２４８０');
  assert.deepEqual(search.shown, ['etf']);
  assert.deepEqual(search.visible, ['btc','etf','eth']);
  assert.deepEqual(library.visible, search.visible);
  const crypto = boardCardLists(positions, order, hidden, 'crypto', 'eth-usdt');
  assert.deepEqual(crypto.shown, ['eth']);
  assert.deepEqual(crypto.sortable, ['btc','eth']);
  assert.deepEqual(moveVisibleCard(order,hidden,'eth','btc',crypto.sortable), ['eth','gold','etf','hidden-stock','btc']);
  assert.deepEqual(moveVisibleCard(order,hidden,'etf','btc',crypto.sortable), order);
  assert.deepEqual(moveVisibleCard(order,hidden,'etf',search.visible[0]), ['etf','gold','btc','hidden-stock','eth']);
  assert.deepEqual(boardCardLists(positions,order,hidden,'all','eth-usdt').shown,['eth']);
});

test('board save retains the selected card or reveals the nearest available neighbor', () => {
  const before = ['btc','eth','etf','index'];
  assert.equal(nearbyVisibleId('etf',before,['index','etf','btc']), 'etf');
  assert.equal(nearbyVisibleId('etf',before,['btc','index','eth']), 'index');
  assert.equal(nearbyVisibleId('eth',before,['index','btc']), 'btc');
  assert.equal(nearbyVisibleId('removed',before,['index','eth']), 'index');
  assert.equal(nearbyVisibleId('etf',before,[]), null);
});

function bar(date: string, change: Partial<Bar> = {}): Bar {
  return { time: `${date}T16:00:00Z`, open: '10', high: '12', low: '9', close: '11', ...change };
}
test('chart: unavailable or invalid prices do not become zero candles', () => {
  const source = [bar('2026-11-10'), bar('2026-11-11', { high: '8' }), bar('2026-11-12', { close: 'NaN' }), bar('2026-11-13', { open: '' }), bar('2026-11-14', { time: 'invalid' }), bar('2026-11-15', { low: '0' })];
  assert.deepEqual(chartBars(source, null), [source[0]]);
});
test('chart: interval uses market dates relative to newest available bar, not local wall clock', () => {
  const source = [bar('2026-11-14'), bar('2026-09-01'), bar('2026-10-14'), bar('2026-11-01')];
  assert.deepEqual(chartBars(source, 30).map(value => value.time), [source[3].time, source[0].time]);
  assert.equal(source[0].time, '2026-11-14T16:00:00Z');
});

test('chart: panned window remains anchored after earlier sessions are prepended', () => {
  const series = [bar('2026-02-01'), bar('2026-03-03'), bar('2026-04-01'), bar('2026-08-01')];
  const newer = series.slice(1);
  const anchor = series[2].time;
  assert.deepEqual(limitChartBars(newer,45,anchor),series.slice(1,3));
  assert.deepEqual(limitChartBars(series,45,anchor),series.slice(1,3));
  assert.deepEqual(limitChartBars(series,45),series.slice(3));
});
test('chart: pan holds candle count across closures and after an older page arrives', () => {
  const series = ['2026-02-11','2026-02-12','2026-02-13','2026-02-24','2026-02-25','2026-02-26','2026-02-27'].map(date => bar(date));
  const expected = series.slice(2, 5);
  assert.deepEqual(pannedChartBars(series.slice(2), series[4].time, 3), expected);
  assert.deepEqual(pannedChartBars(series, series[4].time, 3), expected);
  assert.deepEqual(pannedChartBars(series.slice(3), series[1].time, 3), series.slice(3, 6));
  assert.deepEqual(pannedChartBars([], series[4].time, 3), []);
});
test('chart: changing to a shorter range centers an older selected candle across market closures', () => {
  const series = ['2026-03-10','2026-04-01','2026-04-10','2026-04-23','2026-04-27','2026-05-29'].map(date => bar(date));
  const pin = series[2].time;
  const zoom = chartRangeWindow(series, 30, series[4].time, pin);
  assert.deepEqual(zoom,{endTime:series[3].time,days:30});
  assert.ok(limitChartBars(series, zoom!.days, zoom!.endTime).some(value=>value.time===pin));
  assert.equal(chartRangeWindow(series, 30, null, series[5].time),null);
});
test('chart: changing an unpinned range keeps the right edge and clamps to available history', () => {
  const series = ['2026-02-01','2026-03-01','2026-03-10','2026-04-02'].map(date=>bar(date));
  assert.deepEqual(chartRangeWindow(series,30,series[2].time,null),{endTime:series[2].time,days:30});
  assert.deepEqual(chartRangeWindow(series,180,'2026-01-01T00:00:00Z',null),{endTime:series[0].time,days:180});
  assert.equal(chartRangeWindow(series,30,null,null),null);
  assert.equal(chartRangeWindow(series,0,series[2].time,series[1].time),null);
  assert.equal(chartRangeWindow([],30,null,null),null);
});
test('chart: cursor steps across viewport edges by trading session and stops at loaded boundaries', () => {
  const series = ['2026-02-13','2026-02-24','2026-02-25','2026-02-26','2026-02-27'].map(date => bar(date));
  const newest = series.slice(2);
  assert.deepEqual(stepChartSelection(series, newest, series[4].time, -1), {bar:series[3]});
  assert.deepEqual(stepChartSelection(series, newest, series[2].time, -1), {bar:series[1],viewport:{endTime:series[3].time,count:3}});
  assert.deepEqual(stepChartSelection(series, series.slice(0,3), series[2].time, 1), {bar:series[3],viewport:{endTime:series[3].time,count:3}});
  assert.deepEqual(stepChartSelection(series, series.slice(1,4), series[3].time, 1), {bar:series[4],viewport:null});
  assert.equal(stepChartSelection(series, newest, series[4].time, 1), undefined);
  assert.equal(stepChartSelection(series, series.slice(0,3), series[0].time, -1), undefined);
  assert.equal(stepChartSelection([], [], series[0].time, -1), undefined);
});
test('chart: duplicate timestamps prefer the latest valid update without duplicate SVG keys', () => {
  const source = [bar('2026-11-10'), bar('2026-11-10', { close: '12' }), bar('2026-11-11')];
  assert.equal(chartBars(source, null).length, 2);
  assert.equal(chartBars(source, null)[0].close, '12');
});
test('chart: labels show trading session instead of the following-day availability timestamp', () => {
  const crypto = bar('2026-11-15', { sessionDate: '2026-11-14' });
  assert.equal(barDate(crypto), '2026-11-14');
  assert.equal(crypto.time, '2026-11-15T16:00:00Z');
  assert.equal(barDate(bar('2026-11-14')), '2026-11-14');
});
test('chart: removed focused candle defaults to newest available price after range or data changes', () => {
  const source = [bar('2026-11-10'), bar('2026-11-11')];
  assert.equal(selectedBarIndex(source, null), 1);
  assert.equal(selectedBarIndex(source, 'old-period'), 1);
  assert.equal(selectedBarIndex(source, source[0].time), 0);
  assert.equal(selectedBarIndex([], null), -1);
});
test('price: small real crypto prices never round to zero and unknown remains unknown', () => {
  for (const value of ['0.00001234', '0.00000001234', '0.0000000000001']) {
    const displayed = formatPrice(value);
    assert.notEqual(Number(displayed.replaceAll(',', '')), 0);
    assert.ok(Number.isFinite(Number(displayed.replaceAll(',', ''))));
  }
  assert.equal(formatPrice(null), '—');
  assert.equal(formatPrice('invalid'), '—');
  assert.equal(formatPrice('0'), '0.000');
});
test('request generation: old slow result cannot overwrite a newer completed response', async () => {
  const requests = new LatestRequest();
  let resolveOld!: (value: string) => void;
  const old = new Promise<string>(resolve => { resolveOld = resolve; });
  let displayed = 'previous snapshot';
  const oldTicket = requests.begin();
  const oldUpdate = old.then(value => { if (requests.isCurrent(oldTicket)) displayed = value; });
  const newTicket = requests.begin();
  if (requests.isCurrent(newTicket)) displayed = 'saved revision';
  resolveOld('stale revision'); await oldUpdate;
  assert.equal(displayed, 'saved revision');
});
test('request generation: logout invalidates already authorized in-flight requests', () => {
  const requests = new LatestRequest();
  const beforeLogout = requests.begin();
  requests.invalidate();
  assert.equal(requests.isCurrent(beforeLogout), false);
  const afterLogin = requests.begin();
  assert.equal(requests.isCurrent(afterLogin), true);
  assert.equal(requests.isCurrent(beforeLogout), false);
});


test('request generation: board save invalidates a pending dashboard poll before refreshing', async () => {
  const requests = new LatestRequest();
  let finishPoll!: () => void;
  const pending = new Promise<void>(resolve => { finishPoll = resolve; });
  const poll = requests.begin();
  let version = 1;
  const outdated = pending.then(() => { if (requests.isCurrent(poll)) version = 1; });
  requests.invalidate();
  version = 2;
  finishPoll();
  await outdated;
  assert.equal(version, 2);
  assert.equal(requests.isCurrent(requests.begin()), true);
});


test('chart coverage discloses short history without flagging a normal weekend gap', () => {
  const short = [bar('2026-11-01'), bar('2026-11-15')];
  assert.equal(chartCoverageNote(short, 180), '现有历史较短 · 2026-11-01 至 2026-11-15');
  assert.equal(chartCoverageNote(short, 0), null);
  assert.equal(chartCoverageNote([], 180), null);
  assert.match(chartCoverageNote(short.slice(0, 1), 1, true) ?? '', /仅有一根.*UTC/);
  assert.equal(chartCoverageNote([bar('2026-10-18'), short[1]], 30), null);
});


test('chart price change uses the displayed closes and requires at least two bars', () => {
  const series = [bar('2026-09-10', { close: '9' }), bar('2026-11-01', { close: '10' }), bar('2026-11-15', { close: '11' })];
  assert.equal(chartCloseChange(chartBars(series, 30)), '10');
  assert.equal(chartCloseChange(chartBars(series, 7)), null);
  assert.equal(chartCloseChange([series[2], series[1]]), '-9.09090909091');
});
