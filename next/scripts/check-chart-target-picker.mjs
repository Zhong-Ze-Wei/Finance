import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {liveAppUrl} from './live-url.ts';

const {values} = parseArgs({options:{screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN,'Set API_TOKEN for the browser test session');
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const auth = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000),
});
assert.equal(auth.status,200);
const session = auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height] of [[1280,720],[390,844],[320,470]]) {
    const touch = width<640;
    const context = await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    await context.addInitScript(theme=>localStorage.setItem('finance-theme',theme),touch?'midnight':'paper');
    const page = await context.newPage();
    const writes=[],errors=[],levelRequests=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/price-levels')) levelRequests.push(path);
      if (path.includes('/api/') && request.method()!=='GET') writes.push(path);
    });
    async function press(locator) {
      if (touch) await locator.tap();
      else await locator.click();
    }
    async function pressChartControl(locator) {
      const bounds = await locator.boundingBox();
      assert.ok(bounds && bounds.y>=0 && bounds.y+bounds.height<=height,JSON.stringify(bounds));
      const x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2;
      if (touch) await page.touchscreen.tap(x,y);
      else await page.mouse.click(x,y);
    }
    const containsFocus = locator => locator.evaluate(node=>node===document.activeElement);
    async function capture(name) {
      if (values.screenshots) await page.screenshot({path:join(values.screenshots,`chart-target-${width}-${name}.png`),animations:'disabled'});
    }

    await page.goto(url.href+'#asset-board',{waitUntil:'commit',timeout:20000});
    const card = symbol=>page.locator('.asset-card').filter({has:page.getByText(symbol,{exact:true})});
    await press(card('BINANCE:BTCUSDT'));
    const market = page.locator('#asset-detail');
    const chart = market.locator('svg.market-chart__svg');
    await chart.waitFor({timeout:20000});
    await page.locator('[data-chart-preview="true"]').waitFor({state:'hidden',timeout:20000});
    await chart.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await chart.evaluate(node=>node.blur());
    const date = market.locator('.market-chart__values time');
    const pinned = await date.getAttribute('datetime');
    const initial = await chart.elementHandle();
    const launch = market.getByRole('button',{name:'图表目标价',exact:true});
    const first = await launch.boundingBox();
    assert.ok(first.x>=0 && first.x+first.width<=width && first.y>=0 && first.y+first.height<=height, JSON.stringify(first));
    const chartOption = await market.getByRole('button',touch ? {name:/^图表选项，当前区间/} : {name:'K线',exact:true}).boundingBox();
    const toolbar = await market.locator('.market-chart__toolbar').boundingBox();
    assert.ok(chartOption.x+chartOption.width<=toolbar.x+toolbar.width+1,JSON.stringify({chartOption,toolbar}));
    assert.deepEqual(levelRequests,[]);
    await capture('overview');

    const picker=page.getByRole('dialog',{name:'图表目标价',exact:true});
    await pressChartControl(launch);
    await picker.waitFor();
    assert.equal(await page.evaluate(()=>scrollY),0);
    const group=picker.getByRole('group',{name:'选择图表目标价'});
    const title=await group.getByRole('button',{pressed:false}).first().getAttribute('title');
    const other=group.getByTitle(title,{exact:true});
    const [comparison,threshold]=title.split(' ');
    await press(other);
    assert.equal(await other.getAttribute('aria-pressed'),'true');
    const marker=chart.locator('.chart-target text');
    assert.ok((await marker.textContent()).replaceAll(',','').includes(`目标 ${comparison} ${threshold}`));
    assert.equal(await date.getAttribute('datetime'),pinned);
    await capture('picker');

    const edit=picker.getByRole('button',{name:'编辑提醒',exact:true});
    await press(edit);
    const draft=page.getByRole('dialog',{name:'编辑提醒',exact:true});
    await draft.waitFor();
    assert.equal(await page.getByRole('dialog').count(),1);
    assert.equal(await draft.locator('.rule-threshold').inputValue(),threshold);
    await press(draft.getByRole('button',{name:'返回目标价',exact:true}));
    await picker.waitFor();
    await page.waitForFunction(node=>node===document.activeElement,await edit.elementHandle());
    const notifications=picker.getByRole('button',{name:/^通知方式 ·/});
    await press(notifications);
    const delivery=page.getByRole('dialog',{name:'通知方式',exact:true});
    await delivery.waitFor();
    assert.equal(await page.getByRole('dialog').count(),1);
    await press(delivery.getByRole('button',{name:'返回目标价',exact:true}));
    await picker.waitFor();
    await page.waitForFunction(node=>node===document.activeElement,await notifications.elementHandle());

    if (!touch) {
      const reference=picker.getByRole('button',{name:'参考价位',exact:true});
      const [response]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/price-levels'),{timeout:30000}),press(reference),
      ]);
      assert.equal(response.status(),200);
      const levels=page.getByRole('dialog',{name:'参考价位',exact:true});
      assert.equal(await page.getByRole('dialog').count(),1);
      await press(levels.getByRole('button',{name:'返回目标价',exact:true}));
      await picker.waitFor();
      await page.waitForFunction(node=>node===document.activeElement,await reference.elementHandle());
    }
    assert.equal(await other.getAttribute('aria-pressed'),'true');
    if (touch) await press(picker.getByRole('button',{name:'返回图表',exact:true}));
    else await page.keyboard.press('Escape');
    await picker.waitFor({state:'hidden'});
    await page.waitForFunction(node=>node===document.activeElement,await launch.elementHandle());
    assert.ok(await containsFocus(launch));
    assert.equal(await page.evaluate(()=>scrollY),0);
    assert.ok(await chart.evaluate((node,previous)=>node===previous,initial));
    assert.equal(await date.getAttribute('datetime'),pinned);

    await press(page.getByRole('button',{name:'新闻与问答',exact:true}));
    await page.waitForFunction(()=>{
      const pane=document.querySelector('#asset-detail');
      return pane?.dataset.marketPage==='research' && Math.abs(pane.getBoundingClientRect().top-8)<3;
    });
    await pressChartControl(launch);
    await picker.waitFor();
    assert.equal(await other.getAttribute('aria-pressed'),'true');
    await press(picker.getByRole('button',{name:'返回图表',exact:true}));
    await picker.waitFor({state:'hidden'});
    assert.equal(await market.getAttribute('data-market-page'),'research');
    await press(market.getByRole('button',{name:'返回大图',exact:true}));
    await page.waitForFunction(()=>scrollY<2 && !document.documentElement.hasAttribute('data-returning-overview'));
    assert.equal(await date.getAttribute('datetime'),pinned);
    assert.ok(await chart.evaluate((node,previous)=>node===previous,initial));

    const periods = market.getByRole('group',{name:'K线周期'});
    await pressChartControl(periods.getByRole('button',{name:'4小时',exact:true}));
    await chart.waitFor({timeout:20000});
    await page.waitForFunction(()=>document.querySelector('#asset-detail svg.market-chart__svg')?.getAttribute('aria-label')?.includes('4h K线'));
    assert.ok((await marker.textContent()).replaceAll(',','').includes(`目标 ${comparison} ${threshold}`), 'Keep the selected target when changing the interval');
    await pressChartControl(periods.getByRole('button',{name:'日线',exact:true}));
    await chart.waitFor({timeout:20000});
    assert.equal(await date.getAttribute('datetime'),pinned);

    await press(card('SSE:512480'));
    const direct=market.getByRole('button',{name:'参考价位',exact:true});
    await direct.waitFor({timeout:20000});
    assert.equal(await launch.count(),0);
    if (!touch) {
      const directBox = await direct.boundingBox();
      assert.ok(directBox.y+directBox.height<=height);
      await pressChartControl(direct);
      const levels = page.getByRole('dialog',{name:'参考价位',exact:true});
      await levels.waitFor();
      await page.keyboard.press('Escape');
      await levels.waitFor({state:'hidden'});
      await page.waitForFunction(node=>node===document.activeElement,await direct.elementHandle());
    }
    await press(card('BINANCE:BTCUSDT'));
    await pressChartControl(launch);
    await picker.waitFor();
    assert.equal(await other.getAttribute('aria-pressed'),'true','Keep the selected target after returning to its asset');
    await press(picker.getByRole('button',{name:'返回图表',exact:true}));
    assert.equal(await date.getAttribute('datetime'),pinned);
    let indexStatus;
    if (!touch) {
      await press(card('SSE:000905'));
      await pressChartControl(launch);
      indexStatus=await picker.locator('.price-targets__status').textContent();
      assert.ok(indexStatus);
      if (indexStatus!=='监控中') assert.ok((await marker.textContent()).includes(indexStatus));
      await capture('index-status');
      await press(picker.getByRole('button',{name:'返回图表',exact:true}));
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    console.log(JSON.stringify({width,height,targetEntryY:Math.round(first.y),threshold,pinned,indexStatus,retainedThroughInterval:true,retainedThroughAsset:true,referenceRequests:levelRequests.length,writes:writes.length}));
    await context.close();
  }
} finally {
  await browser.close();
}
