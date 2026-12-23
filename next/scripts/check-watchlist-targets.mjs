import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {liveAppUrl} from './live-url.ts';

const {values} = parseArgs({options:{screenshots:{type:'string'}}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const login = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000),
});
assert.equal(login.status,200);
const session = login.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  let verifiedTargets = 0;
  for (const [width,height] of [[1280,720],[390,844]]) {
    const phone = width<640;
    const context = await browser.newContext({viewport:{width,height},hasTouch:phone,isMobile:phone,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    await context.addInitScript(theme=>localStorage.setItem('finance-theme',theme),phone?'midnight':'paper');
    const page = await context.newPage();
    const errors = [];
    const writes = [];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(request.method()!=='GET' && new URL(request.url()).pathname.includes('/api/')) writes.push(request.method());});
    const incoming = page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/dashboard') && response.ok());
    await page.goto(url.href+'#asset-board',{waitUntil:'commit',timeout:20000});
    const snapshot = await (await incoming).json();
    const chart = page.locator('#asset-detail .market-chart__svg');
    const checked = [];
    for (const symbol of ['BINANCE:BTCUSDT','SSE:000905']) {
      const position = snapshot.positions.find(item=>item.instrument.symbol===symbol);
      assert.ok(position);
      const card = page.locator('.asset-card').filter({has:page.getByText(symbol,{exact:true})});
      await card.click();
      await chart.waitFor({timeout:20000});
      const badge = card.locator('.asset-card__reminder');
      const threshold = await badge.getAttribute('data-target-threshold');
      if (!threshold) {
        assert.notEqual(position.quote?.quality,'fresh',`expected a target from the verified ${symbol} quote`);
        assert.equal(await badge.getAttribute('data-monitor-state'),'waiting');
        checked.push({symbol,status:'waiting'});
        continue;
      }

      assert.equal(position.quote.quality,'fresh');
      const price = Number(position.quote.price);
      const ranked = snapshot.rules.filter(rule=>rule.positionId===position.id && rule.metric==='price' && rule.enabled)
        .filter(rule=>rule.operator==='above'?price<Number(rule.threshold):price>Number(rule.threshold))
        .sort((a,b)=>Math.abs(Number(a.threshold)-price)-Math.abs(Number(b.threshold)-price));
      assert.equal(threshold,ranked[0].threshold);
      const distance = (Math.abs(Number(threshold)-price)/price*100).toFixed(2)+'%';
      assert.match(await badge.innerText(),/距[≤≥]/);
      assert.ok((await badge.getAttribute('title')).includes(distance));
      const marker = chart.locator('.chart-target text');
      await marker.waitFor();
      const markerText = (await marker.textContent()).replaceAll(',','');
      assert.match(markerText,new RegExp('目标 '+(ranked[0].operator==='above'?'≥':'≤')+' '+threshold+'(?:[.\\s]|$)'));
      const badgeVisible = await badge.evaluate(node=>{
        const card = node.closest('.asset-card').getBoundingClientRect(), badge = node.getBoundingClientRect();
        return badge.left >= card.left && badge.right <= card.right;
      });
      assert.ok(badgeVisible);
      if (values.screenshots) await page.screenshot({path:join(values.screenshots,`watchlist-${width}-${symbol.split(':')[1]}.png`),animations:'disabled'});
      checked.push({symbol,price,threshold,distance});
      verifiedTargets++;
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,[]);
    console.log(JSON.stringify({width,height,checked,writes:writes.length}));
    await context.close();
  }
  assert.ok(verifiedTargets>=2,'Verify live nearest thresholds on both screen sizes');
} finally {
  await browser.close();
}
