import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { createPosition } from './domain.ts';
import { CATALOGUE, MarketError } from './market.ts';
import type { Bar } from '../shared/contracts.ts';

const bar: Bar = { time: '2026-11-13T07:00:00Z', sessionDate: '2026-11-13', open: '4', high: '4.2', low: '3.9', close: '4.1' };

test('chart API preserves timestamped real history on upstream failure and removes warning after recovery', async () => {
  const store = new Store(), instrument = CATALOGUE[0];
  const position = createPosition({ holdingEnabled: false }, instrument.id);
  store.put('instruments', instrument); store.put('positions', position);
  const saved = { id: instrument.id, bars: Array.from({length:180},(_,i)=>({...bar,time:new Date(Date.parse(bar.time)-(179-i)*86400000).toISOString()})), fetchedAt: '2026-11-15T01:00:00Z' };
  store.put('bars', saved);
  let failed = true, aiCalls = 0;
  const nextBars = [{ ...bar, close: '4.2' }];
  const { app } = createApplication({ store, now: () => new Date('2026-11-16T04:00:00Z'), engineOptions: { barFetcher: async () => {
    if (failed) throw new MarketError('MARKET_HTTP', '行情源返回 HTTP 503');
    return nextBars;
  } }, fetchImpl: (async () => { aiCalls++; throw new Error('AI must not be called after history refresh failure'); }) as typeof fetch });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/positions/${position.id}`;
  try {
    const response = await fetch(`${url}/bars`), body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.bars, saved.bars); assert.equal(body.cachedAt, saved.fetchedAt);
    assert.match(body.refreshError, /更新失败/);
    assert.equal(body.technical.ema144,'4.1');assert.equal(body.technical.version,'closed-technical-v1');assert.equal(body.technical.asOf,saved.bars.at(-1)!.time);
    assert.deepEqual(store.get('bars', instrument.id), saved, 'fallback must not make old history appear freshly fetched');
    const analysis = await fetch(`${url}/analyze`, { method: 'POST' });
    assert.equal(analysis.status, 502); await analysis.body?.cancel(); assert.equal(aiCalls, 0);
    failed = false;
    const recovered = await (await fetch(`${url}/bars`)).json();
    assert.equal(recovered.technical.ema144,null,'new insufficient history must not retain prior indicators');
    assert.deepEqual(recovered.bars, nextBars); assert.equal(recovered.refreshError, undefined); assert.equal(recovered.cachedAt, undefined);
    assert.equal(store.get<{ fetchedAt: string }>('bars', instrument.id)?.fetchedAt, '2026-11-16T04:00:00.000Z');
    assert.equal(store.list('events').length, 0); assert.equal(store.list('deliveries').length, 0);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});

test('chart API never invents an empty success or borrows another asset history when no cache exists', async () => {
  const store = new Store(), instrument = CATALOGUE[0];
  const position = createPosition({ holdingEnabled: false }, instrument.id);
  store.put('instruments', instrument); store.put('positions', position);
  store.put('bars', { id: CATALOGUE[3].id, bars: [bar], fetchedAt: '2026-11-15T01:00:00Z' });
  const { app } = createApplication({ store, engineOptions: { barFetcher: async () => { throw new MarketError('MARKET_HTTP', '行情源返回 HTTP 503'); } } });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/positions/${position.id}/bars`);
    assert.equal(response.status, 502); assert.equal((await response.json()).bars, undefined);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});
