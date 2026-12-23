import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Decimal } from 'decimal.js';
import { liveAppUrl } from './live-url.ts';

const {values}=parseArgs({options:{baseline:{type:'boolean'},isolated:{type:'boolean'},screenshots:{type:'string'}}});
const url=liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
if(values.isolated) assert.equal(url.hostname,'127.0.0.1','Only write a rule in the isolated local workspace');
if(values.screenshots) await mkdir(values.screenshots,{recursive:true});
assert.ok(process.env.API_TOKEN);
const auth=await fetch(new URL('api/v1/auth/login',url),{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000)});
assert.equal(auth.status,200);
const session=auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});

try {
  for(const [width,height] of values.baseline?[[320,470]]:[[1280,720],[390,844],[320,470]]) {
    const touch=width<600;
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),
      domain:url.hostname,path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    const page=await context.newPage();
    page.setDefaultTimeout(14000);
    const errors=[], writes=[];
    let writablePosition;
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/v1/**',route=>{
      const request=route.request(), path=new URL(request.url()).pathname;
      if(request.method()==='GET') return route.continue();
      const body=request.postDataJSON();
      writes.push({method:request.method(),path,body});
      if(values.isolated && width===320 && writablePosition && path.endsWith('/rules')
        && request.method()==='POST' && body.positionId===writablePosition && body.channelIds.length===0) return route.continue();
      return route.abort();
    });
    const press=control=>touch?control.tap():control.click();
    const focus=async control=>page.waitForFunction(node=>node===document.activeElement,await control.elementHandle());
    const shot=name=>values.screenshots&&page.screenshot({path:join(values.screenshots,`price-entry-${width}-${name}.png`),animations:'disabled'});
    const dashboard=page.waitForResponse(response=>response.ok()&&response.url().includes('/dashboard?view=workspace&initialChart='));
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const data=await (await dashboard).json();
    const chart=page.locator('#asset-detail');
    const plot=chart.locator('svg.market-chart__svg');
    const readout=chart.locator('.market-chart__values time');
    const form=page.getByRole('dialog',{name:'设置提醒',exact:true});
    const threshold=form.locator('.rule-threshold');
    const directions=form.getByRole('group',{name:'价格触发方向'});
    const below=directions.getByRole('button',{name:/跌至/});
    const above=directions.getByRole('button',{name:/涨至/});
    const position=symbol=>data.positions.find(position=>position.instrument.symbol===symbol);
    const etf=position('SSE:512480'),btc=position('BINANCE:BTCUSDT');
    assert.ok(etf?.quote && btc?.quote && etf.holdingEnabled===false);
    assert.equal(data.rules.some(rule=>rule.positionId===etf.id),false);
    const switchTo=async selected=>{
      await press(page.locator('#watchlist-cards .asset-card').filter({has:page.getByText(selected.instrument.symbol,{exact:true})}));
      await plot.waitFor({timeout:20000});
      await chart.locator('[data-chart-preview="true"]').waitFor({state:'hidden'});
    };
    const inViewport=bounds=>bounds && bounds.y>=0 && bounds.y+bounds.height<=height+1;
    async function enterResearch() {
      await press(page.getByRole('button',{name:'新闻与问答',exact:true}));
      await page.waitForFunction(()=>{
        const pane=document.getElementById('asset-detail'), plot=pane.querySelector('.market-chart__svg');
        return pane.dataset.marketPage==='research' && Math.abs(pane.getBoundingClientRect().top-8)<=.5
          && Math.abs(plot.getBoundingClientRect().height - Number.parseFloat(plot.style.height))<=.2;
      });
    }
    const panel=page.getByRole('dialog',{name:'图表目标价',exact:true});
    const picker=chart.getByRole('button',{name:'图表目标价',exact:true});
    const add=panel.getByRole('button',{name:'新增价格提醒',exact:true});
    await switchTo(etf);
    const bell=chart.getByRole('button',{name:'设置提醒',exact:true});
    assert.ok(inViewport(await bell.boundingBox()));
    await press(bell);
    await form.waitFor();
    if(values.baseline) {
      assert.equal(await directions.count(),0);
      assert.equal(await form.getByRole('group',{name:'常用提醒条件'}).count(),1);
      await shot('old-general');
      await press(form.getByRole('button',{name:'关闭对话框'}));
      await switchTo(btc);
      await press(picker);
      assert.equal(await add.count(),0);
      await shot('old-picker');
      assert.deepEqual(writes,[]);
      console.log(JSON.stringify({width,height,watchOnlyOpenedGeneral:true,addTargetAvailable:false}));
      await context.close();
      continue;
    }
    assert.equal(await threshold.inputValue(),'');
    await threshold.fill(etf.quote.price);
    assert.equal(await below.getAttribute('aria-pressed'),'false');
    assert.equal(await above.getAttribute('aria-pressed'),'false');
    await form.getByText('请选涨至或跌至。',{exact:true}).waitFor();
    await press(below);
    const etfPrice=new Decimal(etf.quote.price).mul('.95').toDecimalPlaces(4).toFixed();
    await threshold.fill(etfPrice);
    assert.equal(await below.getAttribute('aria-pressed'),'true');
    assert.equal(await form.locator('.asset-chooser').count(),0);
    const [thresholdBounds,directionBounds,footerBounds]=await Promise.all([threshold.boundingBox(),directions.boundingBox(),form.locator('.rule-form__actions').boundingBox()]);
    assert.ok(inViewport(footerBounds) && inViewport(directionBounds) && thresholdBounds.y+thresholdBounds.height<=footerBounds.y,
      JSON.stringify({thresholdBounds,directionBounds,footerBounds}));
    const summary=form.getByRole('button',{name:/^通知方式，/});
    if (height<=620) assert.ok(inViewport(await summary.boundingBox()));
    await shot('watch-only');
    await press(form.getByRole('button',{name:'关闭对话框'}));
    await focus(bell);
    assert.equal(await page.evaluate(()=>scrollY),0);
    if(width===320) {
      await enterResearch();
      const researchTop=await page.evaluate(()=>scrollY);
      assert.ok(inViewport(await bell.boundingBox()));
      await press(bell);
      await directions.waitFor();
      assert.ok(inViewport(await summary.boundingBox()));
      await press(form.getByRole('button',{name:'关闭对话框'}));
      await focus(bell);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-researchTop)<=2);
      await press(chart.getByRole('button',{name:'返回大图',exact:true}));
      await page.waitForFunction(()=>scrollY===0 && !document.documentElement.hasAttribute('data-returning-overview'));
    }

    await switchTo(btc);
    await plot.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    const pinned=await readout.getAttribute('datetime');
    if(touch) await enterResearch();
    const scroll=await page.evaluate(()=>scrollY);
    assert.ok(inViewport(await picker.boundingBox()));
    await press(picker);
    await add.waitFor();
    assert.ok(inViewport(await add.boundingBox()));
    const choices=panel.getByRole('group',{name:'选择图表目标价'});
    const targets=choices.getByRole('button');
    assert.ok(await targets.count()>=2);
    const former=await targets.first().getAttribute('title');
    await press(targets.first());
    await shot('targets');
    await press(add);
    const candidate=data.rules.find(rule=>rule.positionId===btc.id && rule.metric==='price');
    assert.ok(candidate);
    await threshold.fill(candidate.threshold);
    await press(candidate.operator==='above'?above:below);
    await form.getByText('同条件已有提醒',{exact:true}).waitFor();
    await press(form.getByRole('button',{name:'返回目标价',exact:true}));
    await focus(add);
    assert.equal(await choices.locator('[aria-pressed=true]').getAttribute('title'),former);
    assert.equal(await readout.getAttribute('datetime'),pinned);

    await press(add);
    const btcPrice=new Decimal(btc.quote.price).mul('1.1247').toDecimalPlaces(2).toFixed();
    await threshold.fill(btcPrice);
    if(btc.quote.quality==='fresh') assert.equal(await above.getAttribute('aria-pressed'),'true');
    await press(above);
    await threshold.fill(btcPrice);
    await shot('btc');
    if(values.isolated && width===320) {
      await press(summary);
      const delivery=page.getByRole('dialog',{name:'通知方式',exact:true});
      for(const box of await delivery.getByRole('checkbox').all()) if(await box.isChecked()) await box.uncheck();
      await press(delivery.getByRole('button',{name:'返回提醒草稿',exact:true}));
      await focus(summary);
      assert.equal(await threshold.inputValue(),btcPrice);
      writablePosition=btc.id;
      const response=page.waitForResponse(result=>result.request().method()==='POST'&&result.url().endsWith('/rules'));
      await press(form.getByRole('button',{name:'保存，仅记录',exact:true}));
      const result=await response, saved=await result.json();
      assert.equal(result.status(),201,saved.error);
      assert.equal(saved.positionId,btc.id);
      assert.equal(saved.threshold,btcPrice);
      assert.equal(saved.operator,'above');
      assert.equal(saved.initialTrigger,false);
      assert.deepEqual(saved.channelIds,[]);
      await panel.waitFor({state:'hidden'});
      await focus(picker);
      await press(picker);
      assert.match(await choices.locator('[aria-pressed=true]').getAttribute('title'),new RegExp(btcPrice.replace('.','\\.')));
      assert.equal(writes.length,1);
    } else assert.deepEqual(writes,[]);
    if(await form.isVisible()) {
      await press(form.getByRole('button',{name:'返回目标价',exact:true}));
      await focus(add);
    }
    await press(panel.getByRole('button',{name:'返回图表',exact:true}));
    await focus(picker);
    assert.equal(await readout.getAttribute('datetime'),pinned);
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scroll)<=2,'Return to the original chart screen');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,height,watchOnlyDirect:true,btcTargetDirect:true,positionRetained:true,pinned,writes:writes.length}));
    await context.close();
  }
} finally {await browser.close();}
