import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Store } from '../server/store.ts';
import { createApplication } from '../server/app.ts';
import { createPosition, DEFAULT_SETTINGS, saveSettings, validateRule } from '../server/domain.ts';
import type { Bar, Instrument, Quote } from '../shared/contracts.ts';

const secondsIndex = process.argv.indexOf('--seconds');
const cadenceIndex = process.argv.indexOf('--cadence');
const cadenceSeconds = cadenceIndex === -1 ? 1 : Number(process.argv[cadenceIndex + 1]);
assert.ok(Number.isInteger(cadenceSeconds) && cadenceSeconds >= 1 && cadenceSeconds <= 60, '--cadence must be 1–60');
const durationSeconds = secondsIndex === -1 ? 60 : Number(process.argv[secondsIndex + 1]);
assert.ok(Number.isInteger(durationSeconds) && durationSeconds >= 10 && durationSeconds <= 86400, '--seconds must be 10–86400');
const directory = await mkdtemp(join(tmpdir(), 'observer-resource-smoke-'));
const store = new Store(join(directory, 'observer.sqlite'));
const token = randomBytes(32).toString('hex');
const settings = structuredClone(DEFAULT_SETTINGS);
settings.demoMode = true; settings.ai.enabled = false; settings.news.enabled = false; settings.reportEnabled = false;
saveSettings(store, settings);
const instruments: Instrument[] = [];
const baseTime = Date.now();
store.transaction(() => {
  store.put('channels', { id: 'fixture-email', name: '资源检查本地预览', kind: 'email', enabled: true, version: 1, config: { preview: true, from: 'fixture@localhost', to: 'preview@localhost' } });
  for (let i = 0; i < 20; i++) {
    const instrument: Instrument = { id: `fixture:${i}`, name: `合成持仓 ${i + 1}`, symbol: `DEMO:${i}`, market: i < 10 ? 'cn' : 'crypto', type: i < 10 ? 'etf' : 'crypto', currency: i < 10 ? 'CNY' : 'USDT', priceSource: 'demo', priceId: `fixture-${i}`, newsKeywords: [] };
    instruments.push(instrument); store.put('instruments', instrument);
    const position = createPosition({ quantity: '100', averageCost: '100', account: '合成负载', thesis: '只用于资源检查的固定合成持仓' }, instrument.id);
    store.put('positions', position);
    const bars: Bar[] = Array.from({ length: 300 }, (_, n) => ({ time: new Date(baseTime - (300 - n) * 86400000).toISOString(), open: '100', high: '110', low: '90', close: String(100 + Math.sin(n / 10) * 5), volume: '100000' }));
    store.put('bars', { id: instrument.id, bars, fetchedAt: new Date().toISOString() });
    const templates = [
      { metric: 'price', threshold: '102' }, { metric: 'profit', threshold: '200' },
      { metric: 'profitPercent', threshold: '2' }, { metric: 'drawdownPercent', threshold: '4' },
      { metric: 'profitDrawdownPercent', threshold: '30' },
    ];
    for (const template of templates) store.put('rules', validateRule({ ...template, positionId: position.id, name: `合成 ${template.metric}`, operator: 'above', mode: 'cross', cooldownMinutes: 1, channelIds: ['fixture-email'] }));
  }
});

let outboundRequests=0;
const services = createApplication({ store, token, serverAiKey:'', fetchImpl:(async()=>{outboundRequests++;throw new Error('Resource smoke must not call external providers');}) as typeof fetch });
const server = services.app.listen(0, '127.0.0.1');
await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
const address = server.address(); assert.ok(address && typeof address !== 'string');
const baseUrl = `http://127.0.0.1:${address.port}`;
const evaluationMs: number[] = [], httpMs: number[] = [], lagMs: number[] = [], payloadBytes: number[] = [];
let peakRss = process.memoryUsage().rss;
const monitor = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 100);
const started = performance.now();
const cadenceMs = cadenceSeconds * 1000;
let nextProgress = 60_000;
const cpuStarted = process.cpuUsage();
let ticks = 0;
let peakPending = 0;
const countRecords = store.db.prepare('SELECT count(*) AS total FROM records WHERE collection=?');
const countDeliveries = store.db.prepare(`SELECT count(*) AS total FROM records
  WHERE collection='deliveries' AND json_extract(value,'$.status')=?`);
const pendingCount = () => Number(countDeliveries.get('pending')?.total);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const percentile = (values: number[], proportion: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * proportion))] ?? 0;

try {
  while (performance.now() - started < durationSeconds * 1000) {
    lagMs.push(Math.max(0, performance.now() - started - ticks * cadenceMs));
    const at = new Date().toISOString();
    store.transaction(() => {
      for (let i = 0; i < instruments.length; i++) {
        const instrument = instruments[i];
        const quote: Quote = { instrumentId: instrument.id, price: (100 + Math.sin(ticks / 3 + i / 5) * 6).toFixed(6), currency: instrument.currency, asOf: at, receivedAt: at, quality: 'demo', source: '资源检查合成数据' };
        store.put('quotes', { ...quote, id: instrument.id });
      }
    });
    const evaluationStart = performance.now();
    services.engine.evaluateAll(); await services.deliveries.drain();
    evaluationMs.push(performance.now() - evaluationStart);
    const httpStart = performance.now();
    const response = await fetch(`${baseUrl}/api/v1/dashboard?history=ids`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    assert.ok(response.ok);
    const payload = await response.text();
    const dashboard = JSON.parse(payload) as { positions: unknown[]; rules: unknown[]; events: unknown[]; recentEventIds: string[]; deliveries: Array<{status: string}> };
    assert.equal(dashboard.events.length, 0);
    assert.ok(Array.isArray(dashboard.recentEventIds) && dashboard.recentEventIds.length <= 100);
    payloadBytes.push(Buffer.byteLength(payload));
    assert.equal(dashboard.positions.length, 20); assert.equal(dashboard.rules.length, 100);
    assert.ok(dashboard.deliveries.every(delivery => ['preview', 'pending'].includes(delivery.status)), '合成检查不得发送真实邮件或产生失败投递');
    peakPending = Math.max(peakPending, pendingCount());
    httpMs.push(performance.now() - httpStart);
    peakRss = Math.max(peakRss, process.memoryUsage().rss); ticks++;
    const elapsed = performance.now() - started;
    if (durationSeconds > 300 && elapsed >= nextProgress) {
      console.error(JSON.stringify({ kind: 'synthetic-resource-progress', elapsedSeconds: Math.floor(elapsed / 1000),
        ticks, peakRssMiB: Number((peakRss / 1024 / 1024).toFixed(2)), pending: pendingCount(), peakPending, outboundRequests }));
      nextProgress += 60_000;
    }
    const wait = Math.min(started + ticks * cadenceMs, started + durationSeconds * 1000) - performance.now();
    if (wait > 0) await pause(wait);
  }
  const elapsedMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuStarted);
  const result = {
    kind: 'synthetic-resource-check', platform: process.platform, architecture: process.arch, node: process.version,
    durationSeconds: Number((elapsedMs / 1000).toFixed(2)), positions: 20, rules: 100, barsPerInstrument: 300, ticks, cadenceSeconds,
    peakRssMiB: Number((peakRss / 1024 / 1024).toFixed(2)),
    cpuSeconds: Number(((cpu.user + cpu.system) / 1_000_000).toFixed(2)),
    evaluationP95Ms: Number(percentile(evaluationMs, 0.95).toFixed(2)),
    dashboardP95Ms: Number(percentile(httpMs, 0.95).toFixed(2)),
    dashboardP95Bytes: percentile(payloadBytes, 0.95),
    schedulerLagP95Ms: Number(percentile(lagMs, 0.95).toFixed(2)),
    events: Number(countRecords.get('events')?.total), deliveries: Number(countRecords.get('deliveries')?.total),
    peakPending, pendingAtEnd: pendingCount(),
    newsEnabled: false, externalRequests: outboundRequests, actualEmails: 0,
    limitation: 'Synthetic quotes and local preview only; measures rule evaluation, delivery queue and dashboard. Live providers and news are outside this run.',
  };
  console.log(JSON.stringify(result, null, 2));
  assert.equal(outboundRequests,0);
  assert.equal(Number(countDeliveries.get('preview')?.total) + result.pendingAtEnd, result.deliveries);
  assert.ok(result.peakRssMiB < 300, 'Core RSS exceeded the 300 MiB discussion target');
  assert.ok(result.evaluationP95Ms < 10000, 'Rule/delivery p95 exceeded 10 seconds');
} finally {
  clearInterval(monitor);
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
  await rm(directory, { recursive: true, force: true });
}
