import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{baseline:{type:'boolean'},controlled:{type:'boolean'},width:{type:'string',default:'390'}}});
const width = Number(values.width);
assert.ok(width===390 || width===1440);
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
const login = await fetch(new URL('api/v1/auth/login',url),{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),
  signal:AbortSignal.timeout(20000),
});
assert.equal(login.status,200);
const cookie = login.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
const context = await browser.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,isMobile:width===390});
await context.addCookies([{name:'observer_session',value:cookie.split(';')[0].slice('observer_session='.length),domain:url.hostname,
  path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
const alias = new URL('?view=home',url);
const marker = 'x-finance-shell-browser-probe';

async function waitForShell(page, fresh = false) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(async ({header,fresh})=>{
      const cache = await caches.open(`finance-public-shell:${location.pathname}`);
      const stored = await cache.match(location.origin + location.pathname);
      const keys = await cache.keys();
      return Boolean(navigator.serviceWorker.controller && stored && keys.length>=4 && (!fresh || !stored.headers.has(header)));
    },{header:marker,fresh});
    if (ready) return;
    await delay(100);
  }
  assert.fail('The complete public shell did not become ready');
}

async function markCachedCopy(page, damaged = false) {
  return page.evaluate(async ({header,damaged})=>{
    const address = location.origin + location.pathname;
    const cache = await caches.open(`finance-public-shell:${location.pathname}`);
    const cached = await cache.match(address);
    const headers = new Headers(cached.headers);
    headers.set(header, damaged ? 'incomplete' : 'complete');
    headers.delete('content-encoding');
    headers.delete('content-length');
    let html = await cached.text();
    if (damaged) html = html.replace(/\/assets\/index-[\w-]{8}\.js/, '/assets/index-aaaaaaaa.js');
    await cache.put(address,new Response(html,{headers}));
  },{header:marker,damaged});
}

async function chart(page) {
  if(!new URL(page.url()).hash && !values.baseline){
    await page.locator('.ph').waitFor({timeout:20000});
    await page.locator('a[href="#asset-board"]').first().click();
  }
  await page.locator('#asset-detail svg.market-chart__svg').waitFor({timeout:20000});
}

async function openPage() {
  const page = await context.newPage();
  if (values.controlled) {
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions',{offline:false,latency:110,downloadThroughput:240000,uploadThroughput:120000});
    await session.send('Emulation.setCPUThrottlingRate',{rate:3});
  }
  return page;
}

try {
  const first = await openPage();
  const cold = await first.goto(url.href,{waitUntil:'commit',timeout:20000});
  assert.equal(cold.fromServiceWorker(),false);
  await chart(first);
  await waitForShell(first);
  await markCachedCopy(first);
  await first.close();

  const reopened = await openPage();
  const baseVisit = await reopened.goto(url.href,{waitUntil:'commit',timeout:20000});
  await chart(reopened);
  assert.equal(baseVisit.headers()[marker],'complete');
  const aliasVisit = await reopened.goto(alias.href,{waitUntil:'commit',timeout:20000});
  await chart(reopened);
  const aliasTiming = await reopened.evaluate(()=>({
    documentMs:Math.round(performance.getEntriesByType('navigation')[0].responseEnd),
    chartMs:Math.round(performance.now()),
  }));
  assert.equal(new URL(reopened.url()).search,'?view=home');
  assert.equal(aliasVisit.headers()[marker],values.baseline ? undefined : 'complete');
  if (!values.baseline) {
    const reload = await reopened.reload({waitUntil:'commit',timeout:20000});
    assert.equal(reload.headers()[marker],undefined);
    await chart(reopened);
    await waitForShell(reopened,true);
  }
  const other = await reopened.goto(new URL('?view=home&probe=network',url).href,{waitUntil:'commit',timeout:20000});
  assert.equal(other.headers()[marker],undefined);
  await chart(reopened);

  await markCachedCopy(reopened,true);
  const repaired = await reopened.goto(url.href,{waitUntil:'commit',timeout:20000});
  assert.equal(repaired.headers()[marker],values.baseline ? 'incomplete' : undefined);
  if (!values.baseline) {
    await chart(reopened);
    await waitForShell(reopened,true);
    await markCachedCopy(reopened);
    await context.clearCookies();
    const denied = reopened.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/dashboard'),{timeout:20000});
    const signedOut = await reopened.goto(alias.href,{waitUntil:'commit',timeout:20000});
    assert.equal(signedOut.headers()[marker],'complete');
    const response = await denied;
    assert.equal(response.status(),401);
    assert.equal(response.fromServiceWorker(),false);
    await reopened.locator('input[type=password]').waitFor();
    assert.equal(await reopened.locator('.asset-card, .market-chart__svg').count(),0);
  }
  console.log(JSON.stringify({width,aliasTiming,coldNetwork:!cold.fromServiceWorker(),rootCached:baseVisit.headers()[marker]==='complete',
    aliasCached:aliasVisit.headers()[marker]==='complete',otherQueryOnline:!other.headers()[marker],
    incompleteServed:repaired.headers()[marker]==='incomplete',onlineSessionChecked:!values.baseline}));
} finally {
  await browser.close();
}
