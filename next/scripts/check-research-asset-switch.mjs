import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: { screenshots: { type: 'string' } } });
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (values.screenshots) await mkdir(values.screenshots, { recursive: true });

const auth = await fetch(new URL('api/v1/auth/login', url), {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: process.env.API_TOKEN }), signal: AbortSignal.timeout(25000),
});
assert.equal(auth.status, 200);
const cookie = auth.headers.getSetCookie().find(value => value.startsWith('observer_session='));
assert.ok(cookie);

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
try {
  for (const [width, height] of [[1440,900], [390,844], [320,470]]) {
    const touch = width <= 390;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
    await context.addCookies([{
      name: 'observer_session', value: cookie.split(';')[0].slice('observer_session='.length),
      domain: url.hostname, path: new URL('api', url).pathname, secure: url.protocol === 'https:',
      httpOnly: true, sameSite: 'Strict',
    }]);
    const page = await context.newPage();
    try {
      const requests = [];
      const errors = [];
      page.on('request', request => requests.push(new URL(request.url()).pathname));
      page.on('pageerror', error => errors.push(error.message));
      const dashboard = page.waitForResponse(response => response.url().includes('/dashboard?view=workspace&initialChart=') && response.ok());
      await page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
      const { positions, board } = await (await dashboard).json();
      const visible = positions.filter(position => !board.hiddenIds.includes(position.id));
      const btc = visible.find(position => position.instrument.symbol === 'BINANCE:BTCUSDT');
      const etf = visible.find(position => position.instrument.symbol === 'SSE:512480');
      assert.ok(btc && etf, 'Use a workspace with the BTC and semiconductor ETF cards visible');
      const filters = page.getByRole('group', { name: '主页资产分类' });
      const compactFilter = page.getByRole('button', { name: /^筛选关注，当前/ });
      const card = position => page.locator('#watchlist-cards .asset-card').filter({ has: page.getByText(position.instrument.symbol, { exact: true }) });
      const market = page.locator('#asset-detail');
      const plot = market.locator('.asset-workspace__chart svg.market-chart__svg');
      const readout = market.locator('.asset-workspace__chart .market-chart__values time');
      const switcher = position => market.getByRole('button', { name: `切换关注标的，当前 ${position.instrument.name}`, exact: true });
      const dialog = page.getByRole('dialog', { name: '切换关注标的', exact: true });
      const row = (picker, position) => picker.locator('.asset-picker__item').filter({ has: page.getByText(position.instrument.symbol, { exact: true }) });
      const finder = position => market.getByRole('region', { name: `${position.instrument.name}相关新闻`, exact: true });
      const input = market.getByRole('textbox', { name: '关于当前标的的问题', exact: true });
      const attachments = market.locator('.research-attachment');
      const waitForResearch = () => page.waitForFunction(() => {
        const pane = document.querySelector('#asset-detail');
        return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) <= 2;
      });
      const waitForFocus = async locator => {
        const handle = await locator.elementHandle();
        assert.ok(handle);
        await page.waitForFunction(node => node === document.activeElement, handle);
      };
      const capture = name => values.screenshots && page.screenshot({
        path: join(values.screenshots, `asset-switch-${width}-${name}.png`), animations: 'disabled',
      });

      assert.equal(await switcher(btc).count(), 0, 'The first page uses its watchlist');
      if (await compactFilter.isVisible()) await compactFilter.tap();
      await filters.getByRole('button', { name: /^加密货币/ }).click();
      if (await card(btc).getAttribute('aria-pressed') !== 'true') await card(btc).click();
      await plot.waitFor({ timeout: 20000 });
      await market.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden' });
      await plot.evaluate(node => node.focus({ preventScroll: true }));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const pinnedDate = await readout.getAttribute('datetime');
      assert.ok(pinnedDate);
      await page.getByRole('button', { name: '新闻与问答', exact: true }).click();
      await waitForResearch();
      await finder(btc).waitFor();
      await finder(btc).getByRole('button', { name: /^加入问答 / }).first().click();
      const draft = '保存这项 BTC 研究草稿';
      await input.fill(draft);
      assert.equal(await market.locator('.research-question__anchor time').getAttribute('datetime'), pinnedDate);

      await switcher(btc).click();
      await dialog.waitFor();
      assert.equal(await row(dialog, btc).getAttribute('aria-pressed'), 'true');
      const search = dialog.getByRole('searchbox', { name: '按名称或代码查找关注' });
      if (!touch) await waitForFocus(search);
      else assert.ok(await search.evaluate(node => node !== document.activeElement), 'Touch opens the list without focusing the keyboard');
      await capture('picker');
      const scrollBefore = await page.evaluate(() => scrollY);
      if (touch) await dialog.getByRole('button', { name: '关闭对话框', exact: true }).tap();
      else await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await waitForFocus(switcher(btc));
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - scrollBefore) <= 1);
      const barsBefore = requests.filter(path => path.endsWith('/bars')).length;
      await switcher(btc).click();
      await row(dialog, btc).click();
      await waitForFocus(switcher(btc));
      assert.equal(requests.filter(path => path.endsWith('/bars')).length, barsBefore, 'Selecting the active asset reuses its current chart');
      assert.equal(await input.inputValue(), draft);

      const waiting = Promise.withResolvers();
      const release = Promise.withResolvers();
      await page.route(requestUrl => requestUrl.pathname.endsWith(`/positions/${encodeURIComponent(etf.id)}/bars`), async route => {
        waiting.resolve();
        await release.promise;
        await route.continue();
      });
      await switcher(btc).click();
      await search.fill(etf.instrument.symbol.split(':').at(-1));
      if (touch) await row(dialog, etf).tap();
      else await search.press('Enter');
      try {
        await switcher(etf).waitFor();
        await Promise.race([waiting.promise, page.waitForTimeout(6000).then(() => { throw new Error('No ETF bar request'); })]);
        await waitForResearch();
        await waitForFocus(switcher(etf));
        if (await compactFilter.isVisible()) assert.match(await compactFilter.getAttribute('aria-label'), /当前 全部/);
        else assert.equal(await filters.getByRole('button', { name: /^全部/ }).getAttribute('aria-pressed'), 'true');
        assert.equal(await card(etf).getAttribute('aria-pressed'), 'true');
        assert.equal(await input.inputValue(), '');
        assert.equal(await attachments.count(), 0);
      } finally {
        release.resolve();
      }
      await market.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden' });
      await plot.waitFor();
      const switchBox = await switcher(etf).boundingBox();
      assert.ok(switchBox && switchBox.y >= 0 && switchBox.y + switchBox.height <= height);
      if (touch) assert.ok(switchBox.height >= 44);
      await capture('etf-research');

      await switcher(etf).click();
      await row(dialog, btc).click();
      await waitForResearch();
      await waitForFocus(switcher(btc));
      assert.equal(await input.inputValue(), draft);
      assert.equal(await attachments.locator('summary').textContent(), '已选 1 篇报道');
      assert.equal(await attachments.getAttribute('open'), null);
      assert.equal(await readout.getAttribute('datetime'), pinnedDate);
      await market.getByRole('button', { name: '返回大图', exact: true }).click();
      await page.waitForFunction(() => scrollY === 0 && document.querySelector('#asset-detail')?.dataset.marketPage === 'chart');
      await waitForFocus(card(btc));
      assert.equal(await switcher(btc).count(), 0);
      assert.equal(await readout.getAttribute('datetime'), pinnedDate);

      await page.getByRole('button', { name: '查找关注', exact: true }).click();
      const watchlistPicker = page.getByRole('dialog', { name: '查找关注', exact: true });
      await row(watchlistPicker, etf).click();
      await waitForFocus(card(etf));
      assert.equal(await page.evaluate(() => scrollY), 0);
      assert.ok(await card(etf).evaluate(node => {
        const card = node.getBoundingClientRect();
        const rail = node.parentElement.getBoundingClientRect();
        return card.left >= rail.left - 1 && card.right <= rail.right + 1;
      }));
      assert.deepEqual(errors, []);
      assert.equal(requests.filter(path => path.endsWith('/research/ask')).length, 0);
      console.log(JSON.stringify({ width, height, pinnedDate, stayedInResearch: true, selectedWithSlowBars: true,
        cancellationPreservedScroll: true, draftRestored: true, overviewCardFocused: true, callsToAI: 0 }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
