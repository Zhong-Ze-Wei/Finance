import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: {
  mode: { type: 'string', default: 'fixture' },
  receipt: { type: 'string' },
  screenshots: { type: 'string' },
  online: { type: 'boolean', default: false },
} });
const root = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
const mode = values.mode, live = mode === 'live', before = mode === 'before';
assert.ok(['fixture', 'live', 'before'].includes(mode));
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (live || before) assert.ok(values.receipt, 'Set --receipt for live or before mode');
if (before) assert.ok(existsSync(values.receipt), 'Capture the response before replaying it');
if (mode === 'fixture') assert.ok(['127.0.0.1', 'localhost'].includes(root.hostname), 'Fixture mode requires an isolated local instance');
if (values.screenshots) mkdirSync(values.screenshots, { recursive: true });
const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const apiUrl=path=>new URL('api/v1'+path,root);
const signIn=await fetch(apiUrl('/auth/login'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(25000)});
assert.equal(signIn.status,200);
const cookie=signIn.headers.getSetCookie().find(value=>value.startsWith('observer_session=')).split(';')[0].slice('observer_session='.length);
async function read(path) {
 const response=await fetch(apiUrl(path),{headers:{Authorization:'Bearer '+process.env.API_TOKEN},signal:AbortSignal.timeout(25000)});
 assert.equal(response.status,200);
 return response.json();
}
const [dashboard,brief]=await Promise.all([read('/dashboard'),read('/news/brief?view=research&instrumentId=crypto%3ABTC-USDT')]);
const asset=dashboard.positions.find(position=>position.instrumentId==='crypto:BTC-USDT');
const etf=dashboard.positions.find(position=>position.instrument.symbol==='SSE:512480');
const question='两篇 BTC 报道与发布前后的收盘对得上吗？先说结论，再逐篇核对证据与缺口。';
const askPath=url=>url.pathname.endsWith('/research/ask');
const replayPath = values.receipt;
let liveReceipt=replayPath&&existsSync(replayPath)?JSON.parse(readFileSync(replayPath,'utf8')):undefined;
const articles = liveReceipt
  ? liveReceipt.news.slice(0, 2).map(source => brief.items.find(item => item.id === source.articleId))
  : brief.items.slice(0, 2);
assert.ok(asset && etf && articles.length === 2 && articles.every(Boolean));
const chrome = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
try {
 for (const [width, height] of [[1440,900],[1280,720],[390,844],[320,640]]) {
  const context=await chrome.newContext({viewport:{width,height},hasTouch:width<640,isMobile:width<640,timezoneId:'Asia/Taipei',serviceWorkers:'block'});
  await context.addCookies([{name:'observer_session',value:cookie,domain:new URL(root).hostname,path:new URL('api',root).pathname,secure:root.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
  if(width>=1280)await context.addInitScript(()=>localStorage.setItem('finance-theme','paper'));
  const page=await context.newPage(),calls=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',req=>{if(askPath(new URL(req.url())))calls.push(req.url());});
  const replay=Boolean(liveReceipt);
  if(replay)await page.route(askPath,route=>route.fulfill({json:liveReceipt}));
  await page.goto(root.href+'#asset-board',{waitUntil:'commit',timeout:25000});
  const cardFor=position=>page.locator('.asset-card').filter({has:page.locator('.asset-card__symbol').getByText(position.instrument.symbol,{exact:true})});
  const card=cardFor(asset);
  await card.waitFor({timeout:20000});
  if(await card.getAttribute('aria-pressed')==='false') await card.click();
  const enterResearch = page.getByRole('button', { name: '新闻与问答', exact: true });
  async function openResearch() {
   await enterResearch.click();
   await page.waitForFunction(() => {
    const pane = document.querySelector('#asset-detail');
    return pane?.dataset.marketPage === 'research' && Math.abs(pane.getBoundingClientRect().top - 8) <= 2;
   });
  }
  await openResearch();
  const rail=page.getByRole('region',{name:asset.instrument.name+'相关新闻'});
  const qa=page.getByRole('region',{name:'AI 问答'});
  await rail.locator('.research-news-list').waitFor();
  for(const article of articles){
   const add=rail.getByRole('button',{name:'加入问答 '+article.title,exact:true});
   const more=rail.getByRole('button',{name:/^查看全部 \d+ 条$/});
   if(!await add.isVisible()&&await more.isVisible())await more.click();
   await add.click();
  }
  const input=qa.getByRole('textbox',{name:'关于当前标的的问题'});
  const online=qa.getByRole('checkbox',{name:'联网查资料'});
  if(await online.count())await online.setChecked(values.online);
  async function submitQuestion(text) {
   await input.fill(text);
   const submit = qa.getByRole('button', { name: '提问', exact: true });
   const clickPoint = await submit.evaluate(button => {
    button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const box = button.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
   });
   assert.ok(clickPoint.y >= 0 && clickPoint.y < height, 'The question submit button must be in the viewport');
   if (width < 640) await page.touchscreen.tap(clickPoint.x, clickPoint.y);
   else await page.mouse.click(clickPoint.x, clickPoint.y);
  }
  async function ask(text) {
   const [response] = await Promise.all([
    page.waitForResponse(reply=>askPath(new URL(reply.url())),{timeout:140000}),
    submitQuestion(text),
   ]);
   const answer=await response.json();
   assert.equal(response.status(),200,answer.message);
   assert.deepEqual(response.request().postDataJSON().articleIds,articles.map(article=>article.id));
   assert.deepEqual(answer.news.slice(0,2).map(source=>source.articleId),articles.map(article=>article.id));
   await qa.getByRole('heading',{name:text,exact:true}).waitFor();
   await page.waitForFunction(()=>!document.querySelector('.research-answer .markdown > p[style]'),{},{timeout:12000});
   return answer;
  }
  const answer=await ask(question);
  if(live&&!liveReceipt){
   liveReceipt=answer;
   if(replayPath)writeFileSync(replayPath,JSON.stringify(answer),{mode:0o600,flag:'wx'});
  }
  assert.match(answer.content,/^## 结论/m);
  assert.match(answer.content,/^## 逐项对照/m);
  const result=qa.locator('.research-answer');
  const heading=result.getByRole('heading',{name:question,exact:true});
  const sources=result.locator('.research-sources');
  const summary=sources.locator(':scope > summary');
  const geometry=await result.evaluate(node=>{
   const top=node.querySelector('h4').getBoundingClientRect().top;
   const sourceBox=node.querySelector('.research-sources > summary').getBoundingClientRect();
   const details=node.querySelector('.research-answer__details > summary')?.getBoundingClientRect().top;
   return {questionY:Math.round(top),sourcesY:Math.round(sourceBox.top),sourcesBottom:Math.round(sourceBox.bottom),
    sourceOffset:Math.round(sourceBox.top-top),detailsY:details===undefined?null:Math.round(details)};
  });
  if(before) {
   assert.equal(await result.locator('.research-answer__details').count(),0);
   assert.match(await result.locator('.markdown').textContent(),/逐项对照/);
   if (values.screenshots) await page.screenshot({path:join(values.screenshots,`research-before-${width}.png`),animations:'disabled'});
   console.log(JSON.stringify({mode,width,height,...geometry}));
   await context.close();
   continue;
  }
  const overview=result.locator('.research-answer__overview');
  const details=result.locator('.research-answer__details');
  assert.ok(await overview.isVisible());
  assert.equal(await details.getAttribute('open'),null);
  assert.ok(!(await details.locator('.markdown').isVisible()));
  assert.ok(geometry.questionY>=0,JSON.stringify(geometry));
  assert.ok(await heading.evaluate(node=>document.activeElement===node));
  if (width === 320 && geometry.sourcesBottom > height) {
   const touch = await context.newCDPSession(page);
   for (let attempt = 0; attempt < 3; attempt++) {
    const current = await summary.boundingBox();
    if (current && current.y >= 0 && current.y + current.height <= height) break;
    await touch.send('Input.synthesizeScrollGesture', {
     x: Math.round(width / 2), y: height - 90, yDistance: -155,
     speed: 820, gestureSourceType: 'touch',
    });
   }
   await page.waitForFunction(() => {
    const box = document.querySelector('.research-sources > summary')?.getBoundingClientRect();
    return box && box.top >= 0 && box.bottom <= innerHeight;
   }, {}, {timeout:5000});
  } else {
   assert.ok(geometry.sourcesBottom<=height,JSON.stringify(geometry));
  }
  assert.ok(geometry.detailsY>geometry.sourcesY,JSON.stringify(geometry));
  if (values.screenshots) await page.screenshot({path:join(values.screenshots,`research-${width}.png`),animations:'disabled'});
  await summary.click();
  assert.equal(await sources.getAttribute('open'),'');
  const visibleList=sources.locator(':scope > ul');
  if (answer.searchProvider==='aiping') {
   assert.ok(answer.external[0]?.url, 'DeepSeek search needs a verifiable source URL');
   const nativeSource = visibleList.getByRole('button', {name:new RegExp('^'+answer.external[0].label+' ')});
   assert.match(await nativeSource.innerText(),/仅来源链接/);
   await nativeSource.click();
   const nativeDetails = page.getByRole('dialog', {name:answer.external[0].title,exact:true});
   await nativeDetails.getByRole('heading',{name:'本次回执仅提供来源链接',exact:true}).waitFor();
   assert.equal(await nativeDetails.getByRole('link',{name:'打开原文',exact:true}).getAttribute('href'),answer.external[0].url);
   await nativeDetails.getByRole('button',{name:'返回回答',exact:true}).click();
   await page.waitForFunction(node=>node===document.activeElement,await nativeSource.elementHandle());
   assert.match(await result.locator('.research-answer__model').innerText(),/含 DeepSeek 联网来源/);
   if (values.screenshots && width===1280) {
    await nativeSource.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    await page.screenshot({path:join(values.screenshots,`research-sources-${width}.png`),animations:'disabled'});
   }
  }
  if(mode==='fixture'){
   assert.equal(await visibleList.locator('.research-source__label').filter({hasText:/^新闻2$/}).count(),1,'citation from collapsed details remains visible once');
   assert.equal(await visibleList.locator('.research-source__label').filter({hasText:/^日线$/}).count(),1,'repeated citations appear once');
   assert.equal(await overview.locator('[data-research-reference="新闻2"]').count(),0);
  }
  const more=details.locator(':scope > summary');
  if(width>=1280)await more.press('Enter'); else await more.tap();
  assert.equal(await details.getAttribute('open'),'');
  await details.locator('.markdown').waitFor();
  const first=details.locator('button[data-research-reference^="日线"]').last();
  await first.waitFor({timeout:8000});
  const trigger=await first.elementHandle();
  const count=calls.length;
  await first.click();
  const modal=page.getByRole('dialog');
  await modal.waitFor();
  if(width>=1280)await page.keyboard.press('Escape');else await modal.getByRole('button',{name:'返回回答'}).tap();
  await page.waitForFunction(node=>node===document.activeElement,trigger,{timeout:8000});
  assert.equal(await details.getAttribute('open'),'');
  assert.equal(calls.length,count);
  if(width===1440&&!live){
   await page.getByRole('button', {name:'返回大图',exact:true}).click();
   await cardFor(etf).click();
   await page.getByRole('region',{name:etf.instrument.name+'相关新闻'}).waitFor({timeout:15000});
   await card.click();
   await openResearch();
   await more.waitFor({timeout:15000});
   assert.equal(await details.getAttribute('open'),'','return to the same position retains this answer’s details');
  }
  if(width>=1280)await more.press('Enter');else await more.tap();
  assert.equal(await details.getAttribute('open'),null);
  assert.ok(await more.evaluate(el=>document.activeElement===el));
  assert.equal(calls.length,count);
  if(mode==='fixture'&&width===1440){
   const short=await ask('ShortFixture 简短问题');
   assert.match(short.content,/^## 结论/);
   assert.equal(await result.locator('.research-answer__details').count(),0);
   assert.match(await result.locator('.research-answer__overview').textContent(),/已收盘价格/);
   const irregular = await ask('IrregularFixture 非约定分节');
   assert.match(irregular.content,/## 价格对照/);
   assert.equal(await result.locator('.research-answer__overview').count(),0);
   assert.match(await result.locator('.markdown').textContent(),/价格对照/);
   const old=await ask('LegacyFixture 旧格式');
   assert.equal(await result.locator('.research-answer__overview').count(),0);
   assert.equal(await result.locator('.research-answer__details').count(),0);
   assert.equal(await result.locator('.markdown').textContent(),old.content.replace('【新闻1】','新闻1').replace('【日线】','日线'));
  }
  const leaveDuringAnswer = mode==='fixture' && width===1280;
  if (leaveDuringAnswer) {
   const pending = Promise.withResolvers();
   const allowReply = Promise.withResolvers();
   await page.route(askPath, async route => {
    pending.resolve();
    await allowReply.promise;
    await route.fulfill({ json: answer });
   });
   const text = '等待回答时先返回大图';
   await submitQuestion(text);
   await Promise.race([pending.promise,page.waitForTimeout(10000).then(()=>{throw new Error('Question was not sent');})]);
   await page.getByRole('button',{name:'返回大图',exact:true}).click();
   await page.waitForFunction(()=>window.scrollY===0);
   allowReply.resolve();
   await result.getByRole('heading',{name:text,exact:true}).waitFor({state:'attached'});
   assert.equal(await page.evaluate(()=>window.scrollY),0);
   assert.ok(await card.evaluate(node=>document.activeElement===node));
  }
  assert.equal(calls.length,mode==='fixture'&&width===1440?4:leaveDuringAnswer?2:1);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({mode,width,height,...geometry,detailsRestored:true,referenceFocus:true,replay,
   leftWhilePending: leaveDuringAnswer, model: answer.model, news: answer.news.length,
   external: answer.external.length, searchProvider: answer.searchProvider ?? null,
   searchFallback: answer.searchFallback ?? null, sessions: answer.chart?.sessions ?? 0}));
  await context.close();
 }
}finally{await chrome.close();}
