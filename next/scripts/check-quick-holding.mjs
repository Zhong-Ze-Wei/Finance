import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {Decimal} from 'decimal.js';
import {holdingQuantityFromAmount} from '../shared/holding.ts';
import {liveAppUrl} from './live-url.ts';

const DecimalValue=Decimal.clone({precision:40});

const {values}=parseArgs({options:{baseline:{type:'boolean'},isolated:{type:'boolean'},screenshots:{type:'string'}}});
const url=liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.isolated) assert.equal(url.hostname,'127.0.0.1','Allow holding writes only in a local test account');
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const auth=await fetch(new URL('api/v1/auth/login',url),{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000)});
assert.equal(auth.status,200);
const session=auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  const viewports=values.baseline?[[320,470,'BINANCE:BTCUSDT']]:[[1280,720,'BINANCE:BTCUSDT'],[390,844,'BINANCE:BTCUSDT'],[320,470,'SSE:512480']];
  for (const [width,height,symbol] of viewports) {
    const touch=width<640;
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,httpOnly:true,secure:url.protocol==='https:',sameSite:'Strict'}]);
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    const errors=[], writes=[];
    let position, laterQuote;
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/v1/**',async route=>{
      const request=route.request(), path=new URL(request.url());
      if (request.method()==='GET') {
        if (!path.pathname.endsWith('/dashboard')) return route.continue();
        const response=await route.fetch();
        const dashboard=await response.json();
        const selected=dashboard.positions.find(item=>item.instrument.symbol===symbol);
        position??=selected;
        if (laterQuote) selected.quote=laterQuote;
        return route.fulfill({status:response.status(),json:dashboard});
      }
      writes.push({method:request.method(),path:path.pathname,body:request.postDataJSON()});
      if (values.isolated && width===320 && request.method()==='PATCH' && position
        && path.pathname.endsWith(`/positions/${encodeURIComponent(position.id)}`)) return route.continue();
      return route.abort();
    });
    const press=target=>touch?target.tap():target.click();
    const shot=name=>values.screenshots && page.screenshot({path:join(values.screenshots,`quick-holding-${width}-${name}.png`),animations:'disabled'});
    const focused=async target=>page.waitForFunction(node=>node===document.activeElement,await target.elementHandle());
    async function enterResearch() {
      await press(page.getByRole('button',{name:'新闻与问答',exact:true}));
      await page.waitForFunction(() => {
        const panel=document.getElementById('asset-detail');
        const plot=panel.querySelector('.market-chart__svg');
        return panel.dataset.marketPage==='research' && Math.abs(panel.getBoundingClientRect().top-8)<=0.5
          && Math.abs(plot.getBoundingClientRect().height - Number.parseFloat(plot.style.height))<=0.2;
      });
    }
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const market=page.locator('#asset-detail');
    const card=page.locator('#watchlist-cards .asset-card').filter({has:page.getByText(symbol,{exact:true})});
    await press(card);
    const plot=market.locator('svg.market-chart__svg');
    await plot.waitFor({timeout:20000});
    const quick=market.getByRole('button',{name:'记录持仓',exact:true});
    if (values.baseline) {
      assert.equal(await quick.count(),0);
      await press(market.getByRole('button',{name:`编辑 ${position.instrument.name}`,exact:true}));
      const edit=page.getByRole('dialog',{name:'编辑资产',exact:true});
      await press(edit.getByRole('button',{name:'记录持仓',exact:true}));
      assert.equal(await edit.getByRole('button',{name:'数量',exact:true}).getAttribute('aria-pressed'),'true');
      await shot('before');
      console.log(JSON.stringify({width,height,chartEntry:false,oldDefault:'quantity',writes:writes.length}));
      await context.close();
      continue;
    }
    assert.equal(position.holdingEnabled,false);
    assert.ok(position.quote?.price);
    const bounds=await quick.boundingBox();
    assert.ok(bounds && bounds.y>=0 && bounds.y+bounds.height<=height && bounds.height>=44);
    assert.equal(await page.evaluate(()=>scrollY),0);
    await plot.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    const date=market.locator('.market-chart__values time');
    const pin=await date.getAttribute('datetime');
    const chart=await plot.elementHandle();
    await press(quick);
    const form=page.getByRole('dialog',{name:'记录持仓',exact:true});
    const modes=form.getByRole('group',{name:'持仓录入方式'});
    const valuation=form.locator('.holding-value__lead strong');
    const basis=form.getByRole('region',{name:'市值换算依据',exact:true});
    const estimate=basis.locator('.holding-conversion__quantity strong');
    const valueMode=modes.getByRole('button',{name:'当前市值',exact:true});
    const amountMode=modes.getByRole('button',{name:'投入金额',exact:true});
    const currency=position.instrument.currency;
    const current=form.getByLabel(`当前市值（${currency}）`,{exact:true});
    const cost=form.getByLabel(`持仓总成本（${currency}）`);
    const amount='1250', originalQuote=position.quote;
    assert.equal(await valueMode.getAttribute('aria-pressed'),'true');
    assert.equal(await cost.inputValue(),'');
    assert.equal(await basis.locator('time').getAttribute('datetime'),originalQuote.asOf);
    assert.ok((await basis.textContent()).includes(originalQuote.price));
    if (originalQuote.quality==='stale') assert.match(await basis.textContent(),/已保存报价/);
    await current.fill(amount);
    const initial=holdingQuantityFromAmount(amount,originalQuote.price);
    assert.equal(await estimate.textContent(),initial);
    await form.getByText('成本待补',{exact:true}).waitFor();
    const footer=form.locator('.holding-editor__actions');
    const [sourceBounds, fieldBounds, footerBounds]=await Promise.all([basis.boundingBox(), cost.boundingBox(), footer.boundingBox()]);
    assert.ok(sourceBounds && fieldBounds && footerBounds && fieldBounds.y >= 0
      && sourceBounds.y+sourceBounds.height <= footerBounds.y+1 && footerBounds.y+footerBounds.height <= height,
    `Amounts and conversion basis fit above save: ${JSON.stringify({sourceBounds,fieldBounds,footerBounds})}`);
    await shot('balance');
    if (width===1280) {
      const tradeButton=form.getByRole('button',{name:'记一笔成交',exact:true});
      await press(tradeButton);
      const trade=page.getByRole('dialog',{name:'记一笔成交',exact:true});
      await trade.getByRole('button',{name:'返回持仓录入',exact:true}).click();
      await focused(tradeButton);
      assert.equal(await current.inputValue(),amount);
      assert.equal(await estimate.textContent(),initial);
    }
    await press(amountMode);
    await form.getByLabel(`投入金额（${currency}）`,{exact:true}).fill('1200');
    const average=form.getByLabel(`每单位均价（${currency}）`);
    assert.equal(await average.evaluate(input=>input.checkValidity()),false);
    assert.equal(await valuation.count(),0);
    await form.getByText(/再填写均价才能换算数量/).waitFor();
    await press(valueMode);
    const useAmount=form.getByRole('button',{name:`用已填的 1200 ${currency} 作总成本`,exact:true});
    assert.equal(await current.inputValue(),amount);
    assert.equal(await cost.inputValue(),'');
    await press(useAmount);
    assert.equal(await cost.inputValue(),'1200');
    assert.equal(await estimate.textContent(),initial);
    await cost.fill('');
    if (width===390) {
      laterQuote={...originalQuote,price:new Decimal(originalQuote.price).mul('1.1').toFixed(),asOf:new Date(Date.parse(originalQuote.asOf)+60_000).toISOString()};
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      const recalc=form.getByRole('button',{name:'按最新报价重算数量',exact:true});
      await recalc.waitFor({timeout:15000});
      assert.equal(await estimate.textContent(),initial);
      assert.equal(await valuation.getAttribute('title'),`${new DecimalValue(initial).times(laterQuote.price).toFixed()} ${currency}`);
      await press(recalc);
      assert.equal(await estimate.textContent(),holdingQuantityFromAmount(amount,laterQuote.price));
    }
    if (values.isolated && width===320) {
      async function save(button) {
        const response=page.waitForResponse(result=>result.request().method()==='PATCH' && result.url().endsWith(`/positions/${encodeURIComponent(position.id)}`));
        await press(button);
        const result=await response;
        const data=await result.json();
        assert.equal(result.status(),200,data.error);
        return data;
      }
      const pending=await save(form.getByRole('button',{name:'保存持仓',exact:true}));
      assert.equal(pending.averageCostKnown,false);
      assert.equal(pending.quantity,initial);
      const supplement=market.locator('.asset-workspace__header').getByRole('button',{name:'补填成本',exact:true});
      await focused(supplement);
      const overview=page.getByRole('region',{name:'持仓估值',exact:true});
      assert.equal(await overview.getByRole('button',{name:'设置盈利提醒',exact:true}).count(),0);
      await press(supplement);
      const editor=page.getByRole('dialog',{name:'补填成本',exact:true});
      assert.ok((await editor.locator('.holding-editor__existing').textContent()).includes(initial));
      await editor.getByLabel(`持仓总成本（${currency}）`,{exact:true}).fill('1200');
      const known=await save(editor.getByRole('button',{name:'保存成本',exact:true}));
      assert.equal(known.quantity,initial);
      assert.equal(known.manualTotalCost,'1200');
      assert.equal(Object.hasOwn(writes.at(-1).body,'quantity'),false);
      await overview.getByRole('button',{name:'设置盈利提醒',exact:true}).waitFor();
      assert.equal(writes.length,2);
    } else {
      await press(form.getByRole('button',{name:'取消',exact:true}));
      await focused(quick);
      assert.deepEqual(writes,[]);
    }
    assert.equal(await page.evaluate(()=>scrollY),0);
    assert.equal(await date.getAttribute('datetime'),pin);
    assert.ok(await plot.evaluate((node,original)=>node===original,chart));
    if (width===390) {
      await enterResearch();
      const readingTop=await page.evaluate(()=>scrollY);
      await press(quick);
      await form.getByText(position.instrument.symbol,{exact:false}).waitFor();
      await press(form.getByRole('button',{name:'取消',exact:true}));
      await focused(quick);
      const returned=await page.evaluate(()=>({top:scrollY,page:document.getElementById('asset-detail').dataset.marketPage}));
      assert.ok(returned.page==='research' && Math.abs(returned.top-readingTop)<=2, JSON.stringify({readingTop,returned}));
      assert.equal(await date.getAttribute('datetime'),pin);
    }
    if (values.isolated && width===320) {
      await enterResearch();
      const ledgerButton=page.getByRole('region',{name:'持仓估值',exact:true}).getByRole('button',{name:'成交记录',exact:true});
      await ledgerButton.scrollIntoViewIfNeeded();
      const scroll=await page.evaluate(()=>scrollY);
      await press(ledgerButton);
      const ledger=page.getByRole('dialog',{name:'成交记录',exact:true});
      await ledger.getByRole('button',{name:'关闭对话框',exact:true}).tap();
      await focused(ledgerButton);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scroll)<=2);
      assert.equal(await date.getAttribute('datetime'),pin);
      assert.equal(writes.length,2);
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,height,symbol,converted:initial,explicitRecalculation:width===390,heldPin:pin,writes:writes.length}));
    await context.close();
  }
} finally { await browser.close(); }
