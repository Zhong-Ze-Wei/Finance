import assert from 'node:assert/strict';
import { liveAppUrl } from './live-url.ts';

const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
const auth = await fetch(new URL('api/v1/auth/login', url), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: process.env.API_TOKEN }),
  signal: AbortSignal.timeout(25000),
});
assert.equal(auth.status, 200);
const session = auth.headers.getSetCookie().find(value => value.startsWith('observer_session='));
assert.ok(session, 'Login must issue a session');

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
const briefPath = /\/api\/v1\/news\/brief\?/;
const dashboardPath = /\/api\/v1\/dashboard\?/;
const instrument = address => new URL(address).searchParams.get('instrumentId');

async function openPage(width) {
  const mobile = width === 390;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 900 }, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block',
  });
  await context.addCookies([{
    name: 'observer_session',
    value: session.split(';')[0].slice('observer_session='.length),
    domain: url.hostname,
    path: new URL('api', url).pathname,
    secure: url.protocol === 'https:',
    httpOnly: true,
    sameSite: 'Strict',
  }]);
  const page = await context.newPage();
  const deferred = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/\/news\/(items|archive)|\/research\/ask|\/react-markdown-/.test(path)) deferred.push(path);
  });
  const chart = page.locator('#asset-detail .asset-workspace__chart .market-chart__svg');
  const entry = page.getByRole('button', { name: '新闻与问答', exact: true });
  return { context, page, chart, entry, deferred };
}

try {
  const desktop = await openPage(1440);
  const failFirst = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const briefs = [];
  await desktop.page.route(briefPath, async route => {
    briefs.push(instrument(route.request().url()));
    if (briefs.length === 1) {
      gate.resolve();
      await failFirst.promise;
      await route.fulfill({ status: 503, json: { message: 'Controlled brief failure' } });
      return;
    }
    await route.continue();
  });
  const firstBrief = desktop.page.waitForRequest(request => briefPath.test(request.url()), { timeout: 25000 });
  await desktop.page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
  await desktop.chart.waitFor({ timeout: 20000 });
  await firstBrief;
  await gate.promise;
  assert.equal(await desktop.page.evaluate(() => scrollY), 0, 'The brief starts before turning the page');
  assert.equal(briefs.length, 1);
  await desktop.entry.click();
  await desktop.page.getByText('正在读取近期报道…', { exact: true }).waitFor();
  assert.equal(briefs.length, 1, 'Opening the research page reuses the in-flight request');
  failFirst.resolve();
  const retry = desktop.page.getByRole('button', { name: '重试读取新闻', exact: true });
  await retry.waitFor();
  const loaded = desktop.page.waitForResponse(response => briefPath.test(response.url()) && response.ok());
  await retry.click();
  const { items } = await (await loaded).json();
  assert.ok(items.length > 0, 'Use an account or fixture with recent news for the default card');
  const heading = desktop.page.locator('.research-news-item strong').first();
  await heading.waitFor();
  assert.equal(await heading.textContent(), items[0].title);
  assert.deepEqual(briefs, [briefs[0], briefs[0]]);
  assert.deepEqual(desktop.deferred, []);
  console.log(JSON.stringify({ width: 1440, briefStartedOnChartPage: true, inFlightRequestReused: true, retryWorked: true }));
  await desktop.context.close();

  const mobile = await openPage(390);
  const pending = Promise.withResolvers();
  const releaseOld = Promise.withResolvers();
  const mobileBriefs = [];
  await mobile.page.route(briefPath, async route => {
    const id = instrument(route.request().url());
    mobileBriefs.push(id);
    if (mobileBriefs.length !== 1) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    pending.resolve();
    await releaseOld.promise;
    await route.fulfill({ response }).catch(() => {});
  });
  await mobile.page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
  await mobile.chart.waitFor({ timeout: 20000 });
  await mobile.page.waitForFunction(() => document.querySelector('.asset-card[aria-pressed="true"]'));
  const firstCard = await mobile.page.locator('.asset-card[aria-pressed="true"] .asset-card__symbol').textContent();
  const target = firstCard === 'SSE:512480' ? 'BINANCE:BTCUSDT' : 'SSE:512480';
  const nextCard = mobile.page.locator('.asset-card').filter({
    has: mobile.page.getByText(target, { exact: true }),
  });
  await Promise.race([pending.promise, mobile.page.waitForTimeout(20000).then(() => { throw new Error('No initial brief'); })]);
  const selectedBrief = mobile.page.waitForResponse(response => briefPath.test(response.url()) &&
    instrument(response.url()) !== mobileBriefs[0] && response.ok());
  await nextCard.tap();
  await mobile.entry.tap();
  const newFeed = await (await selectedBrief).json();
  assert.notEqual(mobileBriefs[0], mobileBriefs[1]);
  releaseOld.resolve();
  await mobile.page.getByText('正在读取近期报道…', { exact: true }).waitFor({ state: 'hidden' });
  if (newFeed.items.length) {
    const first = mobile.page.locator('.research-news-item strong').first();
    await first.waitFor();
    assert.equal(await first.textContent(), newFeed.items[0].title);
    assert.equal(await first.evaluate(node => getComputedStyle(node).webkitLineClamp), '2');
    assert.equal(await mobile.page.locator('.research-news-item:visible').count(), Math.min(2, newFeed.items.length));
  } else {
    await mobile.page.getByText('近期暂无符合条件的报道。', { exact: true }).waitFor();
  }
  assert.deepEqual(mobile.deferred, []);
  console.log(JSON.stringify({ width: 390, switchedDuringRequest: true, correctFeed: true, articles: newFeed.items.length }));
  await mobile.context.close();

  const disabled = await openPage(1440);
  const disabledRequests = [];
  disabled.page.on('request', request => {
    if (briefPath.test(request.url())) disabledRequests.push(request.url());
  });
  await disabled.page.route(dashboardPath, async route => {
    const response = await route.fetch();
    const dashboard = await response.json();
    dashboard.settings.news.enabled = false;
    await route.fulfill({ response, json: dashboard });
  });
  await disabled.page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
  await disabled.chart.waitFor({ timeout: 20000 });
  await disabled.entry.click();
  await disabled.page.getByText('新闻模块已关闭。', { exact: true }).waitFor();
  assert.deepEqual(disabledRequests, []);
  assert.deepEqual(disabled.deferred, []);
  console.log(JSON.stringify({ width: 1440, newsDisabled: true, briefRequests: disabledRequests.length }));
  await disabled.context.close();
} finally {
  await browser.close();
}
