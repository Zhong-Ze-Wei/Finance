/** Read-only acceptance check against the running application. Never sends alerts. */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { Bar, Dashboard, NewsItem } from '../shared/contracts.ts';
import { changedLiveFingerprints, liveFingerprints, sha256 } from './live-baseline.ts';
import { liveAppUrl } from './live-url.ts';

const origin = process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100';
const token = process.env.API_TOKEN;
const { values } = parseArgs({options:{'write-baseline':{type:'string'},'compare-baseline':{type:'string'},'expect-asset':{type:'string'}}});
async function read<T>(path: string): Promise<T> {
  const response = await fetch(liveAppUrl(origin, `api/v1${path}`), { headers: token ? { Authorization: `Bearer ${token}` } : {}, redirect:'error', signal: AbortSignal.timeout(60_000) });
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

const dashboard = await read<Dashboard>('/dashboard');
assert.equal(dashboard.settings.demoMode, false, 'Must use the live database');
assert.ok(dashboard.positions.length, 'The current delivery must contain the migrated watch list');
assert.equal(new Set(dashboard.board.order).size, dashboard.positions.length);
assert.deepEqual([...dashboard.board.order].sort(), dashboard.positions.map(p => p.id).sort());
assert.ok(dashboard.board.hiddenIds.every(id => dashboard.board.order.includes(id)));
const fingerprints = values['write-baseline'] || values['compare-baseline']
  ? liveFingerprints(await read<Parameters<typeof liveFingerprints>[0]>('/export'))
  : undefined;
if (values['compare-baseline'] && fingerprints) {
  const expected: unknown = JSON.parse(await readFile(values['compare-baseline'], 'utf8'));
  assert.deepEqual(changedLiveFingerprints(fingerprints, expected), [], 'Production records changed since backup');
}
const appUrl = liveAppUrl(origin);
const page = await fetch(appUrl, { redirect:'error', signal: AbortSignal.timeout(10_000) });
assert.equal(page.status, 200);
const html = await page.text();
const asset = html.match(/src="([^"]+\.js)"/);
assert.ok(asset, 'Built client must be served');
const assetUrl = new URL(asset[1], appUrl);
assert.equal(assetUrl.origin, appUrl.origin, 'Built client must use Finance origin');
if (values['expect-asset']) assert.equal(assetUrl.pathname.split('/').at(-1), values['expect-asset'], 'Unexpected deployed build');
const bundle = await fetch(assetUrl, { redirect:'error', signal: AbortSignal.timeout(10_000) });
assert.equal(bundle.status, 200);
const bundleHash = sha256(new Uint8Array(await bundle.arrayBuffer()));
let quoted = 0, historical = 0, watchOnly = 0;
const historicalFallbacks: Array<{ name: string; cachedAt?: string }> = [];
for (const position of dashboard.positions) {
  assert.notEqual(position.instrument.priceSource, 'demo');
  assert.ok(!position.id.startsWith('demo:') && !position.instrumentId.startsWith('demo:'));
  const quote = position.quote;
  assert.ok(quote, 'Each migrated item needs a verified quote or an explicit delivery limitation');
  assert.notEqual(quote.quality, 'demo');
  assert.equal(quote.currency, position.instrument.currency);
  assert.ok(Number(quote.price) > 0 && Number.isFinite(Number(quote.price)));
  assert.ok(Number.isFinite(Date.parse(quote.asOf)) && Date.parse(quote.asOf) <= Date.now() + 60_000);
  assert.ok(quote.source.trim());
  quoted++;
  if (position.holdingEnabled === false) {
    watchOnly++;
    for (const key of ['marketValue', 'costValue', 'profit', 'profitPercent'] as const) assert.equal(position[key], null, `Watch-only item must not invent ${key}`);
  }
  const { bars, refreshError, cachedAt } = await read<{ bars: Bar[]; refreshError?: string; cachedAt?: string }>(`/positions/${encodeURIComponent(position.id)}/bars`);
  if (refreshError) {
    assert.ok(cachedAt && Number.isFinite(Date.parse(cachedAt)), 'Cached history must disclose its save time');
    historicalFallbacks.push({ name: position.instrument.name, cachedAt });
  }
  assert.ok(bars.length >= 2);
  assert.ok(bars.every(bar => Date.parse(bar.time) <= Date.now() && Number(bar.close) > 0));
  assert.ok(bars.every((bar, index) => !index || Date.parse(bar.time) > Date.parse(bars[index - 1].time)));
  historical++;
  const news = await read<{items: NewsItem[]}>(`/news?instrumentId=${encodeURIComponent(position.instrumentId)}`);
  assert.ok(news.items.every(item => !item.id.startsWith('demo:') && item.instrumentIds.includes(position.instrumentId)));
}
assert.ok(!dashboard.channels.some(channel => channel.id.startsWith('demo:')));
if (values['write-baseline']) {
  const baseline = {observedAt:new Date().toISOString(), deployedMain:assetUrl.pathname, deployedMainSha256:bundleHash, fingerprints};
  await writeFile(values['write-baseline'], JSON.stringify(baseline, null, 2)+'\n', {flag:'wx',mode:0o600});
}
console.log(JSON.stringify({ live: true, positions: dashboard.positions.length, watchOnly, visible: dashboard.board.order.length - dashboard.board.hiddenIds.length, quotesVerified: quoted, historicalSeriesVerified: historical, historicalFallbacks, scopedNewsVerified: true, staticClient: true, bundle:assetUrl.pathname, bundleHash, baselineCompared:Boolean(values['compare-baseline']), sends: 0 }, null, 2));
