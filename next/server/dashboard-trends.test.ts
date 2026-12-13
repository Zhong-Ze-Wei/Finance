import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Bar } from '../shared/contracts.ts';
import { savedTrend } from './trends.ts';
import { assetCategory } from '../web/asset-categories.ts';
import { moveVisibleCard } from '../web/board.ts';
import { CATALOGUE } from './market.ts';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { createPosition } from './domain.ts';

const bar = (time: string, close = '10', sessionDate?: string): Bar => ({ time, close, sessionDate, open: close, high: close, low: close });
test('asset categories preserve gold references, ETF identity, currencies and equity futures', () => {
  const instrument = CATALOGUE[0];
  assert.equal(assetCategory({ ...instrument, type: 'index', priceId: 'hf_XAU' }), 'commodity');
  assert.equal(assetCategory({ ...instrument, type: 'index', priceId: 'SI=F' }), 'commodity');
  assert.equal(assetCategory({ ...instrument, type: 'etf', priceId: 'GLD', name: '黄金 ETF' }), 'etf');
  assert.equal(assetCategory({ ...instrument, type: 'index', priceId: 'ES=F' }), 'index');
  assert.equal(assetCategory({ ...instrument, type: 'index', priceId: 'EURUSD=X' }), 'forex');
  assert.equal(assetCategory({ ...instrument, type: 'index', priceId: 'JPY=X' }), 'forex');
  assert.equal(assetCategory({ ...instrument, type: 'crypto', market: 'crypto' }), 'crypto');
});
test('visible card reorder leaves hidden slots intact and does not mutate its input', () => {
  const order = ['btc', 'hidden-a', 'etf', 'hidden-b', 'gold'];
  assert.deepEqual(moveVisibleCard(order, ['hidden-a', 'hidden-b'], 'gold', 'btc'), ['gold', 'hidden-a', 'btc', 'hidden-b', 'etf']);
  assert.deepEqual(moveVisibleCard(order, ['hidden-a', 'hidden-b'], 'btc', 'gold'), ['etf', 'hidden-a', 'gold', 'hidden-b', 'btc']);
  for (const [source, target] of [['hidden-a', 'btc'], ['btc', 'missing'], ['btc', 'btc']]) assert.deepEqual(moveVisibleCard(order, ['hidden-a', 'hidden-b'], source, target), order);
  assert.deepEqual(order, ['btc', 'hidden-a', 'etf', 'hidden-b', 'gold']);
});
test('saved trends reject future and invalid prices, deduplicate and retain exact close and session dates', () => {
  const bars = [bar('2026-11-14', '0.00000000123456789', '2026-11-13'), bar('invalid'), bar('2026-11-16'), bar('2026-11-11', '0'), bar('2026-11-12', 'NaN'), bar('2026-11-13', '9'), bar('2026-11-13', '0.000000001')];
  assert.deepEqual(savedTrend(bars, Date.parse('2026-11-15')), { values: ['0.000000001', '0.00000000123456789'], from: '2026-11-13', to: '2026-11-13' });
  assert.equal(savedTrend([], Date.now()), undefined);
  assert.equal(savedTrend([bars[0]], Date.now()), undefined);
  const many = Array.from({ length: 45 }, (_, i) => bar(new Date(Date.UTC(2026, 0, i + 1)).toISOString(), String(i + 1)));
  assert.deepEqual(savedTrend([...many].reverse(), Date.parse('2026-11-15'))?.values, many.slice(-30).map(b => b.close));
});
test('dashboard trends only read the matching saved history and never request market or AI data', async () => {
  const store = new Store(); let upstreamCalls = 0;
  for (const instrument of CATALOGUE.slice(0, 2)) { store.put('instruments', instrument); store.put('positions', createPosition({ holdingEnabled: false }, instrument.id)); }
  store.put('bars', { id: CATALOGUE[0].id, bars: [bar('2026-11-12'), bar('2026-11-13', '11')], fetchedAt: '2026-11-14' });
  const fail = async () => { upstreamCalls++; throw new Error('Dashboard must not fetch upstream'); };
  const { app } = createApplication({ store, now: () => new Date('2026-11-15'), fetchImpl: fail as typeof fetch, engineOptions: { barFetcher: fail, quoteFetcher: fail } });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/dashboard`);
    assert.equal(response.status, 200);
    const dashboard = await response.json();
    assert.deepEqual(dashboard.trends, { [CATALOGUE[0].id]: { values: ['10', '11'], from: '2026-11-12', to: '2026-11-13' } });
    assert.equal(upstreamCalls, 0);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});
