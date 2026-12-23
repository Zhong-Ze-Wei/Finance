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
const articlePath = /\/api\/v1\/news\/items\/[^/?]+\?instrumentId=/;
const newsChunk = /\/assets\/News-[^/]+\.js$/;
const getId = address => decodeURIComponent(new URL(address).pathname.split('/').at(-1));

async function setup(width) {
  const mobile = width === 390;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 900 },
    hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block',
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
  const market = page.locator('#asset-detail');
  const plot = market.locator('.asset-workspace__chart .market-chart__svg');
  const news = market.locator('.research-news');
  const calls = [];
  page.on('request', request => calls.push(new URL(request.url()).pathname));
  const go = async () => {
    const brief = page.waitForResponse(response => response.url().includes('/news/brief?view=research') && response.ok());
    await page.goto(url.href+'#asset-board', { waitUntil: 'commit', timeout: 25000 });
    await plot.waitFor({ timeout: 20000 });
    await plot.evaluate(node => node.focus({ preventScroll: true }));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.getByRole('button', { name: '新闻与问答', exact: true }).click();
    await page.waitForFunction(() => {
      const pane = document.querySelector('#asset-detail');
      const plot = pane?.querySelector('svg.market-chart__svg');
      return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) <= 1
        && plot && Math.abs(plot.getBoundingClientRect().height - Number.parseFloat(plot.style.height)) < 0.2;
    });
    const { items } = await (await brief).json();
    assert.ok(items.length >= 2, 'Use an account or fixture with at least two recent headlines for the default asset');
    return items;
  };
  const row = article => news.locator('.research-news-item').filter({ hasText: article.title });
  const dialog = article => page.getByRole('dialog', { name: article.title, exact: true });
  const capture = async (phase) => {
    if (values.screenshots) {
      await page.screenshot({ path: join(values.screenshots, `news-dialog-${width}-${phase}.png`), animations: 'disabled' });
    }
  };
  return { context, page, market, plot, news, calls, go, row, dialog, capture };
}

async function assertFocus(locator) {
  const handle = await locator.elementHandle();
  assert.ok(handle);
  await locator.page().waitForFunction(node => document.activeElement === node, handle, { timeout: 5000 });
}

async function openVisibleRow(locator, mobile = false) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= (mobile ? 844 : 900));
  const page = locator.page();
  if (mobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

try {
  const desktop = await setup(1440);
  const releaseChunk = Promise.withResolvers();
  const releaseBody = Promise.withResolvers();
  let detailRequests = 0;
  await desktop.page.route(newsChunk, async route => {
    await releaseChunk.promise;
    await route.continue();
  });
  await desktop.page.route(articlePath, async route => {
    if (++detailRequests === 1) {
      await releaseBody.promise;
      await route.fulfill({ status: 404, json: { message: '当前标的下找不到这篇报道' } });
      return;
    }
    await route.continue();
  });
  const [article] = await desktop.go();
  const trigger = desktop.row(article);
  await trigger.waitFor();
  const scrollY = await desktop.page.evaluate(() => window.scrollY);
  const pinned = desktop.market.locator('.market-chart__values time');
  const date = await pinned.getAttribute('datetime');
  await openVisibleRow(trigger);
  const dialog = desktop.dialog(article);
  await dialog.waitFor({ timeout: 5000 });
  const opened = await dialog.elementHandle();
  assert.match(await dialog.locator('.modal__header p').textContent(), new RegExp('发布于'));
  assert.ok((await dialog.locator('.modal__header p').textContent()).includes(article.source));
  await dialog.getByText('正在读取报道资料…', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: '加入问答', exact: true }).count(), 0);
  await desktop.capture('loading');
  const back = dialog.getByRole('button', { name: '返回研究区', exact: true });
  await desktop.page.keyboard.press('Tab');
  await assertFocus(back);

  releaseBody.resolve();
  await dialog.getByRole('alert').filter({ hasText: '当前标的下找不到这篇报道' }).waitFor();
  await assertFocus(back);
  await desktop.capture('unavailable');
  releaseChunk.resolve();
  const received = desktop.page.waitForResponse(response => articlePath.test(response.url()) &&
    getId(response.url()) === article.id && response.ok());
  const retry = dialog.getByRole('button', { name: '重新读取', exact: true });
  await retry.focus();
  await desktop.page.keyboard.press('Enter');
  const { item } = await (await received).json();
  assert.equal(item.id, article.id);
  const source = dialog.getByRole('link', { name: /阅读原文/ });
  await source.waitFor();
  assert.equal(await source.getAttribute('href'), item.url);
  assert.ok(await dialog.evaluate((node, original) => node === original, opened));
  await assertFocus(back);
  await desktop.capture('ready');

  const chartAction = dialog.getByRole('button', { name: '看发布前后 K 线', exact: true });
  const comparison = desktop.page.waitForResponse(response => {
    const path = new URL(response.url()).pathname;
    return path.endsWith(`/news/items/${encodeURIComponent(article.id)}/daily-context`) && response.ok();
  });
  await chartAction.click();
  const priceView = desktop.page.getByRole('dialog', { name: /报道发布前后 K 线/ });
  await priceView.getByRole('region', { name: /报道发布前后 K 线/ }).waitFor();
  assert.ok((await (await comparison).json()).status);
  await priceView.getByText('正在读取发布前后的日线…', { exact: true }).waitFor({ state: 'hidden' });
  assert.ok(await priceView.evaluate((node, original) => node === original, opened));
  await priceView.getByRole('button', { name: '返回报道', exact: true }).click();
  await assertFocus(chartAction);
  await desktop.page.keyboard.press('Escape');
  await assertFocus(trigger);
  assert.ok(Math.abs((await desktop.page.evaluate(() => window.scrollY)) - scrollY) <= 1);
  assert.equal(await pinned.getAttribute('datetime'), date);
  assert.equal(detailRequests, 2);
  assert.ok(!desktop.calls.some(path => /\/news\/archive|\/research\/ask/.test(path)));

  await openVisibleRow(trigger);
  const attach = dialog.getByRole('button', { name: '加入问答', exact: true });
  await attach.click();
  const reading = await dialog.elementHandle();
  await dialog.getByRole('button', { name: '去问答（1）', exact: true }).click();
  const desktopQuestion = desktop.market.getByRole('region', { name: 'AI 问答' });
  const desktopAttachments = desktopQuestion.locator('.research-attachment > summary');
  await assertFocus(desktopAttachments);
  await desktopAttachments.click();
  const attachment = desktop.page.getByRole('button', { name: `查看报道 ${article.title}`, exact: true });
  await attachment.click();
  assert.ok(await dialog.evaluate((node, original) => node === original, reading));
  assert.equal(detailRequests, 3, 'Returning from the attachment reuses the open article');
  await dialog.getByRole('button', { name: '返回问答', exact: true }).click();
  await assertFocus(attachment);
  await attachment.click();
  await dialog.getByRole('button', { name: '已加入问答', exact: true }).click();
  await dialog.getByRole('button', { name: '返回问答', exact: true }).click();
  await assertFocus(desktopQuestion);
  console.log(JSON.stringify({ width: 1440, titleBeforeModuleAndBody: true, sameDialogAfter404AndRetry: true,
    publicationChartInSameDialog: true, source: article.source, focusReturned: true, scrollY, candleDate: date,
    attachmentReopenedSameArticle: true }));
  await desktop.context.close();

  const mobile = await setup(390);
  let holdId;
  const held = Promise.withResolvers();
  const releaseOld = Promise.withResolvers();
  await mobile.page.route(articlePath, async route => {
    if (getId(route.request().url()) !== holdId) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    held.resolve();
    await releaseOld.promise;
    await route.fulfill({ response }).catch(() => {});
  });
  const [first, second] = await mobile.go();
  holdId = first.id;
  await openVisibleRow(mobile.row(first), true);
  await mobile.dialog(first).waitFor({ timeout: 5000 });
  await mobile.capture('loading');
  await Promise.race([held.promise, mobile.page.waitForTimeout(20000).then(() => { throw new Error('No held article response'); })]);
  await mobile.page.keyboard.press('Escape');
  await assertFocus(mobile.row(first));
  const secondResponse = mobile.page.waitForResponse(response => articlePath.test(response.url()) &&
    getId(response.url()) === second.id && response.ok());
  await openVisibleRow(mobile.row(second), true);
  const next = mobile.dialog(second);
  await next.getByRole('link', { name: /阅读原文/ }).waitFor();
  const { item: secondItem } = await (await secondResponse).json();
  releaseOld.resolve();
  await mobile.page.waitForTimeout(100);
  assert.equal(await mobile.dialog(first).count(), 0);
  assert.equal(await mobile.page.getByRole('dialog').count(), 1);
  assert.ok(await next.isVisible());
  await mobile.capture('ready');
  await next.getByRole('button', { name: '返回研究区', exact: true }).tap();
  await assertFocus(mobile.row(second));
  console.log(JSON.stringify({ width: 390, closedPendingArticle: true, lateResponseIgnored: true, secondArticleStayedOpen: true }));

  const archiveTrigger = mobile.news.getByRole('button', { name: '新闻档案', exact: true });
  await archiveTrigger.click();
  const archive = mobile.page.getByRole('dialog', { name: / · 新闻档案$/ });
  await archive.getByRole('button', { name: '筛选新闻', exact: true }).click();
  const search = archive.getByRole('textbox', { name: '搜索新闻' });
  const term = second.title.slice(0, 6);
  const filtered = mobile.page.waitForResponse(response => {
    const address = new URL(response.url());
    return address.pathname.endsWith('/news/archive') && address.searchParams.get('search') === term && response.ok();
  });
  await search.fill(term);
  assert.ok((await (await filtered).json()).items.length > 0);
  const archiveRow = archive.locator('.news-list h4 button').first();
  await archiveRow.waitFor();
  const savedTitle = await archiveRow.textContent();
  await archiveRow.click();
  const archivedArticle = mobile.page.getByRole('dialog', { name: savedTitle, exact: true });
  await archivedArticle.getByRole('button', { name: '返回新闻档案', exact: true }).click();
  await assertFocus(archiveRow);
  assert.equal(await search.inputValue(), term);
  await archiveRow.click();
  const archivedReading = await archivedArticle.elementHandle();
  await archivedArticle.getByRole('button', { name: '加入问答', exact: true }).tap();
  await archivedArticle.getByRole('button', { name: '去问答（1）', exact: true }).tap();
  const qa = mobile.market.getByRole('region', { name: 'AI 问答' });
  const mobileAttachments = qa.locator('.research-attachment');
  const mobileSummary = mobileAttachments.locator('summary');
  await assertFocus(mobileSummary);
  await mobileSummary.tap();
  const mobileAttachment = mobileAttachments.getByRole('button', { name: /^查看报道 / });
  await mobileAttachment.tap();
  assert.ok(await archivedArticle.evaluate((node, original) => node === original, archivedReading));
  const articleBody = archivedArticle.locator('.modal__body');
  const readingOffset = await articleBody.evaluate(node => {
    node.scrollTop = 100;
    return node.scrollTop;
  });
  await archivedArticle.getByRole('button', { name: '返回问答', exact: true }).tap();
  await assertFocus(mobileAttachment);
  assert.notEqual(await mobileAttachments.getAttribute('open'), null);
  await mobileAttachment.tap();
  assert.equal(await articleBody.evaluate(node=>node.scrollTop), readingOffset);
  await archivedArticle.getByRole('button', { name: '已加入问答', exact: true }).tap();
  await archivedArticle.getByRole('button', { name: '返回问答', exact: true }).tap();
  await assertFocus(qa);
  assert.equal(await mobileSummary.count(), 0);
  await archiveTrigger.tap();
  await archive.waitFor();
  assert.equal(await search.inputValue(), term);
  await archive.getByRole('button', { name: '关闭对话框', exact: true }).click();
  await assertFocus(archiveTrigger);
  assert.ok(!mobile.calls.some(path=>path.endsWith('/research/ask')));

  const snapshot = {
    label: '新闻1',
    title: second.title,
    articleId: second.id,
    date: second.publishedAt,
    material: {
      kind: 'feed',
      publisher: second.source,
      url: secondItem.url,
      excerpt: '这是浏览器验收中保存的订阅摘要。',
    },
  };
  await mobile.page.route(/\/research\/ask$/, route => route.fulfill({
    json: { content: '可以核对这篇报道【新闻1】。', model: '回归测试', searched: false, news: [snapshot], external: [], chart: null },
  }));
  await mobile.page.route(articlePath, route => route.fulfill({
    status: 404, json: { message: '当前标的下找不到这篇报道' },
  }));
  await qa.getByRole('textbox', { name: '关于当前标的的问题' }).fill('这篇报道用到了什么材料？');
  await qa.getByRole('button', { name: '提问', exact: true }).click();
  const citation = qa.locator('.research-answer .markdown button[data-research-reference="新闻1"]').first();
  await citation.click();
  const evidence = mobile.dialog(second);
  await evidence.getByRole('alert').waitFor();
  const material = evidence.getByRole('region', { name: '本次回答用到的材料' });
  assert.equal(await material.locator('blockquote').textContent(), snapshot.material.excerpt);
  assert.equal(await material.getByRole('link').getAttribute('href'), snapshot.material.url);
  await evidence.getByRole('button', { name: '返回回答', exact: true }).click();
  await assertFocus(citation);
  console.log(JSON.stringify({ width: 390, archiveFilterRestored: true, archiveFocusReturned: true,
    archivedAttachmentReturnedToQuestion: true, lastRemovalFocus: true, answerEvidenceSurvived404: true, citationFocusReturned: true }));
  await mobile.context.close();
} finally {
  await browser.close();
}
