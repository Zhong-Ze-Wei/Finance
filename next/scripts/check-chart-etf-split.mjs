import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Decimal } from 'decimal.js';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{baseline:{type:'boolean'},isolated:{type:'boolean'},screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.isolated) assert.equal(url.hostname,'127.0.0.1');
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const login = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),
  signal:AbortSignal.timeout(20000),
});
assert.equal(login.status,200);
const cookie = login.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
async function workspace(path) {
  const response = await fetch(new URL('api/v1/'+path,url),{headers:{Authorization:`Bearer ${process.env.API_TOKEN}`},signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,200);
  return response.json();
}
const {positions} = await workspace('dashboard?view=workspace');
const fund = positions.find(item=>item.instrument.symbol==='SSE:512480');
assert.ok(fund?.quote?.price);
const {candles} = await workspace(`positions/${encodeURIComponent(fund.id)}/bars?view=chart&technical=defer`);
const dated = row=>row[5]??row[0].slice(0,10);
const splitDay = '2026-07-03';
const previousDay = '2026-07-02';
const comparison = values.baseline ? undefined
  : (await workspace(`positions/${encodeURIComponent(fund.id)}/chart-price-basis?date=${previousDay}`)).comparison;
const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height] of [[1440,900],[390,844],[320,470]]) {
    const context = await browser.newContext({viewport:{width,height},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:cookie.split(';')[0].slice('observer_session='.length),
      domain:url.hostname,path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    const page = await context.newPage();
    const writes=[];
    page.on('request',request=>{if(request.method()!=='GET' && new URL(request.url()).pathname.includes('/api/')) writes.push(request);});
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    await page.locator('.asset-card').filter({has:page.getByText('SSE:512480',{exact:true})}).click();
    const market = page.locator('#asset-detail');
    const plot = market.locator('svg.market-chart__svg');
    await plot.waitFor();
    await market.locator('[data-chart-preview=true]').waitFor({state:'hidden'});
    const options = width<640 ? page.getByRole('dialog',{name:'图表选项',exact:true}) : market;
    if (width<640) await market.getByRole('button',{name:/^图表选项，当前区间/}).click();
    await options.getByRole('group',{name:'图表区间'}).getByRole('button',{name:'全部',exact:true}).click();
    if (width<640) await page.keyboard.press('Escape');
    const action = market.getByRole('button',{name:'用选中收盘价设提醒',exact:true});
    const readout = market.locator('.market-chart__values time');
    const dialog=page.getByRole('dialog',{name:'设置提醒',exact:true});
    const input=dialog.locator('.rule-threshold');
    const directions=dialog.getByRole('group',{name:'价格触发方向'});
    async function open(day) {
      const index=candles.findIndex(row=>dated(row)===day);
      assert.ok(index>=0);
      await plot.press('End');
      for(let step=0;step<candles.length && (await readout.getAttribute('datetime'))>day;step++) {
        await plot.press('ArrowLeft');
      }
      assert.equal(await readout.getAttribute('datetime'),day);
      await action.click();
      await dialog.waitFor();
      return new Decimal(candles[index][4]).toFixed();
    }
    const close=async()=>{
      await dialog.getByRole('button',{name:'返回图表',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      await action.evaluate(node=>new Promise(resolve=>requestAnimationFrame(()=>resolve(node))));
      assert.ok(await action.evaluate(node=>document.activeElement===node));
    };
    const raw=await open(previousDay);
    const adjusted=new Decimal(raw).div(2).toDecimalPlaces(3).toFixed();
    const expected=values.baseline ? raw : adjusted;
    await page.waitForFunction(price=>document.querySelector('.rule-threshold')?.value===price,expected,{timeout:15000});
    assert.match(await dialog.locator('.chart-rule__basis').first().textContent(),/2026-07-02/);
    if (!values.baseline) {
      assert.equal(await dialog.locator('.chart-rule__basis strong').first().textContent(),raw);
      const info = dialog.locator('[data-share-basis=adjusted]');
      assert.match(await info.textContent(),/当前份额折算价/);
      assert.equal(await info.locator('strong').textContent(),adjusted);
      assert.ok(await info.getByRole('link',{name:'查看拆分依据'}).getAttribute('href'));
      const message=await info.boundingBox(), footer=await dialog.locator('.rule-form__actions').boundingBox();
      assert.ok(message && footer && message.y+message.height<=footer.y+1,JSON.stringify({width,message,footer}));
    }
    const reference = fund.quote.quality==='fresh' ? fund.quote.price : comparison?.price;
    const change = reference ? new Decimal(expected).cmp(reference) : 0;
    const expectedDirection = values.baseline ? (change>0?'涨至 ≥':'跌至 ≤') : change>0?'涨至 ≥':change<0?'跌至 ≤':null;
    if (expectedDirection) assert.equal(await directions.getByRole('button',{name:expectedDirection,exact:true}).getAttribute('aria-pressed'),'true');
    else assert.equal(await directions.getByRole('button',{pressed:true}).count(),0);
    if (!values.baseline && fund.quote.quality!=='fresh' && comparison) {
      assert.match(await dialog.locator('[data-chart-comparison=close]').textContent(),new RegExp(comparison.observedAt));
    }
    if (values.screenshots) await page.screenshot({path:join(values.screenshots,`etf-basis-${width}.png`),animations:'disabled'});
    await close();
    assert.equal(await readout.getAttribute('datetime'),previousDay);

    if (!values.baseline) {
      const postSplit=await open(splitDay);
      await page.waitForFunction(price=>document.querySelector('.rule-threshold')?.value===price,postSplit);
      assert.equal(await dialog.locator('[data-share-basis=adjusted]').count(),0);
      await close();
    }
    if (values.isolated && width===320) {
      const pending=Promise.withResolvers();
      const respond=Promise.withResolvers();
      await page.route('**/chart-price-basis?*',async route=>{pending.resolve();await respond.promise;await route.continue();},{times:1});
      await open(previousDay);
      await pending.promise;
      assert.equal(await input.inputValue(),'');
      await input.fill('0.5');
      await directions.getByRole('button',{name:'涨至 ≥',exact:true}).click();
      respond.resolve();
      await dialog.locator('[data-share-basis=adjusted]').waitFor();
      assert.equal(await input.inputValue(),'0.5');
      assert.equal(await directions.getByRole('button',{name:'涨至 ≥',exact:true}).getAttribute('aria-pressed'),'true');
      await close();
      await page.route('**/chart-price-basis?*',route=>route.fulfill({json:{status:'unavailable'}}),{times:1});
      await open(previousDay);
      await dialog.getByText('暂无法核对拆分，请填写当前每份的提醒价。',{exact:true}).waitFor();
      assert.equal(await input.inputValue(),'');
      assert.ok(await dialog.locator('button[type=submit], .rule-form__actions > .button--primary').isDisabled());
      if (fund.quote.quality!=='fresh') {
        await input.fill('1.35');
        assert.equal(await directions.getByRole('button',{pressed:true}).count(),0);
        assert.ok(await dialog.locator('.rule-form__actions > .button--primary').isDisabled());
        await directions.getByRole('button',{name:'涨至 ≥',exact:true}).click();
        assert.ok(await dialog.locator('.rule-form__actions > .button--primary').isEnabled());
      }
      await close();
    }
    if (values.isolated && width===390) {
      await open(previousDay);
      await page.waitForFunction(price=>document.querySelector('.rule-threshold')?.value===price,adjusted);
      for (const channel of await dialog.getByRole('checkbox').all()) {
        if (await channel.isChecked()) await channel.uncheck();
      }
      const posting=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/rules') && response.request().method()==='POST');
      const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/dashboard') && response.ok());
      await dialog.getByRole('button',{name:'保存，仅记录',exact:true}).click();
      const reply=await posting;
      assert.equal(reply.status(),201);
      const saved=await reply.json();
      assert.equal(saved.threshold,adjusted);
      assert.equal(saved.operator,expectedDirection==='涨至 ≥'?'above':'below');
      assert.deepEqual(saved.channelIds,[]);
      await dialog.waitFor({state:'hidden'});
      await (await refreshed).finished();
      await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='用选中收盘价设提醒');
      assert.equal(await readout.getAttribute('datetime'),previousDay);
    }
    assert.equal(writes.length,values.isolated && width===390 ? 1 : 0);
    console.log(JSON.stringify({width,height,raw,expected,direction:expectedDirection,comparison,sourceDay:previousDay,
      preservedPoint:true,writes:writes.length,mode:values.baseline?'baseline':values.isolated?'isolated':'live'}));
    await context.close();
  }
} finally {
  await browser.close();
}
