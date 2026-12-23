import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {liveAppUrl} from './live-url.ts';

const {values}=parseArgs({options:{baseline:{type:'boolean'},screenshots:{type:'string'}}});
const url=liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN);
if (values.screenshots) await mkdir(values.screenshots,{recursive:true});
const login=await fetch(new URL('api/v1/auth/login',url),{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000)});
assert.equal(login.status,200);
const session=login.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);
const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for (const [width,height] of values.baseline?[[320,470]]:[[1280,720],[390,844],[320,470]]) {
    const touch=width<640;
    const context=await browser.newContext({viewport:{width,height},isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),domain:url.hostname,
      path:new URL('api',url).pathname,httpOnly:true,secure:url.protocol==='https:',sameSite:'Strict'}]);
    const page=await context.newPage();
    const requests=[], writes=[];
    let failLevels=false, exerciseExpiry=false, replacedLevels;
    const refPath=address=>address.pathname.endsWith('/price-levels');
    await page.route('**/api/v1/**',route=>{
      const request=route.request(), path=new URL(request.url());
      if (request.method()==='GET') {
        if (refPath(path)) {
          requests.push(path.pathname);
          if (failLevels) return route.fulfill({status:503,json:{message:'验收模拟行情暂不可用'}});
          if (replacedLevels) return route.fulfill({json:replacedLevels});
        }
        return route.continue();
      }
      writes.push(path.pathname);
      if (exerciseExpiry && request.method()==='POST' && path.pathname.endsWith('/rules')) {
        return route.fulfill({status:409,json:{code:'PRICE_LEVEL_EXPIRED',message:'参考价位已失效，请重新读取。'}});
      }
      return route.abort();
    });
    const press=target=>touch?target.tap():target.click();
    const focused=async target=>page.waitForFunction(node=>node===document.activeElement,await target.elementHandle());
    const photo=name=>values.screenshots && page.screenshot({path:join(values.screenshots,`price-level-${width}-${name}.png`),animations:'disabled'});
    const readLevels=()=>page.waitForResponse(response=>refPath(new URL(response.url())),{timeout:30000});
    const inViewport=box=>box && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height;
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const market=page.locator('#asset-detail');
    const card=symbol=>page.locator('#watchlist-cards .asset-card').filter({has:page.getByText(symbol,{exact:true})});
    await press(card('BINANCE:BTCUSDT'));
    const plot=market.locator('svg.market-chart__svg');
    await plot.waitFor({timeout:20000});
    await plot.evaluate(node=>node.focus({preventScroll:true}));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    const readout=market.locator('.market-chart__values time');
    const pinned=await readout.getAttribute('datetime');
    const initial=await plot.elementHandle();
    await press(market.getByRole('button',{name:'图表目标价',exact:true}));
    const targets=page.getByRole('dialog',{name:'图表目标价',exact:true});
    const referenceLaunch=targets.getByRole('button',{name:'参考价位',exact:true});
    assert.deepEqual(requests,[]);
    const first=readLevels();
    await press(referenceLaunch);
    const levels=page.getByRole('dialog',{name:'参考价位',exact:true});
    const result=await (await first).json();
    const candidate=result.candidates.find(point=>point.price==='62000' && point.operator==='below');
    assert.ok(candidate,'Use the actual BTC 62000 target from the 13-week history');
    const manual=levels.getByRole('button',{name:'手动设价格提醒',exact:true});
    const candidateButton=levels.getByRole('button',{name:values.baseline?/^设提醒 · 近 13 周低点/:/^核对提醒 · .*≤ 62000 USDT.*已有提醒/});
    await candidateButton.waitFor();
    const initialManual=await manual.boundingBox();
    if (!values.baseline) {
      assert.ok(inViewport(initialManual),JSON.stringify({width,height,initialManual}));
      assert.equal(await levels.locator('.price-levels__candidate').count(),result.candidates.length);
      assert.match(await levels.locator('.price-levels__comparison').textContent(),new RegExp(result.comparison.price.replace('.','\\.')));
      assert.equal(await levels.locator('.price-levels__comparison time').getAttribute('datetime'),result.comparison.observedAt);
      assert.ok((await candidateButton.textContent()).includes(candidate.observedDay));
      if (width===320) {
        const rows=await Promise.all((await levels.locator('.price-levels__candidate').all()).map(item=>item.boundingBox()));
        assert.ok(rows.every(row=>inViewport(row) && row.y+row.height<=initialManual.y),JSON.stringify({rows,initialManual}));
      }
      const group=levels.getByRole('group',{name:'参考价位区间'});
      for (const {weeks,candidates} of result.windows) {
        await press(group.getByRole('button',{name:`${weeks} 周`,exact:true}));
        assert.equal(await levels.locator('.price-levels__candidate').count(),candidates.length);
      }
      await press(group.getByRole('button',{name:'概览',exact:true}));
      assert.equal(requests.length,1);
    }
    await photo('btc');
    await press(candidateButton);
    const draft=page.getByRole('dialog',{name:'设置提醒',exact:true});
    const threshold=draft.locator('.rule-threshold');
    assert.equal(await threshold.inputValue(),candidate.price);
    const existing=draft.getByRole('button',{name:/^编辑已有提醒 /});
    if (values.baseline) {
      assert.equal(await existing.count(),0);
      console.log(JSON.stringify({width,height,existingInDraft:false,manualVisible:inViewport(initialManual)}));
      await context.close();
      continue;
    }
    const duplicate=draft.getByRole('button',{name:'另建提醒',exact:true});
    await duplicate.waitFor();
    await press(existing);
    const edit=page.getByRole('dialog',{name:'编辑提醒',exact:true});
    assert.equal(await edit.locator('.rule-threshold').inputValue(),candidate.price);
    await press(edit.getByRole('button',{name:'返回提醒草稿',exact:true}));
    await focused(existing);
    await photo('draft');

    if (width===320) {
      exerciseExpiry=true;
      await threshold.fill(candidate.price+'.0');
      assert.ok(await existing.isVisible());
      await threshold.fill(candidate.price);
      const firstCheck=draft.getByRole('checkbox',{name:'首次有效检查已满足条件时也提醒',exact:true});
      await firstCheck.check();
      const notify=draft.getByRole('button',{name:/^通知方式，/});
      await press(notify);
      const channels=page.getByRole('dialog',{name:'通知方式',exact:true});
      for (const channel of await channels.getByRole('checkbox').all()) if (await channel.isChecked()) await channel.uncheck();
      await press(channels.getByRole('button',{name:'返回提醒草稿',exact:true}));
      async function expiredSubmit() {
        const post=page.waitForRequest(request=>request.method()==='POST' && new URL(request.url()).pathname.endsWith('/rules'));
        await press(duplicate);
        await draft.getByText('参考价位已失效，请重新读取。',{exact:true}).waitFor();
        return (await post).postDataJSON();
      }
      const old=await expiredSubmit();
      assert.equal(old.threshold,candidate.price);
      assert.equal(old.operator,candidate.operator);
      assert.equal(old.mode,'once');
      assert.ok(old.levelToken);
      assert.ok(await duplicate.isDisabled());
      const refresh=readLevels();
      await press(draft.getByRole('button',{name:'重新核对参考价位',exact:true}));
      assert.equal((await refresh).status(),200);
      await draft.getByText('已重新核对参考价位。请确认后保存。',{exact:true}).waitFor();
      assert.equal(await threshold.inputValue(),candidate.price);
      assert.ok(await firstCheck.isChecked());
      assert.match(await notify.getAttribute('aria-label'),/仅记录/);
      const replaced=await expiredSubmit();
      assert.notEqual(replaced.levelToken,old.levelToken);
      const withoutOriginal=points=>points.filter(point=>point.price!==candidate.price);
      replacedLevels={...result,candidates:withoutOriginal(result.candidates),windows:result.windows.map(window=>({...window,candidates:withoutOriginal(window.candidates)}))};
      await press(draft.getByRole('button',{name:'重新核对参考价位',exact:true}));
      await draft.getByText('原参考价位已变化。可返回查看新价位，或按原阈值继续设自定义提醒。',{exact:true}).waitFor();
      replacedLevels=undefined;
      await press(draft.getByRole('button',{name:'改为自定义价',exact:true}));
      assert.equal(await threshold.inputValue(),candidate.price);
      assert.ok(await firstCheck.isChecked());
      assert.equal(await draft.locator('.rule-level-evidence').count(),0);
      const custom=await expiredSubmit();
      assert.equal(Object.hasOwn(custom,'levelToken'),false);
      assert.deepEqual(custom.channelIds,[]);
      assert.equal(custom.initialTrigger,true);
    }
    await press(draft.getByRole('button',{name:'返回参考价位',exact:true}));
    await focused(width===320?manual:candidateButton);
    await press(levels.getByRole('button',{name:'返回目标价',exact:true}));
    await focused(referenceLaunch);
    await press(targets.getByRole('button',{name:'返回图表',exact:true}));
    assert.equal(await readout.getAttribute('datetime'),pinned);
    assert.ok(await plot.evaluate((node,previous)=>node===previous,initial));

    await press(card('SSE:512480'));
    const direct=market.getByRole('button',{name:'参考价位',exact:true});
    const etfRead=readLevels();
    await press(direct);
    const etfResult=await (await etfRead).json();
    assert.ok(etfResult.candidates.length>=2);
    assert.equal(etfResult.comparison.kind,'close');
    const etfCandidate=levels.getByRole('button',{name:/^设提醒 · .*CNY/}).first();
    assert.ok((await etfCandidate.textContent()).includes('新浪行情'));
    await press(etfCandidate);
    assert.equal(await threshold.inputValue(),etfResult.candidates[0].price);
    assert.match(await draft.locator('.rule-level-evidence').textContent(),/按当前份额折算/);
    await press(draft.getByRole('button',{name:'返回参考价位',exact:true}));
    await focused(etfCandidate);
    await press(levels.getByRole('button',{name:'关闭对话框',exact:true}));
    failLevels=true;
    await press(direct);
    await levels.getByText('验收模拟行情暂不可用',{exact:true}).waitFor();
    assert.ok(inViewport(await manual.boundingBox()));
    await press(manual);
    assert.equal(await threshold.inputValue(),'');
    await draft.getByRole('group',{name:'价格触发方向',exact:true}).waitFor();
    await press(draft.getByRole('button',{name:'返回参考价位',exact:true}));
    await focused(manual);
    assert.equal(writes.length,width===320?3:0);
    console.log(JSON.stringify({width,height,btc:candidate.price,etf:etfResult.candidates[0].price,pinned,exactDuplicate:true,expiryExercised:width===320,manualOnError:true,writesIntercepted:writes.length}));
    await context.close();
  }
} finally { await browser.close(); }
