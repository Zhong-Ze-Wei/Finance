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
const viewports = [[1440, 900], [1280, 720], [1920, 1080], [1024, 600], [390, 844], [430, 932], [320, 470], [820, 480]];
try {
  for (const [width, height] of viewports) {
    const touch = width <= 640;
    const shortPhone = touch && height <= 560;
    const smallWheel = width === 1280;
    const shortSwipe = width === 390;
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      serviceWorkers: 'block',
      timezoneId: 'Asia/Taipei',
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
    await context.addInitScript(theme => localStorage.setItem('finance-theme', theme), touch ? 'midnight' : 'paper');
    const page = await context.newPage();
    const protocol = touch ? await context.newCDPSession(page) : null;
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/bars') || path.endsWith('/research/ask')) requests.push(path);
    });

    async function capture(scene) {
      if (values.screenshots) {
        await page.screenshot({
          path: join(values.screenshots, `market-pages-${width}-${scene}.png`),
          animations: 'disabled',
        });
      }
    }

    async function turnPage(direction) {
      const atPageStart = await page.evaluate(direction => direction > 0 ? scrollY <= 2 :
        Math.abs(document.querySelector('#asset-detail').getBoundingClientRect().top - 8) < 18, direction);
      if (!protocol) {
        await page.mouse.move(width * 0.72, height * 0.53);
        if (smallWheel && atPageStart) {
          // Individual small wheel events should form one page turn like a trackpad gesture.
          for (const delta of [7, 8, 9, 12, 12, 12]) await page.mouse.wheel(0, direction * delta);
        } else {
          await page.mouse.wheel(0, direction * 155);
        }
        return;
      }
      await protocol.send('Input.synthesizeScrollGesture', {
        x: Math.round(width * 0.43),
        y: Math.round(height * (direction > 0 ? 0.72 : 0.28)),
        yDistance: -direction * (shortSwipe && atPageStart ? 78 : height > 600 ? 330 : 260),
        speed: shortSwipe ? 450 : 850,
        gestureSourceType: 'touch',
      });
    }

    const waitForStableChart = () => page.waitForFunction(() => {
      const plot = document.querySelector('#asset-detail svg.market-chart__svg');
      return plot && Math.abs(plot.getBoundingClientRect().height - parseFloat(plot.style.height)) < 0.2;
    }, {}, { timeout: 5000 });

    const waitForResearch = () => page.waitForFunction(() => {
      const pane = document.querySelector('#asset-detail');
      return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) < 18;
    }, {}, { timeout: 8000 });

    const waitForOverview = () => page.waitForFunction(() => {
      return scrollY === 0 && document.querySelector('#asset-detail')?.dataset.marketPage === 'chart'
        && !document.documentElement.hasAttribute('data-returning-overview');
    }, {}, { timeout: 8000 });

    await page.goto(new URL('?view=home#asset-board', url).href, { waitUntil: 'commit', timeout: 25000 });
    const workspace = page.locator('.workspace--market');
    const market = workspace.locator('#asset-detail');
    const chart = market.locator('.asset-workspace__chart .market-chart');
    const plot = chart.locator('svg.market-chart__svg');
    const card = workspace.locator('.asset-card[aria-pressed="true"]');
    const qa = market.getByRole('region', { name: 'AI 问答' });
    const question = qa.getByRole('textbox', { name: '关于当前标的的问题' });
    await plot.waitFor({ timeout: 20000 });
    await page.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden', timeout: 20000 });
    await waitForOverview();
    await waitForStableChart();
    assert.match(await plot.getAttribute('aria-label'), /每根K线的开高低收/);
    assert.equal(await workspace.locator('svg.market-chart__svg').count(), 1);
    const initialPlot = await plot.boundingBox();
    assert.ok(initialPlot.y >= 0 && initialPlot.y + initialPlot.height <= height + 1,
      `The complete large chart, including its dates, fits: ${JSON.stringify(initialPlot)}`);
    const researchEntry = page.getByRole('button', { name: '新闻与问答', exact: true });
    const entryBounds = await researchEntry.boundingBox();
    assert.ok(entryBounds && entryBounds.y >= 0 && entryBounds.y + entryBounds.height <= height + 1,
      'The next-page control is visible in the first screen');
    if (width >= 1180 && height >= 700) {
      assert.ok(entryBounds.y >= initialPlot.y + initialPlot.height - 1, 'The desktop next-page control follows the large chart');
    }
    async function assertFullShortPlot() {
      await waitForStableChart();
      const bounds = await plot.boundingBox();
      assert.ok(bounds && bounds.y >= 0 && bounds.height >= 136 && bounds.y + bounds.height <= height + 1,
        `Complete short-screen plot and dates fit within the first viewport: ${JSON.stringify(bounds)}`);
      return Math.round(bounds.height);
    }
    const first = await plot.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        visible: Math.round(Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)),
        cardsBottom: Math.round(document.querySelector('#watchlist-cards').getBoundingClientRect().bottom),
        cardRows: new Set([...document.querySelectorAll('#watchlist-cards .asset-card')].map(card => card.getBoundingClientRect().top)).size,
        chartWidth: Math.round(rect.width),
        researchTop: Math.round(document.querySelector('.asset-research').getBoundingClientRect().top),
        pageWidth: document.documentElement.scrollWidth,
      };
    });
    assert.ok(first.cardsBottom <= first.top && first.pageWidth <= width + 1, JSON.stringify(first));
    assert.equal(first.cardRows, 1, 'Watchlist cards stay on one horizontal row');
    assert.ok(first.chartWidth >= width * 0.8 && first.researchTop >= height, JSON.stringify(first));
    const minimumVisible = height < 550 ? 100 : touch ? 280 : height < 650 ? 205 : height < 800 ? 280 : height < 1000 ? 300 : 600;
    assert.ok(first.visible >= minimumVisible, JSON.stringify(first));
    if (shortPhone) await assertFullShortPlot();
    const originalChart = await plot.elementHandle();
    await capture('chart');

    if (shortSwipe) {
      const rail = workspace.locator('#watchlist-cards');
      const row = await rail.boundingBox();
      await protocol.send('Input.synthesizeScrollGesture', {
        x: Math.round(row.x + row.width * 0.75), y: Math.round(row.y + row.height / 2),
        xDistance: -138, speed: 450, gestureSourceType: 'touch',
      });
      await page.waitForFunction(() => document.getElementById('watchlist-cards').scrollLeft > 20);
      await waitForOverview();
      assert.ok(await card.isVisible());
      await rail.evaluate(node => node.scrollTo({ left: 0, behavior: 'instant' }));

      await protocol.send('Input.synthesizeScrollGesture', {
        x: Math.round(initialPlot.x + initialPlot.width * 0.25), y: Math.round(initialPlot.y + initialPlot.height / 2),
        xDistance: 128, speed: 450, gestureSourceType: 'touch',
      });
      const latest = chart.getByRole('button', { name: '回到最新', exact: true });
      await latest.waitFor();
      await waitForOverview();
      await latest.tap();
      await waitForOverview();
    }

    await plot.evaluate(node => node.focus({ preventScroll: true }));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await chart.getByRole('button', { name: '用选中收盘价设提醒', exact: true }).waitFor();
    const readout = chart.locator('.market-chart__values time');
    const pinnedDate = await readout.getAttribute('datetime');
    await plot.evaluate(node => node.blur());
    await waitForStableChart();
    const pinnedPlot = await plot.boundingBox();
    assert.ok(Math.abs(pinnedPlot.y - initialPlot.y) < 1 && Math.abs(pinnedPlot.height - initialPlot.height) < 1,
      `Pinning a candle keeps the plot in place: ${JSON.stringify({ width, height, initialPlot, pinnedPlot })}`);
    if (shortPhone) await assertFullShortPlot();
    const requestCount = requests.length;
    const resizeDuringTurn = width === 1440 ? await market.evaluateHandle(pane => {
      const progress = { remaining: null };
      const observer = new MutationObserver(() => {
        if (pane.dataset.marketPage !== 'research') return;
        observer.disconnect();
        progress.remaining = pane.getBoundingClientRect().top - 8;
      });
      observer.observe(pane, { attributeFilter: ['data-market-page'] });
      return progress;
    }) : null;

    await turnPage(1);
    await waitForResearch();
    await market.getByRole('heading', { name: '新闻与问答', exact: true }).waitFor();
    await qa.waitFor({ timeout: 18000 });
    await market.getByText('正在读取近期报道…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 });
    await waitForStableChart();
    const second = await market.evaluate(pane => {
      const rect = pane.querySelector('svg.market-chart__svg').getBoundingClientRect();
      const question = pane.querySelector('#asset-research-question, .research-qa button');
      return {
        scroll: scrollY,
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        newsTop: Math.round(pane.querySelector('.research-news').getBoundingClientRect().top),
        qaTop: Math.round(pane.querySelector('.research-qa').getBoundingClientRect().top),
        questionBottom: Math.round(question.getBoundingClientRect().bottom),
        toolsTop: Math.round(pane.querySelector('.asset-market-tools').getBoundingClientRect().top),
      };
    });
    assert.ok(await plot.evaluate((node, original) => node === original, originalChart));
    assert.ok(second.top < first.top && second.height <= first.height * 0.87, JSON.stringify(second));
    assert.ok(second.newsTop < height && second.qaTop < height + (height < 550 ? 200 : 0), JSON.stringify(second));
    assert.ok(second.toolsTop >= height, 'The research page reserves the screen for candles, news, and questions');
    if (height >= 700) assert.ok(second.questionBottom <= height, 'The full question field is visible after one page turn');
    assert.equal(await readout.getAttribute('datetime'), pinnedDate);
    if (shortPhone) {
      const news = market.locator('.research-news');
      assert.equal(await news.locator('.research-news-item').count(), 1);
      const item = await news.locator('.research-news-item').boundingBox();
      assert.ok(item.y >= second.top + second.height && item.y + item.height <= second.qaTop);
      assert.ok(second.questionBottom <= height + 1, JSON.stringify(second));
      await news.getByRole('button', { name: /^更多新闻 · \d+ 条$/ }).waitFor();
    }
    if (resizeDuringTurn) {
      const { remaining } = await resizeDuringTurn.jsonValue();
      await resizeDuringTurn.dispose();
      // useMarketPage lands immediately before enabling research actions.
      assert.ok(remaining !== null && Math.abs(remaining) <= 1, `Research activated away from its snap point: ${remaining}px`);
      second.activationOffset = Math.round(remaining);
    }
    if (touch && height >= 844) {
      const submit = qa.getByRole('button', { name: '发送', exact: true });
      const daily = qa.getByRole('checkbox', { name: `纳入日线 ${pinnedDate}`, exact: true });
      const evidence = [daily, qa.getByRole('checkbox', { name: '联网查资料' })];
      const bounds = await Promise.all([...evidence, submit].map(control => control.boundingBox()));
      assert.ok(bounds.every(box => box && box.x >= 0 && box.x+box.width <= width && box.y >= 0 && box.y+box.height <= height),
        `Question controls fit after the first swipe: ${JSON.stringify(bounds)}`);
      assert.ok(bounds.every(box => Math.abs(box.y+box.height/2-(bounds[0].y+bounds[0].height/2)) < 3),
        `Question controls share one row: ${JSON.stringify(bounds)}`);
      assert.equal(await market.locator('.research-news-list > li').count(), 2);
      second.submitBottom = Math.round(bounds.at(-1).y+bounds.at(-1).height);
    }
    await capture('research');

    // End the trackpad gesture before exercising a new scroll (160 ms grouping).
    if (smallWheel) await page.waitForTimeout(200);
    await turnPage(1);
    await page.waitForFunction(scroll => window.scrollY > scroll + 25, second.scroll, { timeout: 5000 });
    assert.equal(await market.getAttribute('data-market-page'), 'research');
    await market.getByRole('button', { name: '返回大图', exact: true }).click();
    await waitForOverview();
    await waitForStableChart();
    assert.equal(await page.evaluate(() => scrollY),0,'Returning to the overview settles on the first page');
    assert.equal(await readout.getAttribute('datetime'), pinnedDate);
    assert.ok(await card.evaluate(node => document.activeElement === node));

    if (touch) await researchEntry.tap();
    else await researchEntry.click();
    await waitForResearch();
    await turnPage(-1);
    await waitForOverview();
    assert.equal(await readout.getAttribute('datetime'), pinnedDate);
    assert.deepEqual(requests.slice(requestCount), []);

    const jump = market.getByRole('button', { name: '去提问', exact: true });
    let shortPlots;
    if (shortPhone && await question.count()) {
      await researchEntry.tap();
      await waitForResearch();
      await jump.tap();
      await page.waitForFunction(() => document.activeElement?.id === 'asset-research-question');
      const input = await question.boundingBox();
      assert.ok(input.y >= 0 && input.y + input.height <= height, 'The short screen jumps to the visible question field');
      await question.fill('比较当前标的日线和相关新闻');
      assert.equal(await plot.evaluate((node, original) => node === original, originalChart), true);
      assert.equal(await readout.getAttribute('datetime'), pinnedDate);
      assert.deepEqual(requests.slice(requestCount), []);
    } else {
      assert.equal(await jump.isVisible(), false, 'Larger viewports already show the research form');
    }

    if (shortPhone) {
      await market.getByRole('button', { name: '返回大图', exact: true }).click();
      await waitForOverview();
      await assertFullShortPlot();
      const filter = workspace.getByRole('button', { name: /^筛选关注，当前/ });
      const menu = page.getByRole('dialog', { name: '筛选关注' });
      await filter.tap();
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.ok(await filter.evaluate(node => node === document.activeElement));
      await filter.tap();
      await menu.getByRole('button', { name: /^ETF/ }).tap();
      await menu.waitFor({ state: 'hidden' });
      await waitForOverview();
      await market.getByRole('heading', { name: '半导体ETF', exact: true }).waitFor();
      await page.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden', timeout: 20000 });
      const etfDaily = await assertFullShortPlot();
      await capture('etf');
      await filter.tap();
      await menu.getByRole('button', { name: /^全部/ }).tap();
      await market.getByRole('heading', { name: 'BTC', exact: true }).waitFor();
      // The browser can re-snap to the old category after the selected chart has already changed.
      await page.waitForTimeout(350);
      assert.ok(await card.evaluate(node => {
        const selected = node.getBoundingClientRect();
        const rail = node.parentElement.getBoundingClientRect();
        return selected.left >= rail.left - 1 && selected.right <= rail.right + 1;
      }), 'The active card remains visible after returning to all categories');
      const periods = chart.getByRole('group', { name: 'K线周期' });
      const fourHourBars = location => location.pathname.endsWith('/bars') && location.searchParams.get('interval') === '4h';
      const finishRefresh = Promise.withResolvers();
      const cacheNote = market.getByText(/^正在更新 · 行情保存于 /);
      await page.route(fourHourBars, async route => {
        if (!new URL(route.request().url()).searchParams.has('useSaved')) {
          await finishRefresh.promise;
          await route.continue();
          return;
        }
        const response = await route.fetch();
        const series = await response.json();
        assert.equal(response.status(), 200);
        assert.ok(series.candles?.length > 1);
        await route.fulfill({ json: { ...series, refreshPending: true, cachedAt: series.cachedAt ?? series.candles.at(-1)[0] } });
      });
      let btcCachedFourHour;
      try {
        await periods.getByRole('button', { name: '4小时', exact: true }).tap();
        await cacheNote.waitFor();
        btcCachedFourHour = await assertFullShortPlot();
        const note = await cacheNote.boundingBox();
        assert.ok(note && note.y >= 0 && note.y+note.height <= height);
        await capture('intraday-cached');
      } finally {
        finishRefresh.resolve();
      }
      await cacheNote.waitFor({ state: 'hidden' });
      await page.getByText('正在更新图表…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 });
      const btcFourHour = await assertFullShortPlot();
      await capture('intraday');
      await page.unroute(fourHourBars);
      await periods.getByRole('button', { name: '日线及以上', exact: true }).tap();
      await chart.getByRole('button', { name: /当前区间 3个月/ }).waitFor();
      await assertFullShortPlot();
      assert.equal(await readout.getAttribute('datetime'), pinnedDate);
      shortPlots = { etfDaily, btcFourHour, btcCachedFourHour };
    }

    if (smallWheel) {
      await plot.evaluate(node => node.focus({ preventScroll: true }));
      await page.keyboard.press('PageDown');
      await waitForResearch();
      await page.keyboard.press('PageUp');
      await waitForOverview();
      assert.ok(await plot.evaluate((node, original) => node === original && document.activeElement === node, originalChart),
        'Keyboard page turns retain the focused chart');
      assert.equal(await readout.getAttribute('datetime'), pinnedDate);
      await page.keyboard.press('PageDown');
      await waitForResearch();
      const readingTop = await page.evaluate(() => scrollY);
      await page.keyboard.press('PageDown');
      await page.waitForFunction(top => scrollY > top + 25, readingTop, { timeout: 5000 });
      await page.reload({waitUntil:'domcontentloaded'});
      await plot.waitFor({timeout:20000});
      await waitForOverview();
      await page.waitForFunction(minimum => {
        const bounds = document.querySelector('#asset-detail svg.market-chart__svg')?.getBoundingClientRect();
        return bounds && bounds.height >= minimum && bounds.y + bounds.height <= innerHeight + 1;
      }, minimumVisible);
      await page.goto(url.href+'#asset-board', { waitUntil: 'domcontentloaded' });
      await plot.waitFor({ timeout: 20000 });
      await waitForOverview();
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, height, first, second, shortPlots, pinnedDate, gesture: shortSwipe ? 'short-swipe' : touch ? 'touch' : smallWheel ? 'small-wheel' : 'wheel', extraRequests: 0 }));
    await context.close();
  }
} finally {
  await browser.close();
}
