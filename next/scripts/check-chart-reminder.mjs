import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';
import { Decimal } from 'decimal.js';
// Read-only browser acceptance using real chart data and an already configured channel.
const { values } = parseArgs({ options: { screenshots: { type: 'string' }, symbol: { type: 'string' } } });
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
if (values.screenshots) await mkdir(values.screenshots, { recursive: true });
const auth=await fetch(new URL('api/v1/auth/login',url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN})});
assert.equal(auth.status,200);
const cookieHeader=auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookieHeader, 'The login endpoint must issue a session');
const cookie=cookieHeader.split(';')[0].slice('observer_session='.length);
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try{
 for(const [width,height] of [[1280,720],[1440,900],[1440,520],[390,844],[320,760],[320,470]]){
  const mobile=width<600;
  const ctx=await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
  await ctx.addCookies([{name:'observer_session',value:cookie,domain:url.hostname,path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
  const page=await ctx.newPage();
  const requests=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>requests.push({url:new URL(request.url()),method:request.method()}));
  await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
  const chart=page.locator('.market-chart__svg').first();
  const action=page.getByRole('button',{name:'用选中收盘价设提醒'});
  await chart.waitFor({timeout:20000});
  if (values.symbol || mobile || height === 520) {
    const cards = page.locator('.asset-card');
    const card = values.symbol ? cards.filter({ has: page.getByText(values.symbol, { exact: true }) }).first() : cards.first();
    await card.click();
    await page.locator('.asset-workspace__chart:not([data-chart-preview]) .market-chart__svg').waitFor({timeout:20000});
  }
  await page.waitForFunction(()=>document.querySelector('.market-chart__svg')?.viewBox.baseVal.width===document.querySelector('.market-chart')?.getBoundingClientRect().width);
  await chart.scrollIntoViewIfNeeded();
  const box=await chart.boundingBox(), sampleX=box.x+box.width*.42, sampleY=box.y+box.height*.31;
  if(!mobile){
    await page.mouse.move(sampleX,sampleY);
    assert.equal(await action.count(),0,'hover does not open or offer a fixed-point action');
  }
  if(mobile)await page.touchscreen.tap(sampleX,sampleY);
  else await page.mouse.click(sampleX,sampleY);
  await action.waitFor();
  assert.equal(await action.count(),1);
  const actionBox=await action.boundingBox(), pinnedBox=await chart.boundingBox();
  assert.ok(Math.abs(pinnedBox.y-box.y)<1 && Math.abs(pinnedBox.height-box.height)<1,'pinning preserves the plot');
  assert.ok(actionBox.y>=0&&actionBox.y+actionBox.height<=height);
  if(mobile)assert.ok(actionBox.height>=44);
  const readout=page.locator('.market-chart__values time');
  const date=await readout.getAttribute('datetime');
  const coords=await chart.locator(':scope > text.market-chart__axis').allTextContents();
  const position=await page.locator('.asset-card[aria-pressed=true]').getAttribute('data-layout-id');
  const raw=await page.evaluate(async ({date,position})=>{
    const response=await fetch('api/v1/positions/'+encodeURIComponent(position)+'/bars?view=chart&technical=defer');
    const {candles}=await response.json();
    return candles.find(row=>(row[5]??row[0].slice(0,10))===date)?.[4];
  },{date,position});
  assert.ok(raw);
  await action.click();
  const modal=page.getByRole('dialog',{name:'设置提醒'});
  await modal.waitFor();
  const directions=modal.getByRole('group',{name:'价格触发方向'});
  const short=height<=620;
  const summary=modal.getByRole('button',{name:/^通知方式，/});
  const destinations=page.getByRole('dialog',{name:'通知方式',exact:true});
  const channels=(short ? destinations : modal).getByRole('group',{name:'通知方式',exact:true});
  const threshold=modal.locator('.rule-threshold');
  await page.waitForFunction(price=>document.querySelector('.rule-threshold')?.value===price,new Decimal(raw).toFixed(),{timeout:15000});
  assert.equal(await threshold.inputValue(),new Decimal(raw).toFixed());
  assert.match(await modal.locator('.chart-rule__basis').innerText(),new RegExp(date));
  assert.equal(await directions.getByRole('button').count(),2);
  assert.ok(!requests.some(r=>/\/(?:ChannelForm|Records)-[^/]+\.js/.test(r.url.pathname)),'large nested chunks are deferred');
  const body=await modal.locator('.modal__body').evaluate(node=>({view:node.clientHeight,content:node.scrollHeight}));
  const bounds=await modal.locator('.modal__body').boundingBox(), destination=await (short ? summary : channels).boundingBox();
  assert.ok(destination && destination.y>=bounds.y&&destination.y+destination.height<=bounds.y+bounds.height,JSON.stringify({width,destination,bounds}));
  const firstActions=await modal.locator('.rule-form__actions').boundingBox();
  assert.ok(firstActions.y>=0&&firstActions.y+firstActions.height<=height+1);
  if (!short) assert.ok(destination.y+destination.height<=firstActions.y+1,'notification selection is above the save controls');
  assert.ok(await modal.getByRole('button',{name:'开启提醒',exact:true}).isVisible());

  async function openDelivery() {
    if (!short) return;
    const box=await summary.boundingBox();
    assert.ok(box && box.y>=0 && box.y+box.height<=height);
    if (mobile) await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
    else await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await destinations.waitFor();
    assert.equal(await page.getByRole('dialog').count(),1);
  }
  async function closeDelivery() {
    if (!short) return;
    await destinations.getByRole('button',{name:'返回提醒草稿',exact:true}).click();
    await modal.waitFor();
    await page.waitForFunction(node=>document.activeElement===node,await summary.elementHandle());
  }
  if (short && values.screenshots) await page.screenshot({path:join(values.screenshots,`quick-rule-${width}-${height}-destination.png`),animations:'disabled'});
  await openDelivery();
  const boxes=await channels.getByRole('checkbox').all();
  assert.ok(boxes.length);
  const initial=await Promise.all(boxes.map(box=>box.isChecked()));
  for (const box of boxes) if (await box.isChecked()) await box.uncheck();
  const preview=channels.getByRole('checkbox',{name:/仅预览/}).first();
  const canPreview=await preview.count()>0;
  if (canPreview) {
    await preview.check();
    await closeDelivery();
    await modal.getByRole('button',{name:'保存，仅预览',exact:true}).waitFor();
    if (short) assert.match(await summary.textContent(),/仅预览/);
    await openDelivery();
    await preview.uncheck();
  }
  await closeDelivery();
  await modal.getByRole('button',{name:'保存，仅记录',exact:true}).waitFor();
  if (short) assert.match(await summary.textContent(),/仅记录/);
  if(width===390 || width===320){
    await openDelivery();
    for (const [index,box] of boxes.entries()) if(initial[index]) await box.check();
    if (values.screenshots && !short) await page.screenshot({path:join(values.screenshots, `quick-rule-${width}.png`),animations:'disabled'});
    await (short ? destinations : modal).getByRole('button',{name:'添加渠道',exact:true}).click();
    const nested=page.getByRole('button',{name:short?'返回通知方式':'返回提醒草稿',exact:true});
    await nested.waitFor();
    assert.equal(await page.getByRole('dialog').count(),1);
    await nested.click();
    await (short ? destinations : modal).waitFor();
    assert.deepEqual(await Promise.all(boxes.map(box=>box.isChecked())),initial);
    await closeDelivery();
    assert.equal(await threshold.inputValue(),new Decimal(raw).toFixed());
  }

  if(mobile) await modal.getByRole('button',{name:'返回图表',exact:true}).click();
  else await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='用选中收盘价设提醒');
  assert.equal(await readout.getAttribute('datetime'),date);
  assert.deepEqual(await chart.locator(':scope > text.market-chart__axis').allTextContents(),coords);
  assert.deepEqual(errors,[]);
  const writes=requests.filter(r=>r.method!=='GET'&&r.url.pathname.includes('/api/')).length;
  assert.equal(writes,0,'opening and closing the reminder must be read only');
  console.log(JSON.stringify({width,height,actionGapFromDate:Math.round(actionBox.y-(await readout.boundingBox()).y),actionHeight:Math.round(actionBox.height),formVisibleHeight:body.view,formContentHeight:body.content,notificationsVisible:true,stickyDestination:short,canPreview,plotStable:true,precision:true,focusReturned:true,writes}));
  await ctx.close();
 }
}finally{await browser.close();}
