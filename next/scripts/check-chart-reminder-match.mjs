import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Decimal } from 'decimal.js';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: { isolated: { type: 'boolean' }, screenshots: { type: 'string' } } });
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (values.isolated) assert.equal(url.hostname, '127.0.0.1', 'Rule writes require a local fixture');
if (values.screenshots) await mkdir(values.screenshots, { recursive: true });

const auth = await fetch(new URL('api/v1/auth/login', url), {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: process.env.API_TOKEN }), signal: AbortSignal.timeout(25000),
});
assert.equal(auth.status, 200);
const cookie = auth.headers.getSetCookie().find(value => value.startsWith('observer_session='));
assert.ok(cookie);
async function workspace(path, options) {
  const reply = await fetch(new URL('api/v1/' + path, url), {
    ...options, headers: { Authorization: `Bearer ${process.env.API_TOKEN}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(reply.ok, `${path} returned ${reply.status}`);
  return reply.json();
}
const { rules, positions } = await workspace('dashboard?view=workspace');
const btc = positions.find(position => position.instrument.symbol === 'BINANCE:BTCUSDT');
assert.ok(btc, 'Use a workspace with BTC and a configured price rule');
const sameCondition = original => rules.filter(rule => rule.positionId === original.positionId
  && rule.metric === 'price' && rule.operator === original.operator && new Decimal(rule.threshold).eq(original.threshold));
const base = rules.find(rule => rule.positionId === btc.id && rule.metric === 'price' && rule.operator === 'below'
  && !rules.some(candidate => candidate.positionId === btc.id && candidate.metric === 'price' && candidate.operator === 'above'
    && new Decimal(candidate.threshold).eq(rule.threshold)));
assert.ok(base, 'Use a workspace with a BTC lower threshold and no same-price upper threshold');
const seeded = values.isolated && sameCondition(base).find(rule => rule.name === '隔离暂停规则');
const existing = values.isolated ? seeded || await workspace('rules', { method: 'POST', body: JSON.stringify({
  positionId: btc.id, name: '隔离暂停规则', metric: 'price', operator: base.operator, threshold: base.threshold,
  mode: 'once', initialTrigger: true, cooldownMinutes: 0, enabled: false, channelIds: [],
}) }) : base;
const matchCount = sameCondition(base).length + Number(Boolean(values.isolated && !seeded));
const exact = new Decimal(existing.threshold).toFixed();
const withZero = exact.includes('.') ? exact + '0' : exact + '.0';

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
try {
  for (const [width, height] of [[1280,720], [390,844], [320,470]]) {
    const touch = width <= 390;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
    await context.addCookies([{
      name: 'observer_session', value: cookie.split(';')[0].slice('observer_session='.length),
      domain: url.hostname, path: new URL('api', url).pathname, secure: url.protocol === 'https:',
      httpOnly: true, sameSite: 'Strict',
    }]);
    const page = await context.newPage();
    try {
      const writes = [];
      const allowSave = values.isolated && width === 320;
      await page.route('**/api/v1/**', async route => {
        const request = route.request(), path = new URL(request.url()).pathname;
        if (request.method() === 'GET') return route.continue();
        writes.push({ method: request.method(), path });
        if (allowSave && request.method() === 'PATCH' && path.endsWith(`/rules/${existing.id}`)) return route.continue();
        await route.abort();
      });
      await page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
      const market = page.locator('#asset-detail');
      const card = page.locator('#watchlist-cards .asset-card').filter({ has: page.getByText(btc.instrument.symbol, { exact: true }) });
      if (await card.getAttribute('aria-pressed') !== 'true') await card.click();
      const plot = market.locator('.asset-workspace__chart svg.market-chart__svg');
      const readout = market.locator('.asset-workspace__chart .market-chart__values time');
      const launch = market.getByRole('button', { name: '用选中收盘价设提醒', exact: true });
      await plot.waitFor({ timeout: 20000 });
      await market.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden' });
      await plot.evaluate(node => node.focus({ preventScroll: true }));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const date = await readout.getAttribute('datetime');
      assert.ok(date);
      if (touch) {
        await page.getByRole('button', { name: '新闻与问答', exact: true }).tap();
        await page.waitForFunction(() => {
          const pane = document.querySelector('#asset-detail');
          return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) <= 0.6;
        });
      }
      const scroll = await page.evaluate(() => scrollY);
      const box = await launch.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= height);
      if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const draft = page.getByRole('dialog', { name: '设置提醒', exact: true });
      await draft.waitFor();
      const direction = draft.getByRole('group', { name: '价格触发方向' });
      const field = draft.locator('.rule-threshold');
      const short = height<=620;
      const delivery = page.getByRole('dialog',{name:'通知方式',exact:true});
      const summary = draft.getByRole('button',{name:/^通知方式，/});
      const mail = (short ? delivery : draft).getByRole('group', { name: '通知方式', exact: true }).getByRole('checkbox').first();
      if (short) {await summary.click();await delivery.waitFor();}
      if (await mail.count()) await mail.uncheck();
      if (short) {await delivery.getByRole('button',{name:'返回提醒草稿',exact:true}).click();await draft.waitFor();}
      const savedSummary = short ? await summary.textContent() : undefined;
      await field.fill(withZero);
      await direction.getByRole('button', { name: '涨至 ≥', exact: true }).click();
      assert.equal(await draft.locator('.chart-rule__matches').count(), 0);
      await direction.getByRole('button', { name: '跌至 ≤', exact: true }).click();
      if (matchCount > 1) await draft.getByText(`同条件已有 ${matchCount} 条提醒`, { exact: true }).click();
      const matching = draft.locator('.chart-rule__match');
      assert.equal(await matching.count(), matchCount);
      const edit = matching.filter({ hasText: existing.name });
      assert.equal(await edit.count(),1);
      if (values.isolated) assert.match(await edit.textContent(), /已暂停.*仅一次/);
      if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `chart-match-${width}.png`), animations: 'disabled' });

      await edit.click();
      const prior = page.getByRole('dialog', { name: '编辑提醒', exact: true });
      await prior.waitFor();
      assert.equal(await page.getByRole('dialog').count(),1);
      assert.ok(new Decimal(await prior.locator('.rule-threshold').inputValue()).eq(existing.threshold));
      if (values.isolated) assert.match(await prior.textContent(), /保存后仍为暂停状态/);
      await prior.getByRole('button', { name: '返回提醒草稿', exact: true }).click();
      await draft.waitFor();
      await page.waitForFunction(node => document.activeElement === node, await edit.elementHandle());
      assert.equal(await field.inputValue(), withZero);
      if (short) assert.equal(await summary.textContent(),savedSummary);
      else if (await mail.count()) assert.equal(await mail.isChecked(), false);
      assert.deepEqual(writes, []);
      if (allowSave) {
        const name = '隔离改名测试';
        await edit.click();
        await prior.getByText('触发与更多设置', { exact: false }).first().click();
        await prior.getByRole('textbox', { name: '规则名称（可选）' }).fill(name);
        await prior.getByRole('button', { name: '保存修改', exact: true }).click();
        await prior.waitFor({ state: 'hidden' });
        const { rules: savedRules } = await workspace('rules');
        const saved = savedRules.find(rule => rule.id === existing.id);
        assert.equal(saved.name, name);
        assert.equal(saved.version, existing.version + 1);
        assert.equal(saved.enabled, false);
        assert.equal(saved.mode, 'once');
        assert.deepEqual(saved.channelIds, []);
        assert.deepEqual(writes, [{ method: 'PATCH', path: new URL('api/v1/rules/' + existing.id, url).pathname }]);
        await plot.locator('.chart-target text').filter({ hasText: `目标 ≤ ${Number(exact).toLocaleString('en-US')}` }).waitFor();
      } else {
        await draft.getByRole('button', { name: '返回图表', exact: true }).click();
      }
      await draft.waitFor({ state: 'hidden' });
      await page.waitForFunction(node => document.activeElement === node, await launch.elementHandle());
      assert.equal(await readout.getAttribute('datetime'), date);
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - scroll) <= 1, 'The same chart viewport is restored');
      console.log(JSON.stringify({ width, height, matches: matchCount, exactThreshold: true, draftRestored: true,
        selectedDate: date, savedExisting: Boolean(allowSave), writes: writes.length }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
