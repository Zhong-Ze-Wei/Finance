import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: {
  before: { type: 'boolean', default: false },
  news: { type: 'boolean', default: false },
  screenshots: { type: 'string' },
} });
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
const details = Array.from({ length: 18 }, (_, index) => [
  `### 资料 ${index + 1}`,
  '对照每条资料的发布时间、收盘日和开高低收。确认当时的数据与今天的报价值各自对应的时点。',
  index === 13 ? '用这一处重复引用打开对照【日线】。' : '',
].filter(Boolean).join('\n\n')).join('\n\n');

try {
  for (const [width, height] of [[1440,900],[1280,720],[820,480],[390,844],[320,470]]) {
    const touch = width <= 640;
    const pinDuringReading = !values.before && width >= 1180 && height >= 700;
    const context = await browser.newContext({
      viewport: { width, height }, isMobile: touch, hasTouch: touch, serviceWorkers: 'block',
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
    const barsRequests = [];
    const briefRequests = [];
    let asked = 0;
    const errors = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/bars') || path.endsWith('/bars/older')) barsRequests.push(path);
      if (path.endsWith('/news/brief')) briefRequests.push(path);
    });
    page.on('pageerror', error => errors.push(error.message));
    const brief = values.news
      ? page.waitForResponse(response => response.url().includes('/news/brief?view=research') && response.ok())
      : null;
    await page.goto(url.href+'#asset-board', { waitUntil: 'commit', timeout: 25000 });
    const market = page.locator('#asset-detail');
    const panel = market.locator('.asset-analysis').first();
    const plot = panel.locator('.market-chart__svg');
    const readout = panel.locator('.market-chart__values time');
    await plot.waitFor({ timeout: 20000 });
    await page.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden', timeout: 20000 });
    await plot.evaluate(node => node.focus({ preventScroll: true }));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    const date = await readout.getAttribute('datetime');
    const original = await plot.elementHandle();
    const position = await page.locator('.asset-card[aria-pressed="true"]').getAttribute('data-layout-id');
    const historyUrl = new URL(`api/v1/positions/${encodeURIComponent(position)}/bars?view=chart&technical=defer`, url);
    const historyResponse = await context.request.get(historyUrl.href);
    assert.equal(historyResponse.status(), 200);
    const history = await historyResponse.json();
    const candles = history.candles.slice(-60);
    const sessionDate = row => row[5] ?? row[0].slice(0, 10);
    assert.ok(candles.length);
    await page.route(/\/research\/ask$/, route => {
      asked++;
      return route.fulfill({ json: {
        content: `## 结论\n\n材料所用的最后一根日线为 ${sessionDate(candles.at(-1))}，用于核对报道时点【日线】。\n\n## 逐项对照\n\n${details}`,
        model: '浏览器验收', searched: false, news: [], external: [],
        chart: {
          from: sessionDate(candles[0]), to: sessionDate(candles.at(-1)), candles,
          sessions: candles.length, source: history.basis || '已收盘日线',
        },
      } });
    });
    const initialBars = barsRequests.length;
    await page.getByRole('button', { name: '新闻与问答', exact: true }).click();
    await page.waitForFunction(() => {
      const pane = document.querySelector('#asset-detail');
      return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) <= 2;
    });
    const qa = market.getByRole('region', { name: 'AI 问答' });
    const question = '核对目前的报道时点和日线';
    await qa.getByRole('textbox', { name: '关于当前标的的问题' }).fill(question);
    await qa.getByRole('button', { name: '提问', exact: true }).click();
    const result = qa.locator('.research-answer');
    const heading = result.getByRole('heading', { name: question, exact: true });
    await heading.waitFor({ timeout: 20000 });
    if (pinDuringReading) {
      const header = await heading.boundingBox();
      const pinned = await panel.boundingBox();
      const sources = await result.locator('.research-sources > summary').boundingBox();
      assert.ok(header.y >= pinned.y + pinned.height && sources.y + sources.height <= height,
        'The new answer and source control are below the chart and visible');
    }
    const more = result.locator('.research-answer__details > summary');
    await more.click();
    const lateCitation = result.locator('.research-answer__details button[data-research-reference="日线"]');
    await lateCitation.waitFor();
    await result.locator('.research-answer__details .markdown > p[style]').waitFor({ state: 'hidden' });
    await lateCitation.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const chartBox = await panel.boundingBox(), citationBox = await lateCitation.boundingBox();
    const metrics = {
      y: await page.evaluate(() => scrollY),
      chartTop: Math.round(chartBox.y),
      chartBottom: Math.round(chartBox.y + chartBox.height),
      citationTop: Math.round(citationBox.y),
    };
    if (pinDuringReading) {
      assert.ok(Math.abs(metrics.chartTop - 8) <= 2, JSON.stringify(metrics));
      assert.ok(metrics.chartBottom < height * 0.46, JSON.stringify(metrics));
      assert.ok(metrics.citationTop >= metrics.chartBottom, JSON.stringify(metrics));
      await more.evaluate(node => node.focus({ preventScroll: true }));
      await lateCitation.evaluate(node => {
        const box = node.getBoundingClientRect();
        const chart = document.querySelector('.asset-market-chart').getBoundingClientRect();
        window.scrollBy({ top: box.top - chart.bottom + 24, behavior: 'instant' });
      });
      assert.ok((await lateCitation.boundingBox()).y < (await panel.boundingBox()).y + chartBox.height);
      await page.keyboard.press('Tab');
      assert.ok(await lateCitation.evaluate(node => document.activeElement === node));
      const revealed = await lateCitation.boundingBox();
      assert.ok(revealed.y >= (await panel.boundingBox()).y + chartBox.height, 'Keyboard focus reveals the citation below the chart');
    } else {
      assert.ok(metrics.chartBottom < 0, JSON.stringify(metrics));
    }
    assert.equal(await readout.getAttribute('datetime'), date);
    assert.ok(await plot.evaluate((node, prior) => node === prior, original));
    if (values.screenshots) await page.screenshot({
      path: join(values.screenshots, `research-chart-${width}.png`), animations: 'disabled',
    });

    await lateCitation.evaluate(node => node.focus({ preventScroll: true }));
    const targetTop = (await lateCitation.boundingBox()).y;
    await page.keyboard.press('Enter');
    const evidence = page.getByRole('dialog', { name: /回答所用日线$/ });
    await evidence.waitFor();
    await evidence.getByRole('button', { name: '返回回答', exact: true }).click();
    await page.waitForFunction(top => {
      const node = document.querySelector('.research-answer__details button[data-research-reference="日线"]');
      return document.activeElement === node && Math.abs(node.getBoundingClientRect().top - top) <= 2;
    }, targetTop);
    const openedReminder = pinDuringReading && width === 1440;
    if (openedReminder) {
      const shortcut = panel.getByRole('button', { name: '用选中收盘价设提醒', exact: true });
      const point = await shortcut.boundingBox();
      const readingPosition = await page.evaluate(() => scrollY);
      await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
      const reminder = page.getByRole('dialog', { name: '设置提醒' });
      await reminder.waitFor();
      assert.ok((await reminder.locator('.chart-rule__basis').textContent()).includes(date));
      await page.keyboard.press('Escape');
      await reminder.waitFor({ state: 'hidden' });
      assert.ok(Math.abs((await page.evaluate(() => scrollY)) - readingPosition) <= 1);
    }
    let newsProof;
    if (brief) {
      const { items } = await (await brief).json();
      assert.ok(items.length > 3);
      const list = market.locator('.research-news-list');
      const news = market.locator('.research-news');
      const count = touch ? (height <= 560 ? 1 : 2) : 3;
      assert.deepEqual(await list.locator('.research-news-item strong').allTextContents(),
        items.slice(0, count).map(item => item.title));
      const reading = await news.boundingBox();
      const pinnedChart = await panel.boundingBox();
      if (pinDuringReading) {
        assert.ok(reading.y >= pinnedChart.y + pinnedChart.height && reading.y + reading.height <= height);
        assert.equal(await news.evaluate(node => getComputedStyle(node).position), 'sticky');
      } else {
        assert.ok(reading.y + reading.height < 0, 'The shortlist scrolls away on smaller screens');
      }
      assert.equal(await list.evaluate(node => getComputedStyle(node).overflowY), 'visible');
      const openedLatest = pinDuringReading && width === 1440;
      if (openedLatest) {
        const latest = list.locator('.research-news-item').first();
        const rect = await latest.boundingBox();
        const at = await page.evaluate(() => scrollY);
        await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const detail = page.getByRole('dialog', { name: items[0].title, exact: true });
        await detail.waitFor();
        await page.keyboard.press('Escape');
        await detail.waitFor({ state: 'hidden' });
        await page.waitForFunction(node => document.activeElement === node, await latest.elementHandle());
        assert.ok(Math.abs((await page.evaluate(() => scrollY)) - at) <= 1);
      }
      if (values.screenshots) await page.screenshot({
        path: join(values.screenshots, `research-news-${width}-reading.png`), animations: 'disabled',
      });

      const expand = news.getByRole('button', { name: `查看全部 ${items.length} 条`, exact: true });
      if (!pinDuringReading) await expand.scrollIntoViewIfNeeded();
      const requestCount = briefRequests.length;
      const oldScroll = await page.evaluate(() => scrollY);
      await expand.press('Enter');
      assert.equal(await list.locator('.research-news-item').count(), items.length);
      assert.equal(await news.evaluate(node => getComputedStyle(node).position), 'static');
      const firstExtra = list.locator('.research-news-item').nth(count);
      const activeExtra = await firstExtra.elementHandle();
      await page.waitForFunction(node => document.activeElement === node, activeExtra);
      const extraBox = await firstExtra.boundingBox(), chartAfterExpand = await panel.boundingBox();
      assert.ok(extraBox.y >= Math.max(0, chartAfterExpand.y + chartAfterExpand.height) - 1
        && extraBox.y + extraBox.height <= height + 1);

      const oldest = items.at(-1);
      const oldestButton = list.locator('.research-news-item').last();
      await oldestButton.click();
      const article = page.getByRole('dialog', { name: oldest.title, exact: true });
      await article.getByRole('link', { name: /阅读原文/ }).waitFor();
      await article.getByRole('button', { name: '返回研究区', exact: true }).click();
      await page.waitForFunction(node => document.activeElement === node, await oldestButton.elementHandle());
      const attach = news.getByRole('button', { name: `加入问答 ${oldest.title}`, exact: true });
      await attach.click();
      assert.equal(await attach.getAttribute('aria-pressed'), 'true');
      if (values.screenshots) await page.screenshot({
        path: join(values.screenshots, `research-news-${width}-expanded.png`), animations: 'disabled',
      });
      await news.getByRole('button', { name: '收起报道', exact: true }).click();
      await expand.waitFor();
      const returned = await page.evaluate(() => scrollY);
      if (pinDuringReading) assert.ok(Math.abs(returned - oldScroll) <= 2, JSON.stringify({ returned, oldScroll }));
      assert.ok(await expand.evaluate(node => document.activeElement === node));
      assert.equal(await list.locator('.research-news-item').count(), count);
      const attachments = qa.locator('.research-attachment > summary');
      await attachments.click();
      await qa.getByRole('button', { name: `查看报道 ${oldest.title}`, exact: true }).waitFor();
      await attachments.click();
      assert.equal(briefRequests.length, requestCount);
      newsProof = { shortlist: count, totalNews: items.length, openedLatest, oldestAccessible: true, expandedScroll: oldScroll, returned };
    }
    const tools = market.getByRole('region', { name: '持仓与行情工具' });
    await tools.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const beforeTools = await panel.boundingBox();
    const toolTop = (await tools.boundingBox()).y;
    assert.ok(beforeTools.y + beforeTools.height <= toolTop,
      'The chart releases before the holding tools');
    if (brief) {
      const notice = await market.locator('.research-news').boundingBox();
      assert.ok(notice.y + notice.height <= toolTop, 'The shortlist releases before the holding tools');
    }
    assert.equal(asked, 1);
    assert.equal(barsRequests.length, initialBars);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, height, ...metrics, pinnedDate: date, pinned: pinDuringReading,
      focusRestored: true, toolsUnobstructed: true, openedReminder, addedHistoryRequests: 0, ...newsProof }));
    await context.close();
  }
} finally {
  await browser.close();
}
