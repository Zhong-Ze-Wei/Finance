import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: { ask: {type:'boolean'}, screenshots: {type:'string'} } });
const root = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (values.screenshots) await mkdir(values.screenshots, {recursive:true});
const login = await fetch(new URL('api/v1/auth/login', root), {
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000),
});
assert.equal(login.status,200);
const session = login.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  const context = await browser.newContext({viewport:{width:1280,height:720},serviceWorkers:'block',timezoneId:'Asia/Taipei'});
  await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),
    domain:root.hostname,path:new URL('api',root).pathname,secure:root.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
  await context.addInitScript(()=>localStorage.setItem('finance-theme','paper'));
  const page = await context.newPage();
  const errors = [];
  let historyReads = 0;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/bars/older')) historyReads++;});
  const isAsk = url=>url.pathname.endsWith('/research/ask');
  if (!values.ask) await page.route(isAsk, route=>route.fulfill({status:409,json:{message:'验收拦截问答'}}));

  await page.goto(root.href+'#asset-board',{waitUntil:'commit',timeout:25000});
  const market = page.locator('#asset-detail');
  const chart = market.locator('.asset-workspace__chart');
  const plot = chart.locator('.market-chart__svg');
  const readout = chart.locator('.market-chart__values time');
  const dates = plot.locator(':scope > .market-chart__axis');
  const qa = market.getByRole('region',{name:'AI 问答'});
  const highlight = qa.locator('.research-question__anchor time');
  const ready = async () => {
    await plot.waitFor({timeout:20000});
    await page.locator('[data-chart-preview="true"]').waitFor({state:'hidden',timeout:20000});
    await page.waitForFunction(()=>scrollY<2 && document.querySelector('#asset-detail')?.getAttribute('data-market-page')==='chart');
    await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-returning-overview'));
  };
  const focusPlot = async () => {await plot.evaluate(node=>node.focus({preventScroll:true}));};
  const watched = new Map();

  for (const [symbol,label] of [['BINANCE:BTCUSDT','BTC'],['SSE:512480','ETF']]) {
    await page.locator('.asset-card').filter({has:page.getByText(symbol,{exact:true})}).click();
    await ready();
    await chart.getByRole('button',{name:'K线',exact:true}).click();
    await chart.getByRole('button',{name:'全部',exact:true}).click();
    const originalStart = await dates.first().textContent();
    const box = await plot.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x+box.width*.45,box.y+box.height*.45);
    const hoverDate = plot.locator('.market-chart__readout-date');
    await hoverDate.waitFor();
    assert.equal(await hoverDate.textContent(),await readout.getAttribute('datetime'));
    assert.ok(await plot.locator('.market-chart__readout-price').textContent());
    await page.mouse.move(5,5);
    await focusPlot();
    await page.keyboard.press('Home');
    assert.equal(await readout.getAttribute('datetime'),originalStart);
    const [history] = await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/bars/older'),{timeout:20000}),
      page.keyboard.press('ArrowLeft'),
    ]);
    assert.equal(history.status(),200);
    const {bars:older} = await history.json();
    assert.ok(older.length>40);
    await page.waitForFunction(date=>document.querySelector('#asset-detail .market-chart__svg > text.market-chart__axis')?.textContent===date,older[0].sessionDate);
    assert.equal(await readout.getAttribute('datetime'),originalStart,'loading history preserves the pinned candle');
    await page.keyboard.press('Home');
    for (let i=0;i<35;i++) await page.keyboard.press('ArrowRight');
    const pinnedDate = await readout.getAttribute('datetime');
    const selected = older.find(bar=>bar.sessionDate===pinnedDate);
    assert.ok(selected);
    await plot.evaluate(node=>node.blur());
    await chart.getByRole('button',{name:'1个月',exact:true}).click();
    assert.equal(await readout.getAttribute('datetime'),pinnedDate);
    const windowBefore = await dates.allTextContents();
    const shown = await plot.boundingBox();
    const y = shown.y+shown.height*.5;
    await page.mouse.move(shown.x+shown.width*.4,y);
    await page.mouse.down();
    await page.mouse.move(shown.x+shown.width*.54,y,{steps:6});
    await page.mouse.up();
    await page.mouse.move(5,5);
    const windowAfter = await dates.allTextContents();
    assert.ok(windowAfter[0]<windowBefore[0], 'dragging to the right browses older candles');
    assert.equal(await readout.getAttribute('datetime'),pinnedDate);
    watched.set(symbol,{pinnedDate,windowAfter});

    if (values.screenshots) await page.screenshot({path:join(values.screenshots,label+'-history.png'),animations:'disabled'});
    await page.getByRole('button',{name:'新闻与问答',exact:true}).click();
    await page.waitForFunction(()=>{
      const pane = document.querySelector('#asset-detail');
      const plot = pane?.querySelector('svg.market-chart__svg');
      return pane?.dataset.marketPage==='research' && Math.abs(pane.getBoundingClientRect().top-8)<3 &&
        plot && Math.abs(plot.getBoundingClientRect().height-parseFloat(plot.style.height))<1;
    });
    await highlight.waitFor({timeout:20000});
    assert.equal(await highlight.getAttribute('datetime'),pinnedDate);
    const chipBox = await highlight.boundingBox();
    assert.ok(chipBox.y >= 0 && chipBox.y + chipBox.height <= 720);
    if (values.screenshots) await page.screenshot({path:join(values.screenshots,label+'-question.png'),animations:'disabled'});
    const online = qa.getByRole('checkbox',{name:'联网查资料'});
    if (await online.count()) await online.uncheck();
    await qa.getByRole('textbox',{name:'关于当前标的的问题'}).fill('选中这根日线的交易日期和实际收盘价是什么？请引用【日线】。');
    const [answer] = await Promise.all([
      page.waitForResponse(response=>isAsk(new URL(response.url())),{timeout:120000}),
      qa.getByRole('button',{name:'提问',exact:true}).click(),
    ]);
    assert.equal(answer.request().postDataJSON().anchor,selected.time);
    let modelMatched = null;
    if (values.ask) {
      const result = await answer.json();
      assert.equal(answer.status(),200,result.message);
      assert.equal(result.chart.anchor,selected.time);
      const actual = result.chart.candles.find(row=>row[0]===selected.time);
      assert.deepEqual(actual?.slice(1,5),[selected.open,selected.high,selected.low,selected.close]);
      const text = result.content.replace(/(?<=\d)[,，](?=\d)/g,'');
      modelMatched = text.includes(pinnedDate) && text.includes(selected.close);
      const sources = qa.locator('.research-sources > summary');
      await sources.click();
      await qa.locator('button.research-source').filter({has:page.getByText('日线',{exact:true})}).click();
      const evidence = page.getByRole('dialog',{name:/回答所用日线/});
      assert.equal(await evidence.locator('.market-chart__values time').getAttribute('datetime'),pinnedDate);
      if (values.screenshots) await page.screenshot({path:join(values.screenshots,label+'-evidence.png'),animations:'disabled'});
      await evidence.getByRole('button',{name:'返回回答',exact:true}).click();
    } else assert.equal(answer.status(),409);
    await market.getByRole('button',{name:'返回大图',exact:true}).click();
    await ready();
    assert.deepEqual(await dates.allTextContents(),windowAfter);
    assert.equal(await readout.getAttribute('datetime'),pinnedDate);
    console.log(JSON.stringify({symbol,originalStart,pinnedDate,pinnedClose:selected.close,history:older.length,olderWindow:windowAfter,asked:Boolean(values.ask),exactEvidence:Boolean(values.ask),modelMatched}));
  }

  await page.locator('.asset-card').filter({has:page.getByText('BINANCE:BTCUSDT',{exact:true})}).click();
  await ready();
  assert.equal(await readout.getAttribute('datetime'),watched.get('BINANCE:BTCUSDT').pinnedDate);
  assert.deepEqual(await dates.allTextContents(),watched.get('BINANCE:BTCUSDT').windowAfter);
  assert.equal(historyReads,2,'each instrument fetched only one page, without extra reads for asking and restoring');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({assetSwitchRestored:true,historyReads}));
} finally {
  await browser.close();
}
