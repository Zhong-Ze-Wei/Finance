import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const auth = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(25000),
});
assert.equal(auth.status,200);
const cookie = auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
async function read(path) {
  const response = await fetch(new URL('api/v1/'+path,url),{
    headers:{Authorization:`Bearer ${process.env.API_TOKEN}`},signal:AbortSignal.timeout(20000),
  });
  assert.equal(response.status,200);
  return response.json();
}
const {events} = await read('events?kind=rule&view=all');
const btc = events.find(event=>event.evidence.rule?.metric==='price' && event.evidence.quote?.currency==='USDT');
const etf = events.find(event=>event.evidence.rule?.metric==='rsi' && event.evidence.quote?.currency==='CNY');
assert.ok(btc && etf,'Use an isolated workspace with the recorded BTC price and ETF RSI triggers');
const contextPath = event => `events/${encodeURIComponent(event.id)}/daily-context`;
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height,event] of [[1440,900,btc],[390,844,etf],[320,470,btc]]) {
    const touch = width<640;
    const context = await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{
      name:'observer_session',value:cookie.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict',
    }]);
    const page = await context.newPage();
    try {
      const writes = [], requests = [], errors = [];
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/api/v1/**',async route=>{
        const request = route.request(), path = new URL(request.url()).pathname;
        if (request.method()!=='GET') {writes.push(path);return route.abort();}
        if (path.endsWith('/daily-context')) {
          requests.push(path);
          if (event===etf && requests.length===1) return route.fulfill({status:503,json:{message:'临时读取失败'}});
        }
        return route.continue();
      });
      await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
      const plot = page.locator('#asset-detail svg.market-chart__svg');
      await plot.waitFor({timeout:20000});
      await page.locator('[data-chart-preview="true"]').waitFor({state:'hidden'});
      await plot.evaluate(node=>node.focus({preventScroll:true}));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const plotDate = page.locator('#asset-detail .market-chart__values time');
      const pinned = await plotDate.getAttribute('datetime');
      const bell = page.locator('#global-reminders');
      await bell.click();
      const reminders = page.getByRole('dialog',{name:'提醒',exact:true});
      const tab = reminders.getByRole('tab',{name:/^触发记录/});
      if (await tab.getAttribute('aria-selected')!=='true') await tab.click();
      const issues = reminders.getByRole('button',{name:'需处理',exact:true});
      if (await issues.getAttribute('aria-pressed')==='true') await issues.click();
      const row = reminders.locator('.event-card').filter({has:page.getByRole('heading',{name:event.title,exact:false})});
      await row.click();
      const original = page.getByRole('dialog',{name:event.title,exact:true});
      await original.waitFor();
      const originalDialog = await original.elementHandle();
      assert.ok(originalDialog);
      const reading = original.getByRole('region',{name:'触发时的行情和条件'});
      assert.match(await reading.textContent(),new RegExp(event===etf?'RSI':'触发时的价格'));
      assert.equal(await reading.locator('time').getAttribute('datetime'),event.evidence.quote.asOf);
      const open = original.getByRole('button',{name:'查看触发前后 K 线',exact:true});
      await open.waitFor();
      const body = original.locator('.modal__body');
      const scroll = await body.evaluate(node=>{node.scrollTop=24;return node.scrollTop;});
      assert.deepEqual(requests,[]);
      await open.click();
      const detail = page.getByRole('dialog',{name:'触发前后 K 线',exact:true});
      const evidence = detail.getByRole('region',{name:'触发前后 K 线',exact:true});
      await evidence.waitFor();
      assert.equal(await page.getByRole('dialog').count(),1);
      assert.ok(await detail.evaluate((node,prior)=>node===prior,originalDialog));
      if (event===etf) {
        await evidence.getByRole('alert').filter({hasText:'临时读取失败'}).waitFor();
        await evidence.getByRole('button',{name:'重新读取日线',exact:true}).click();
      }
      const chart = evidence.locator('svg.market-chart__svg');
      await chart.waitFor();
      const state = await read(contextPath(event));
      assert.equal(state.status,'available');
      const last = state.comparison.closeAtOrBefore, next = state.comparison.closeAfter;
      const closes = await evidence.locator('.publication-chart__closes time').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('datetime')));
      assert.deepEqual(closes,next?[last.time,next.time]:[last.time]);
      assert.equal(await evidence.locator('.publication-chart__date time').getAttribute('datetime'),event.occurredAt);
      assert.equal(await evidence.locator('.event-trigger-quote time').getAttribute('datetime'),event.evidence.quote.asOf);
      assert.match(await evidence.locator('.event-trigger-quote strong').textContent(),new RegExp(event.evidence.quote.price.replaceAll('.','\\.')));
      assert.equal(await evidence.locator('.market-chart__publication-line').count(),next?1:0);
      if (event===etf) assert.ok(next && last.time<event.occurredAt && next.time>event.occurredAt);
      else await evidence.getByText('暂无已保存的后续收盘',{exact:true}).waitFor();
      assert.equal(await detail.evaluate(node=>node.scrollWidth>node.clientWidth+1),false);
      const plotBox = await chart.boundingBox();
      const bodyBox = await detail.locator('.modal__body').boundingBox();
      assert.ok(plotBox && bodyBox && Math.min(plotBox.y+plotBox.height,bodyBox.y+bodyBox.height)-plotBox.y>=120,
        'The opened window shows the chart even on a short screen');
      if (values.screenshots) await page.screenshot({path:join(values.screenshots,`trigger-context-${width}.png`),animations:'disabled'});
      if (touch) await detail.getByRole('button',{name:'返回原记录',exact:true}).tap();
      else await page.keyboard.press('Escape');
      await original.waitFor();
      await page.waitForFunction(node=>node===document.activeElement,await open.elementHandle());
      assert.equal(await body.evaluate(node=>node.scrollTop),scroll);
      await original.getByRole('button',{name:'返回触发记录',exact:true}).click();
      await page.waitForFunction(node=>node===document.activeElement,await row.elementHandle());
      await reminders.getByRole('button',{name:'关闭对话框',exact:true}).click();
      await page.waitForFunction(node=>node===document.activeElement,await bell.elementHandle());
      assert.equal(await plotDate.getAttribute('datetime'),pinned);
      assert.equal(requests.length,event===etf?2:1);
      assert.deepEqual(writes,[]);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({width,height,metric:event.evidence.rule.metric,sampledValue:event.evidence.quote.price,
        triggerAt:event.occurredAt,precedingClose:last.close,nextClose:next?.close??null,focusRestored:true,requests:requests.length,writes:0}));
    } finally {await context.close();}
  }
} finally {await browser.close();}
