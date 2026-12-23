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
const cookie = auth.headers.getSetCookie().find(value => value.startsWith('observer_session='));
assert.ok(cookie);

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
try {
  for (const [width, height] of [[1440,900], [390,844], [320,470]]) {
    const touch = width <= 390;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
    await context.addCookies([{
      name: 'observer_session',
      value: cookie.split(';')[0].slice('observer_session='.length),
      domain: url.hostname,
      path: new URL('api', url).pathname,
      secure: url.protocol === 'https:',
      httpOnly: true,
      sameSite: 'Strict',
    }]);
    const page = await context.newPage();
    try {
      const requests = [];
      await page.route('**/research/ask', async route => {
        requests.push(route.request().postDataJSON());
        await route.fulfill({ json: {
          content: '回归测试：根据已附的报道和日线作答。',
          model: '浏览器回归验证', searched: false, news: [], external: [], chart: null,
        } });
      });
      const brief = page.waitForResponse(response => response.url().includes('/news/brief?view=research') && response.ok());
      const dashboard = page.waitForResponse(response => response.url().includes('/dashboard?view=workspace&initialChart=') && response.ok());
      await page.goto(url.href+'#asset-board', { waitUntil: 'commit' });
      const market = page.locator('#asset-detail');
      const plot = market.locator('.asset-workspace__chart svg.market-chart__svg');
      const readout = market.locator('.asset-workspace__chart .market-chart__values time');
      await plot.waitFor({ timeout: 20000 });
      await market.locator('[data-chart-preview="true"]').waitFor({ state: 'hidden' });
      await plot.evaluate(node => node.focus({ preventScroll: true }));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const date = await readout.getAttribute('datetime');
      assert.ok(date);
      const { initialChart } = await (await dashboard).json();
      const candle = initialChart.data.candles.find(([time, , , , , sessionDate]) => (sessionDate || time.slice(0, 10)) === date);
      assert.ok(candle, 'Find the displayed trading date in the actual daily series');
      await page.getByRole('button', { name: '新闻与问答', exact: true }).click();
      const news = market.locator('.research-news');
      const qa = market.getByRole('region', { name: 'AI 问答', exact: true });
      const input = qa.getByRole('textbox', { name: '关于当前标的的问题' });
      const evidence = qa.locator('.research-question__anchor');
      const includeDate = evidence.getByRole('checkbox', { name: `纳入日线 ${date}`, exact: true });
      const suggestion = qa.locator('.research-suggestions button').first();
      await includeDate.waitFor();
      assert.ok(await includeDate.isChecked());
      assert.match(await suggestion.textContent(), /所选日线/);
      assert.equal(await input.inputValue(), '');
      const { items } = await (await brief).json();
      assert.ok(items.length >= 3);
      if (touch) await news.getByRole('button', { name: /^查看全部 \d+ 条$/ }).click();
      const draft = '核对这几篇报道中的日期和价格缺口';
      await input.fill(draft);
      const online = qa.getByRole('checkbox', { name: '联网查资料' });
      if (await online.count()) await online.uncheck();
      const selected = items.slice(0,3);
      for (const article of selected) await news.getByRole('button', { name: `加入问答 ${article.title}`, exact: true }).click();
      await news.getByRole('button', { name: '去问答（3）', exact: true }).click();
      const attachments = qa.locator('.research-attachment');
      const attached = attachments.locator('summary');
      assert.equal(await attached.textContent(), '已选 3 篇报道');
      assert.ok(await attached.evaluate(node => node === document.activeElement));
      assert.equal(await attachments.getAttribute('open'), null);
      assert.equal(await input.inputValue(), draft);
      assert.equal(await suggestion.count(), 0);
      await attached.click();
      for (const article of selected) await attachments.getByText(article.title, { exact: true }).waitFor();
      if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `research-question-${width}-expanded.png`), animations: 'disabled' });
      await attached.click();
      assert.equal(await attachments.getAttribute('open'), null);
      const inputBox = await input.boundingBox();
      const submit = qa.getByRole('button', { name: '提问', exact: true });
      const submitBox = await submit.boundingBox();
      assert.ok(inputBox && inputBox.y >= 0 && inputBox.y + inputBox.height <= height);
      assert.ok(submitBox && submitBox.y >= 0 && submitBox.y + submitBox.height <= height);
      assert.deepEqual(requests, [], 'Attaching and going to the form do not call AI');
      if (values.screenshots) await page.screenshot({ path: join(values.screenshots, `research-question-${width}.png`), animations: 'disabled' });

      await includeDate.uncheck();
      assert.equal(await evidence.locator('time').getAttribute('datetime'), date);
      assert.equal(await readout.getAttribute('datetime'), date);
      assert.equal(await input.inputValue(), draft);
      await submit.click();
      const answer = qa.getByRole('heading', { name: draft, exact: true });
      await answer.waitFor();
      assert.deepEqual(requests, [{ question: draft, articleIds: selected.map(item => item.id), online: false }]);

      await includeDate.check();
      assert.equal(await evidence.locator('time').getAttribute('datetime'), date);
      assert.ok(await answer.isVisible(), 'Changing the next question leaves the previous answer intact');
      await input.fill('');
      const prompt = await suggestion.textContent();
      assert.match(prompt, /逐篇核对报道与发布前后的日线/);
      await suggestion.click();
      assert.equal(await input.inputValue(), prompt);
      assert.ok(await input.evaluate(node => node === document.activeElement));
      assert.equal(requests.length, 1, 'A shortcut fills the draft without submitting it');
      await submit.click();
      await qa.getByRole('heading', { name: prompt, exact: true }).waitFor();
      assert.deepEqual(requests[1], { question: prompt, articleIds: selected.map(item => item.id), online: false, anchor: candle[0] });
      assert.equal(await readout.getAttribute('datetime'), date);
      await attached.click();
      for (const [index, article] of selected.entries()) {
        await attachments.getByRole('button', { name: `移除报道 ${article.title}`, exact: true }).click();
        const focus = index===selected.length-1 ? qa : attached;
        assert.ok(await focus.evaluate(node=>node===document.activeElement));
      }
      assert.equal(await attached.count(), 0);
      assert.equal(await input.inputValue(), prompt);
      assert.equal(requests.length, 2);
      console.log(JSON.stringify({ width, height, date, articles: selected.length, collapsed: true,
        inputY: Math.round(inputBox.y), submitBottom: Math.round(submitBox.y+submitBox.height),
        lastRemovalFocus: true, draftRetained: true, exclusionAndInclusionVerified: true, shortcutDidNotSubmit: true, providerCalls: 0 }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
