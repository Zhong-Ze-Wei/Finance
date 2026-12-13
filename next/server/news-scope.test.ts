import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { createNewsService } from './news.ts';
import type { Instrument, NewsSettings } from '../shared/contracts.ts';

const assets: Instrument[] = Array.from({ length: 14 }, (_, i) => ({
  id: `asset-${i}`, name: `标的名称${String(i).padStart(2, '0')}`, symbol: `SSE:${510000 + i}`,
  market: 'cn', type: 'etf', currency: 'CNY', priceSource: 'sina', priceId: `sh${510000 + i}`, newsKeywords: [],
}));
const initial: NewsSettings = { enabled: true, autoAnalyze: false, intervalMinutes: 60, maxItems: 20, doubleScore: false, feeds: [] };
const emptyRss = '<rss version="2.0"><channel><title>News</title><link>https://example.com</link><description>News</description></channel></rss>';
function create(store: Store, urls: string[], settings = structuredClone(initial)) {
  return createNewsService({ store, getSettings: () => settings, getInstruments: () => assets, ai: { complete: async () => { throw new Error('No AI permitted in collection test'); } }, tavilyApiKey: null, fetchImpl: (async url => { urls.push(String(url)); return new Response(emptyRss); }) as typeof fetch });
}

test('超过8个关注标的仍被采集，每轮有界并跨服务实例接续轮转', async () => {
  const store = new Store(); const urls: string[] = [];
  try {
    await create(store, urls).refresh();
    assert.equal(urls.length, 12);
    const seenFirst = urls.map(url => new URL(url).searchParams.get('q'));
    assert.ok(seenFirst.some(q => q?.includes(assets[10].name)));
    urls.length = 0;
    await create(store, urls).refresh();
    assert.equal(urls.length, 12);
    const seenSecond = urls.map(url => new URL(url).searchParams.get('q'));
    assert.ok(seenSecond[0]?.includes(assets[12].name));
    assert.ok(seenSecond[1]?.includes(assets[13].name));
    for (const asset of assets) assert.ok([...seenFirst, ...seenSecond].some(q => q?.includes(asset.name)));
  } finally { store.close(); }
});

test('当前标的更新只读取对应默认信源，不与其他标的请求错误合并', async () => {
  const store = new Store(); const urls: string[] = [];
  try {
    const service = create(store, urls);
    await Promise.all([service.refresh(assets[12].id), service.refresh(assets[13].id), service.refresh(assets[12].id)]);
    assert.equal(urls.length, 2);
    assert.ok(new URL(urls[0]).searchParams.get('q')?.includes(assets[12].name));
    assert.ok(new URL(urls[1]).searchParams.get('q')?.includes(assets[13].name));
    await assert.rejects(service.refresh('unknown'), { status: 404 });
    assert.equal(urls.length, 2);
  } finally { store.close(); }
});

test('按标的历史读取在SQLite分页前过滤，不被其他标的200篇新报道挤掉', () => {
  const store = new Store();
  try {
    store.put('newsItems', { id: 'old-related', title: '旧报道', instrumentIds: [assets[13].id], receivedAt: '2026-10-01T00:00:00Z', publishedAt: null });
    store.put('newsEvents', { id: 'old-event', instrumentIds: [assets[13].id], updatedAt: '2026-10-01T00:00:00Z' });
    for (let i = 0; i < 220; i++) {
      store.put('newsItems', { id: `other-${i}`, title: '其他报道', instrumentIds: [assets[0].id], receivedAt: '2026-11-15T00:00:00Z', publishedAt: null });
      store.put('newsEvents', { id: `other-event-${i}`, instrumentIds: [assets[0].id], updatedAt: '2026-11-15T00:00:00Z' });
    }
    const service = create(store, []);
    assert.equal(service.list().items.length, 200);
    assert.deepEqual(service.list(assets[13].id).items.map(item => item.id), ['old-related']);
    assert.deepEqual(service.list(assets[13].id).events.map(event => event.id), ['old-event']);
    assert.deepEqual(service.list("' OR 1=1 --").items, []);
  } finally { store.close(); }
});

test('关闭新闻后按标的更新也零网络调用，已有对应历史仍可读取', () => {
  const store = new Store(); const urls: string[] = [];
  try {
    const service = create(store, urls, { ...initial, enabled: false });
    assert.throws(() => service.refresh(assets[0].id), /关闭/);
    assert.deepEqual(urls, []);
    assert.deepEqual(service.list(assets[0].id).items, []);
  } finally { store.close(); }
});

test('首页读取新闻运行状态不会反复加载历史文章正文', () => {
  const store = new Store();
  try {
    const service = create(store, []);
    store.list = () => { throw new Error('Status must not scan articles or events'); };
    assert.equal(service.status().enabled, true);
    assert.equal(service.status().running, false);
  } finally { store.close(); }
});
