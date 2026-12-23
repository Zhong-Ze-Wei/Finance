import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {liveAppUrl} from './live-url.ts';

const {values} = parseArgs({options:{screenshots:{type:'string'},retry:{type:'boolean'},periods:{type:'boolean'}}});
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
  for (const [width,height,symbol] of [[1280,720,'BINANCE:BTCUSDT'],[390,844,'SSE:512480'],[320,470,'BINANCE:BTCUSDT']]) {
    const touch = width<640;
    const context = await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    await context.addInitScript(theme=>localStorage.setItem('finance-theme',theme),touch?'midnight':'paper');
    const page = await context.newPage();
    const errors=[],writes=[];
    const olderEndpoint = url=>url.pathname.endsWith('/bars/older');
    let reads=0;
    page.on('request',request=>{
      const location = new URL(request.url());
      if (olderEndpoint(location)) reads++;
      if (location.pathname.includes('/api/') && request.method()!=='GET') writes.push(location.pathname);
    });
    page.on('pageerror',error=>errors.push(error.message));
    async function pressVisible(locator) {
      const box = await locator.boundingBox();
      assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height,JSON.stringify(box));
      const x=box.x+box.width/2, y=box.y+box.height/2;
      if (touch) await page.touchscreen.tap(x,y);
      else await page.mouse.click(x,y);
      return box;
    }
    async function capture(name) {
      if (values.screenshots) await page.screenshot({path:join(values.screenshots,`chart-history-${width}-${name}.png`),animations:'disabled'});
    }
    const waitForOlder = () => page.waitForResponse(response=>olderEndpoint(new URL(response.url())),{timeout:20000});
    await page.goto(url.href+'#asset-board',{waitUntil:'commit',timeout:20000});
    const card=page.locator('.asset-card').filter({has:page.getByText(symbol,{exact:true})});
    if (touch) await card.tap(); else await card.click();
    const pane=page.locator('#asset-detail');
    const chart=pane.locator('svg.market-chart__svg');
    const readout=pane.locator('.market-chart__values time');
    const toolbar=pane.locator('.market-chart__toolbar');
    const options=pane.getByRole('button',{name:/^图表选项，当前区间/});
    const dialog=page.getByRole('dialog',{name:'图表选项',exact:true});
    const range=(touch ? dialog : toolbar).getByRole('group',{name:'图表区间'});
    async function openOptions() {
      if (!touch) return;
      await pressVisible(options);
      await dialog.waitFor();
      assert.equal(await options.getAttribute('aria-expanded'),'true');
    }
    async function closeOptions() {
      if (!touch) return;
      const scroll=await page.evaluate(()=>scrollY);
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await options.evaluate(node=>new Promise(resolve=>requestAnimationFrame(()=>resolve(node))));
      assert.equal(await options.getAttribute('aria-expanded'),'false');
      assert.ok(await options.evaluate(node=>document.activeElement===node));
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scroll)<5);
    }
    async function chooseRange(name) {
      await openOptions();
      const choice=range.getByRole('button',{name,exact:true});
      await pressVisible(choice);
      assert.equal(await choice.getAttribute('aria-pressed'),'true');
      await closeOptions();
    }
    const earlier=pane.getByRole('button',{name:'加载更早日线',exact:true});
    const latest=pane.getByRole('button',{name:'回到最新',exact:true});
    await chart.waitFor({timeout:20000});
    await page.locator('[data-chart-preview="true"]').waitFor({state:'hidden',timeout:20000});
    assert.ok(await toolbar.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    if (touch) {
      const controls=toolbar.getByRole('group',{name:'K线周期'}).getByRole('button');
      assert.ok(await controls.count()>1);
      for (const control of await controls.all()) {
        const box=await control.boundingBox();
        assert.ok(box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=height && box.height>=44,JSON.stringify(box));
      }
      await openOptions();
      const shapes=dialog.getByRole('group',{name:'图表形态'});
      await pressVisible(shapes.getByRole('button',{name:'走势',exact:true}));
      assert.equal(await pane.locator('.market-chart__values').getAttribute('data-mode'),'line');
      await pressVisible(shapes.getByRole('button',{name:'K线',exact:true}));
      assert.equal(await pane.locator('.market-chart__values').getAttribute('data-mode'),'candle');
      await capture('options');
      await closeOptions();
      assert.equal(await page.evaluate(()=>scrollY),0);
    }
    const initial=await chart.elementHandle();
    const rightDate=await chart.locator(':scope > text.market-chart__axis').last().textContent();
    await chart.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('Home');
    const selected=await readout.getAttribute('datetime');
    await chart.evaluate(node=>node.blur());
    assert.notEqual(selected,rightDate);
    await latest.waitFor();
    const beforeBox=await earlier.boundingBox();

    if (values.retry && !touch) {
      const responseReady=Promise.withResolvers();
      await page.route(olderEndpoint,async route=>{
        await responseReady.promise;
        await route.fulfill({status:503,json:{message:'历史行情暂时不可用'}});
      },{times:1});
      await pressVisible(earlier);
      const loading=pane.getByRole('button',{name:'正在加载更早日线',exact:true});
      await loading.waitFor();
      assert.ok(await loading.isDisabled());
      responseReady.resolve();
      const notice=pane.getByRole('alert').filter({hasText:'历史行情暂时不可用'});
      await notice.waitFor();
      const noticeBox=await notice.boundingBox();
      assert.ok(noticeBox.y>=0 && noticeBox.y+noticeBox.height<=height);
      assert.equal(await readout.getAttribute('datetime'),selected);
      assert.equal(await page.evaluate(()=>scrollY),0);
      await capture('retry');
    }
    const [response]=await Promise.all([waitForOlder(),pressVisible(values.retry&&!touch
      ? pane.getByRole('button',{name:'重试加载更早日线',exact:true}) : earlier)]);
    assert.equal(response.status(),200);
    const {bars,exhausted}=await response.json();
    assert.ok(bars.length);
    const first=bars[0].sessionDate;
    if (exhausted) {
      const boundary=pane.getByRole('button',{name:'已达当前数据范围',exact:true});
      assert.ok(await boundary.isDisabled());
      await pressVisible(boundary);
    } else await earlier.waitFor();
    assert.equal(await readout.getAttribute('datetime'),selected);
    assert.equal(await page.evaluate(()=>scrollY),0);
    await capture('overview');
    if (width===320) {
      const values=pane.locator('.market-chart__values');
      const strip=await values.boundingBox(), close=await values.locator('.market-chart__value-close').boundingBox();
      assert.ok(close.x+close.width<=strip.x+strip.width+1,JSON.stringify({strip,close}));
      await pressVisible(latest);
      await latest.waitFor({state:'hidden'});
      assert.equal(await readout.getAttribute('datetime'),rightDate);
      assert.equal(await page.evaluate(()=>scrollY),0);
    }

    await chooseRange('全部');
    await page.waitForFunction(date=>document.querySelector('#asset-detail svg.market-chart__svg > text.market-chart__axis')?.textContent===date,first);
    await chart.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('Home');
    for (let step=0;step<12;step++) await page.keyboard.press('ArrowRight');
    const fixed=await readout.getAttribute('datetime');
    assert.equal(fixed,bars[12].sessionDate);
    await chart.evaluate(node=>node.blur());
    await chooseRange('1个月');
    assert.equal(await readout.getAttribute('datetime'),fixed);

    await pressVisible(page.getByRole('button',{name:'新闻与问答',exact:true}));
    await page.waitForFunction(()=>{
      const pane=document.querySelector('#asset-detail');
      return pane?.dataset.marketPage==='research' && Math.abs(pane.getBoundingClientRect().top-8)<3;
    });
    const pinned=pane.locator('.research-question__anchor time');
    await pinned.waitFor({timeout:20000});
    assert.equal(await pinned.getAttribute('datetime'),fixed);
    await capture('research');
    const scroll=await page.evaluate(()=>scrollY);
    await pressVisible(latest);
    await latest.waitFor({state:'hidden'});
    await pinned.waitFor({state:'hidden'});
    assert.equal(await readout.getAttribute('datetime'),rightDate);
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scroll)<5);
    assert.ok(await chart.evaluate((node,previous)=>node===previous,initial));
    assert.ok(await chart.evaluate(node=>document.activeElement===node));
    await openOptions();
    assert.equal(await range.getByRole('button',{name:'1个月',exact:true}).getAttribute('aria-pressed'),'true');
    await closeOptions();
    if (touch && values.periods) {
      const period=pane.getByRole('group',{name:'K线周期'}).getByRole('button',{name:'15分钟',exact:true});
      const [response]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).searchParams.get('interval')==='15m',{timeout:20000}),
        pressVisible(period),
      ]);
      assert.equal(response.status(),200);
      await chart.waitFor();
      await openOptions();
      assert.deepEqual(await range.getByRole('button').allTextContents(),['1天','1周','全部']);
      await closeOptions();
      await pressVisible(pane.getByRole('group',{name:'K线周期'}).getByRole('button',{name:'日线',exact:true}));
      await chart.waitFor();
      assert.equal(await readout.getAttribute('datetime'),rightDate);
      assert.match(await options.getAttribute('aria-label'),/1个月$/);
      assert.equal(await pane.getAttribute('data-market-page'),'research');
    }
    assert.equal(reads,values.retry&&!touch?2:1);
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    console.log(JSON.stringify({width,height,symbol,olderEntryY:Math.round(beforeBox.y),fixed,rightDate,first,bars:bars.length,exhausted,reads,writes:writes.length}));
    await context.close();
  }
} finally {
  await browser.close();
}
