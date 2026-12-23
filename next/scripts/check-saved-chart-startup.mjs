import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{baseline:{type:'boolean'},failure:{type:'boolean'},live:{type:'boolean'},screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const auth = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),
  signal:AbortSignal.timeout(20000),
});
assert.equal(auth.status,200);
const cookie = auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height,interval] of [[390,844,'4h'],[1440,900,values.live ? '4h' : '1d']]) {
    const context = await browser.newContext({viewport:{width,height},hasTouch:width<640,isMobile:width<640,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:cookie.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    const page = await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const response = page.waitForResponse(response=>response.url().includes('/dashboard?view=workspace&initialChart=') && response.ok());
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const {board,positions} = await (await response).json();
    const visible = board.order.filter(id=>!board.hiddenIds.includes(id));
    const target = interval==='4h' ? positions.find(item=>item.instrument.symbol==='BINANCE:BTCUSDT') : positions.find(item=>item.id===visible[6]);
    assert.ok(target);
    const market = page.locator('#asset-detail');
    const plot = market.locator('svg.market-chart__svg');
    const readout = market.locator('.market-chart__values time');
    await plot.waitFor({timeout:20000});
    await market.locator('[data-chart-preview=true]').waitFor({state:'hidden',timeout:20000});
    const control = interval==='4h' ? market.getByRole('button',{name:'4小时',exact:true})
      : page.locator('.asset-card').filter({has:page.getByText(target.instrument.symbol,{exact:true})});
    await control.scrollIntoViewIfNeeded();
    const cycles=[];
    page.on('response',response=>{
      const request = new URL(response.url());
      if (request.pathname.endsWith(`/positions/${encodeURIComponent(target.id)}/bars`) && request.searchParams.get('interval')===interval) {
        cycles.push(request.searchParams.has('useSaved') ? 'saved' : 'refresh');
      }
    });
    const isChartResponse = response => {
      const request = new URL(response.url());
      return request.pathname.endsWith(`/positions/${encodeURIComponent(target.id)}/bars`) && request.searchParams.get('interval')===interval;
    };
    const firstResponse = page.waitForResponse(isChartResponse,{timeout:20000});
    const refreshedResponse = values.live ? null : page.waitForResponse(response=>isChartResponse(response) && !new URL(response.url()).searchParams.has('useSaved'),{timeout:20000});
    await control.evaluate(node=>{window.chartSwitchStart=performance.now();node.click();});
    const initial = await firstResponse;
    assert.equal(initial.status(),200);
    const first = await initial.json();
    assert.ok(first.candles.length>0);
    await page.waitForFunction(({interval,name})=>{
      const pane = document.querySelector('#asset-detail');
      const svg = pane?.querySelector('svg.market-chart__svg');
      const label = svg?.getAttribute('aria-label') ?? '';
      return pane?.querySelector('.asset-workspace__identity h2')?.textContent?.trim()===name &&
        (interval==='4h' ? label.includes('4h') : label.includes('日线'));
    },{interval,name:target.instrument.name});
    const firstMs = await page.evaluate(()=>Math.round(performance.now()-window.chartSwitchStart));
    const firstDate = await readout.getAttribute('datetime');
    const initialPlot = await plot.elementHandle();
    if (!values.baseline && !values.live) {
      assert.equal(first.refreshPending,true);
      const status = market.locator('.chart-update');
      assert.match(await status.textContent(),/行情保存于/);
      const hint = await status.boundingBox();
      const chart = await plot.boundingBox();
      assert.ok(hint && chart && hint.y >= 0 && hint.y+hint.height <= Math.min(chart.y,height));
      assert.deepEqual(cycles,['saved']);
      assert.ok(firstMs<1800);
    }
    if (values.screenshots) await page.screenshot({path:join(values.screenshots,`saved-chart-${width}-first.png`),animations:'disabled'});
    if (refreshedResponse) {
      const refreshed = await refreshedResponse;
      assert.equal(refreshed.status(),200);
      const full = await refreshed.json();
      if (values.failure) {
        assert.match(full.refreshError,/行情更新失败/);
        await market.getByRole('alert').filter({hasText:'上次保存的数据'}).waitFor();
        assert.equal(await readout.getAttribute('datetime'),firstDate);
      } else {
        const [time,,,,,session] = full.candles.at(-1);
        await page.waitForFunction(date=>document.querySelector('#asset-detail .market-chart__values time')?.getAttribute('datetime')===date,
          interval==='4h' ? time : session ?? time.slice(0,10));
        if (!values.baseline) assert.notEqual(await readout.getAttribute('datetime'),firstDate);
      }
      assert.ok(await plot.evaluate((node,original)=>node===original,initialPlot));
      await market.locator('.chart-update').waitFor({state:'hidden'});
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,height,interval,count:first.candles.length,firstMs,firstDate,
      finalDate:await readout.getAttribute('datetime'),saved:first.refreshPending===true,cycles}));
    await context.close();
  }
} finally {
  await browser.close();
}
