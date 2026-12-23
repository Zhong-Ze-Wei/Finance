import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{baseline:{type:'boolean'},isolated:{type:'boolean'},screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.isolated) assert.equal(url.hostname,'127.0.0.1','Writing is limited to an isolated server');
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const api = relative=>new URL('api/v1/'+relative,url);
const token = {Authorization:'Bearer '+process.env.API_TOKEN};
const signIn = await fetch(api('auth/login'),{
  method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(25000),
  body:JSON.stringify({password:process.env.API_TOKEN}),
});
assert.equal(signIn.status,200);
const cookie = signIn.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
const read = async(relative,init={})=>{
  const response = await fetch(api(relative),{...init,headers:token,signal:AbortSignal.timeout(25000)});
  assert.ok(response.ok);
  return response.json();
};
const {positions,board} = await read('dashboard?view=workspace');
const btc = positions.find(position=>position.instrument.symbol==='BINANCE:BTCUSDT');
const etf = positions.find(position=>position.instrument.symbol==='SSE:512480');
const eth = positions.find(position=>position.instrument.symbol==='BINANCE:ETHUSDT');
assert.ok(btc?.quote && etf?.quote && eth?.quote && !board.hiddenIds.includes(btc.id));
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
const pathEnds = suffix=>location=>location.pathname.endsWith(suffix);

try {
  for (const [width,height,fromBoard,source] of [[1440,900,true,etf],[320,470,false,etf],[390,844,false,eth]]) {
    const mobile = width<640;
    const context = await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce',serviceWorkers:'block'});
    await context.addCookies([{
      name:'observer_session',value:cookie.split(';')[0].slice('observer_session='.length),
      domain:url.hostname,path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict',
    }]);
    await context.addInitScript(id=>localStorage.setItem('observer-selected-asset',id),btc.id);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    let saved;
    const holdDashboard = Promise.withResolvers();
    await page.route(pathEnds('/instruments/search'),route=>route.fulfill({json:{
      candidates:[{...source.instrument,quote:source.quote}],method:'direct',
    }}));
    await page.route(pathEnds('/positions'),async route=>{
      if (route.request().method()!=='POST') return route.continue();
      const {instrument,holdingEnabled,thesis} = route.request().postDataJSON();
      assert.equal(instrument.id,source.instrument.id);
      assert.equal(holdingEnabled,false);
      assert.equal(thesis,'用于核对添加资产返回位置');
      if (values.isolated) {
        const response = await route.fetch();
        assert.equal(response.status(),201);
        saved = await response.json();
        await route.fulfill({response});
      } else {
        saved = {...source,id:'browser-replay-added-position',version:1,thesis,holdingEnabled:false};
        await route.fulfill({status:201,json:saved});
      }
    });
    await page.route(pathEnds('/dashboard'),async route=>{
      const added = saved;
      if (!added) return route.continue();
      await holdDashboard.promise;
      const response = await route.fetch();
      if (values.isolated) return route.fulfill({response});
      const dashboard = await response.json();
      const newPosition = {...source,...added,instrument:source.instrument,quote:source.quote};
      await route.fulfill({json:{...dashboard,
        positions:[...dashboard.positions,newPosition],
        board:{...dashboard.board,order:[...dashboard.board.order,added.id]},
      }});
    });
    if (!values.isolated) await page.route(location=>location.pathname.includes('/browser-replay-added-position/bars'),route=>{
      const target = new URL(route.request().url());
      target.pathname = target.pathname.replace('/browser-replay-added-position/',`/${encodeURIComponent(source.id)}/`);
      return route.continue({url:target.href});
    });
    try {
      await page.goto(new URL('?view=home#asset-board',url).href,{waitUntil:'commit',timeout:25000});
      const rail = page.locator('#watchlist-cards');
      const card = id=>rail.locator(`[data-layout-id="${id}"]`);
      const chart = page.locator('#asset-detail svg.market-chart__svg');
      const filters = page.getByRole('group',{name:'主页资产分类'});
      const compact = page.getByRole('button',{name:/^筛选关注，当前/});
      await chart.waitFor({timeout:25000});
      const themeCategory = source===eth ? '全部' : '加密货币';
      if (themeCategory!=='全部') {
        if (await compact.isVisible()) await compact.click();
        await filters.getByRole('button',{name:/^加密货币/}).click();
      }
      await card(btc.id).evaluate(button=>button.click());
      await chart.waitFor({timeout:25000});
      await chart.evaluate(node=>node.focus({preventScroll:true}));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const dateReadout = page.locator('#asset-detail .market-chart__values time');
      const date = await dateReadout.getAttribute('datetime');
      const priorChart = await chart.elementHandle();
      assert.ok(date && await card(btc.id).getAttribute('aria-pressed')==='true');
      if (source===eth) await rail.evaluate(node=>node.scrollTo({left:node.scrollWidth,behavior:'instant'}));
      const railBefore = await rail.evaluate(node=>node.scrollLeft);
      if (source===eth) assert.ok(railBefore>20,'The horizontal rail starts away from the selected card');
      const managerButton = page.getByRole('button',{name:'管理卡片',exact:true});
      const manager = page.getByRole('dialog',{name:'管理卡片',exact:true});
      if (fromBoard) {
        await managerButton.click();
        await manager.getByRole('searchbox',{name:'查找已有资产'}).fill('BTC');
      }
      const origin = (fromBoard?manager:page.getByRole('region',{name:'关注的资产'})).getByRole('button',{name:'添加资产',exact:true});
      await origin.click();
      const form = page.getByRole('dialog',{name:'添加资产',exact:true});
      await form.getByPlaceholder('例如：白酒第一股、微信母公司').fill(source.instrument.symbol);
      await form.getByRole('button',{name:'智能查找',exact:true}).click();
      await form.locator('.candidate').click();
      await form.getByPlaceholder('为什么关注它？哪些变化值得留意？').fill('用于核对添加资产返回位置');
      const update = page.waitForResponse(reply=>pathEnds('/dashboard')(new URL(reply.url())) && Boolean(saved));
      await form.getByRole('button',{name:'确认添加',exact:true}).click();
      await form.waitFor({state:'hidden'});
      if (!values.baseline) await page.waitForFunction(node=>node===document.activeElement,await origin.elementHandle());
      holdDashboard.resolve();
      await update;

      if (values.baseline) {
        await page.locator(`#watchlist-cards [data-layout-id="${saved.id}"][aria-pressed="true"]`).waitFor({state:'attached'});
        assert.equal(await chart.evaluate((node,prior)=>node===prior,priorChart),false);
        console.log(JSON.stringify({width,fromBoard,forcedAll:themeCategory!=='全部',replacedChart:true}));
        continue;
      }
      if (await compact.isVisible()) assert.match(await compact.getAttribute('aria-label'),new RegExp('当前 '+themeCategory));
      else assert.equal(await filters.getByRole('button',{name:new RegExp('^'+themeCategory)}).getAttribute('aria-pressed'),'true');
      assert.equal(await card(btc.id).getAttribute('aria-pressed'),'true');
      assert.ok(await chart.evaluate((node,prior)=>node===prior,priorChart));
      assert.equal(await dateReadout.getAttribute('datetime'),date);
      assert.ok(Math.abs((await rail.evaluate(node=>node.scrollLeft))-railBefore)<=2);
      if (fromBoard) {
        const notice = manager.locator('.board-manager__footer').getByText(`已添加 ${source.instrument.name} · ETF`,{exact:true});
        await notice.waitFor();
        assert.equal(await manager.getByRole('searchbox',{name:'查找已有资产'}).inputValue(),'BTC');
        assert.equal(await manager.getByRole('group',{name:'管理卡片分类'}).getByRole('button',{name:/^加密货币/}).getAttribute('aria-pressed'),'true');
        if (values.screenshots) await page.screenshot({path:join(values.screenshots,`added-${width}.png`)});
        await page.keyboard.press('Escape');
        await page.waitForFunction(node=>node===document.activeElement,await managerButton.elementHandle());
        assert.ok(await chart.evaluate((node,prior)=>node===prior,priorChart));
      } else {
        const view = page.getByRole('button',{name:'查看图表',exact:true});
        await view.waitFor();
        const toast = page.locator('.toast--asset');
        const box = await toast.boundingBox();
        assert.ok(box.x>=0 && box.x+box.width<=width && box.height<=84,JSON.stringify(box));
        if (values.screenshots) await page.screenshot({path:join(values.screenshots,`added-${width}.png`)});
        await view.click();
        await card(saved.id).waitFor();
        await page.waitForFunction(node=>node===document.activeElement,await card(saved.id).elementHandle());
        assert.equal(await card(saved.id).getAttribute('aria-pressed'),'true');
        assert.equal(await chart.evaluate((node,prior)=>node===prior,priorChart),false);
        await chart.waitFor();
      }
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({width,fromBoard,categoryPreserved:true,sameChartAndDate:true,railBefore,
        restoredFocus:true,openedNewChart:!fromBoard,serverWrite:Boolean(values.isolated)}));
    } finally {
      holdDashboard.resolve();
      await context.close();
      if (saved && values.isolated) await read(`positions/${encodeURIComponent(saved.id)}?version=${saved.version}`,{method:'DELETE'});
    }
  }
} finally {
  await browser.close();
}
