import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: { screenshots: { type: 'string' } } });
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.equal(url.hostname,'127.0.0.1','Lifecycle browser writes require an isolated test service');
assert.ok(process.env.API_TOKEN);
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const apiUrl = path=>new URL('api/v1/'+path,url);
const read = async path=>{
  const response=await fetch(apiUrl(path),{headers:{Authorization:`Bearer ${process.env.API_TOKEN}`},signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200);
  return response.json();
};
const auth=await fetch(apiUrl('auth/login'),{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(15000)});
assert.equal(auth.status,200);
const session=auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const dashboard=await read('dashboard?view=workspace');
const completed=dashboard.rules.find(rule=>rule.id==='qa-target-completed');
const paused=dashboard.rules.find(rule=>rule.id==='qa-target-paused');
assert.ok(completed && paused && !paused.enabled);
const original=dashboard.ruleStates.find(state=>state.id===completed.id);
assert.ok(original?.fired && original.sequence===1);
const receipt=(await read(`rules/${completed.id}/latest-trigger`)).event;
assert.ok(receipt);

const { chromium }=await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height] of [[1280,720],[390,844],[320,470]]) {
    const touch=width<640;
    const context=await browser.newContext({viewport:{width,height},isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),
      domain:url.hostname,path:new URL('api',url).pathname,httpOnly:true,sameSite:'Strict'}]);
    const page=await context.newPage();
    const writes=[];
    const refresh=Promise.withResolvers();
    let holdRefresh=false, rejectRearm=true;
    await page.route('**/api/v1/**',async route=>{
      const request=route.request(), path=new URL(request.url()).pathname;
      if (request.method()==='GET') {
        if (holdRefresh && path.endsWith('/dashboard')) await refresh.promise;
        return route.continue();
      }
      writes.push({method:request.method(),path});
      if (width===320 && request.method()==='POST' && path.endsWith(`/rules/${completed.id}/rearm`)) {
        if (rejectRearm) {
          rejectRearm=false;
          return route.fulfill({status:409,json:{message:'规则版本已变更，请重试。'}});
        }
        return route.continue();
      }
      if (width===320 && request.method()==='PATCH' && path.endsWith(`/rules/${paused.id}`)) return route.continue();
      return route.abort();
    });
    const capture = name=>values.screenshots && page.screenshot({path:join(values.screenshots,`target-lifecycle-${width}-${name}.png`),animations:'disabled'});
    const press = locator=>touch ? locator.tap() : locator.click();
    const waitForFocus = async locator=>page.waitForFunction(node=>node===document.activeElement,await locator.elementHandle());
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const market=page.locator('#asset-detail');
    const plot=market.locator('svg.market-chart__svg');
    const candle=market.locator('.market-chart__values time');
    const marker=plot.locator('.chart-target text');
    const launch=market.getByRole('button',{name:'图表目标价',exact:true});
    await plot.waitFor({timeout:20000});
    await plot.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await plot.evaluate(node=>node.blur());
    const pinned=await candle.getAttribute('datetime');
    const plotInstance=await plot.elementHandle();
    await press(launch);
    const picker=page.getByRole('dialog',{name:'图表目标价',exact:true});
    const status=picker.locator('.price-targets__status');
    const choice=rule=>picker.getByTitle(`${rule.operator==='above'?'≥':'≤'} ${rule.threshold} USDT`,{exact:true});
    const back=picker.getByRole('button',{name:'返回图表',exact:true});
    const rearm=picker.getByRole('button',{name:'重新监控',exact:true});
    const enable=picker.getByRole('button',{name:'启用提醒',exact:true});
    const recent=picker.getByRole('button',{name:/^查看最近触发/});
    const latest=page.getByRole('dialog',{name:receipt.title,exact:true});
    async function readReceipt() {
      const read=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith(`/rules/${completed.id}/latest-trigger`) && response.ok());
      await press(recent);
      assert.equal((await (await read).json()).event.id,receipt.id);
      await press(latest.getByRole('button',{name:'返回目标价',exact:true}));
      await waitForFocus(recent);
    }
    assert.equal(await status.textContent(),'监控中','A monitored target is preferred before explicit selection');
    await press(choice(paused));
    assert.equal(await status.textContent(),'已暂停');
    assert.match(await marker.textContent(),/已暂停/);
    assert.equal(await enable.count(),1);
    await press(choice(completed));
    assert.equal(await status.textContent(),'已触发');
    assert.match(await marker.textContent(),/已触发/);
    const action=await rearm.boundingBox();
    assert.ok(action && action.y>=0 && action.y+action.height<=height,JSON.stringify({width,height,action}));
    await capture('completed');
    await readReceipt();

    if (width===320) {
      await press(rearm);
      await picker.getByRole('alert').filter({hasText:'规则版本已变更，请重试。'}).waitFor();
      await waitForFocus(rearm);
      assert.equal(await status.textContent(),'已触发');
      holdRefresh=true;
      try {
        const saved=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith(`/rules/${completed.id}/rearm`) && response.ok());
        await press(rearm);
        const {state}=await (await saved).json();
        assert.equal(state.fired,false);
        assert.equal(state.sequence,1);
        assert.equal(state.lastObservedAt,original.lastObservedAt);
        await waitForFocus(status);
        assert.match(await status.textContent(),/^等待/);
        assert.equal(await status.getAttribute('data-target-id'),completed.id);
        assert.equal(await choice(completed).getAttribute('aria-pressed'),'true');
        assert.match(await marker.textContent(),/等待/);
        assert.equal(await picker.getByRole('alert').count(),0);
        assert.equal(await page.locator('.toast').count(),0);
        await capture('rearmed');
      } finally { refresh.resolve(); }
      await readReceipt();
      await press(choice(paused));
      await press(enable);
      await waitForFocus(status);
      assert.match(await status.textContent(),/^等待/);
      assert.equal(await status.getAttribute('data-target-id'),paused.id);
      assert.equal(await choice(paused).getAttribute('aria-pressed'),'true');
      assert.deepEqual(writes.map(item=>item.method),['POST','POST','PATCH']);
    } else assert.deepEqual(writes,[]);
    await press(back);
    await waitForFocus(launch);
    assert.equal(await candle.getAttribute('datetime'),pinned);
    assert.ok(await plot.evaluate((node,base)=>node===base,plotInstance));
    console.log(JSON.stringify({width,height,pinned,receiptRetained:true,rearmed:width===320,enabled:width===320,writes:writes.length}));
    await context.close();
  }
} finally { await browser.close(); }
