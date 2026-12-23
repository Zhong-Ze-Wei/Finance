/** Exercise the built /finance/ app using a scratch, authenticated loopback tenant. No provider keys or outbound delivery. */
import {strict as assert} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,copyFile,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import express from 'express';
import {createApplication} from '../server/app.ts';
import {MarketBook} from '../server/discovery/book.ts';
import {toBar} from '../server/discovery/sources.ts';
import {createPosition,getSettings,saveSettings,validateRule} from '../server/domain.ts';
import {Store} from '../server/store.ts';
import {watchInstrument} from '../shared/screen.ts';
import {examples} from '../shared/screen-draft.ts';

const [seed,dist='dist',out]=process.argv.slice(2);
assert.ok(seed?.endsWith('/market.sqlite'),'Pass a closed, public-data-only market.sqlite seed');
const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE??'playwright');
if(out)await mkdir(out,{recursive:true});
const dir=await mkdtemp(join(tmpdir(),'finance-discovery-qa-'));
await copyFile(seed,join(dir,'market.sqlite'));
const market=new MarketBook(join(dir,'market.sqlite'));
const snapshot=market.snapshot();
assert.ok(snapshot?.info.complete);
const token=randomBytes(32).toString('hex');
const errors=[];
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  const sizes=[[1440,900,2],[1280,720,6],[1920,1080,7],[2560,1080,1],[1024,768,19],[390,844,1],[320,470,2],[1366,768,0]];
  for(const [width,height,count] of sizes){
    const touch=width<600;
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block',timezoneId:'Asia/Taipei'});
    const store=new Store();
    const cfg=getSettings(store);cfg.news.enabled=true;saveSettings(store,cfg);
    const first=snapshot.rows.find(r=>r.code==='510300');
    const universe=[first,...snapshot.rows.filter(r=>r!==first&&r.comparable>300)];
    for(const item of universe.slice(0,count)){
      const instrument=watchInstrument(item);
      store.put('instruments',instrument);
      const pos=createPosition({holdingEnabled:false},instrument.id);
      store.put('positions',pos);
      const bars=market.packet(instrument.priceId).history.value.rows.slice(-300).map(toBar);
      store.put('bars',{id:instrument.id,bars,fetchedAt:new Date().toISOString(),closingSession:snapshot.info.day});
      store.put('quotes',{id:instrument.id,instrumentId:instrument.id,price:String(item.values.price),currency:'CNY',asOf:bars.at(-1).time,
        receivedAt:new Date().toISOString(),source:'已收盘',quality:'stale',changePercent:String(item.values.ret1)});
    }
    const forbid=async()=>{throw new Error('Isolated acceptance does not call providers');};
    // Simulate a completed pulse for the working layout. Keep one case with
    // an interrupted scheduler to check the additional status notice.
    if(width!==1280){
      store.put('meta',{id:'scheduler',lastTickAt:new Date().toISOString()});
      store.put('meta',{id:'poll',at:new Date().toISOString()});
    }
    const app=express();
    const service=createApplication({store,market,token,serverAiKey:'',publicBasePath:'/finance',staticDir:resolve(dist),fetchImpl:forbid,
      canDeliver:()=>false,engineOptions:{quoteFetcher:forbid,barFetcher:async i=>(market.packet(i.priceId).history?.value.rows??[]).slice(-300).map(toBar)}});
    app.use('/finance',service.app);
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/finance/';
    await context.addInitScript(({token,theme})=>{sessionStorage.setItem('holdings-observer-token',token);localStorage.setItem('finance-theme',theme);},
      {token,theme:width===390||width===1920?'midnight':'paper'});
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    const find=(str)=>page.locator(str);
    const btn=(name)=>page.getByRole('button',{name,exact:true});
    const capture=async stage=>{
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      if(out)await page.screenshot({path:join(out,width+'-'+stage+'.png'),animations:'disabled'});
    };
    const bounds=async stage=>{
      const metrics=await page.evaluate(()=>{
        const card=document.querySelector('.asset-card')?.getBoundingClientRect();
        const plot=document.querySelector('.market-chart__svg')?.getBoundingClientRect();
        const modal=[...document.querySelectorAll('[role="dialog"]')].at(-1)?.getBoundingClientRect();
        const head=document.querySelector('.asset-workspace__header');
        const children=head?[...head.children].filter(x=>x.getClientRects().length):[];
        const collision=children.some((a,i)=>children.slice(i+1).some(b=>{
          const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
          return Math.min(x.right,y.right)-Math.max(x.left,y.left)>1 && Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1;
        }));
        return {collision,extra:document.documentElement.scrollWidth-innerWidth,card:Math.floor(card?.width??0),plot:Math.floor(plot?.height??0),modal:modal&&[modal.x,modal.y,modal.right,modal.bottom]};
      });
      console.log(width,stage,JSON.stringify(metrics));
      if(metrics.collision)errors.push([width,stage,'chart header overlap']);
      if(metrics.extra>2)errors.push([width,stage,'page overflow',metrics.extra]);
      if(metrics.modal&& (metrics.modal[0]<-1||metrics.modal[2]>width+1||metrics.modal[3]>height+1))errors.push([width,stage,'dialog overflow',metrics.modal]);
      if(stage==='chart'&&width>=1024&&count<3&&metrics.card>500)errors.push([width,stage,'card width',metrics.card]);
    };
    const screen=async stage=>{await capture(stage);await bounds(stage);};
    const exitDialog=async()=>{await page.keyboard.press('Escape');await find('[role=dialog]').last().waitFor({state:'hidden'});};
    page.on('pageerror',e=>errors.push([width,'exception',e.message]));
    page.on('response',r=>{if(r.status()>=400)errors.push([width,r.status(),new URL(r.url()).pathname]);});
    try{
      await page.goto(url+'#asset-board',{waitUntil:'networkidle'});
      if(!count) {
        await find('.empty-board-actions').waitFor();
        await screen('empty');
        await page.getByRole('link',{name:'从 ETF 发现开始'}).click();
        await find('.opps-fund').first().waitFor();
        assert.equal(store.list('positions').length,0);
        await find('.etf-watch').first().click();
        await find('.etf-watch[data-active=true]').first().waitFor();
        assert.equal(store.list('positions').length,1);
        assert.equal(store.list('positions')[0].holdingEnabled,false);
        assert.equal(store.list('rules').length,0);
        assert.equal(store.list('deliveries').length,0);
        continue;
      }
      await find('.market-chart__svg').first().waitFor();
      await screen('chart');
      if(width===1440){
        const plot=find('.market-chart__svg').first();
        const original=await plot.boundingBox();
        await page.mouse.move(width*.7,height*.5);await page.mouse.wheel(0,160);
        await page.waitForFunction(()=>{
          const chart=document.getElementById('asset-detail');
          return chart?.dataset.marketPage==='research' && Math.abs(chart.getBoundingClientRect().top-8)<18;
        });
        await find('.research-qa').waitFor();
        await find('.research-news').waitFor();
        await page.waitForFunction(h=>{
          const el=document.querySelector('.market-chart__svg'),height=el.getBoundingClientRect().height;
          return height<h*.65 && Math.abs(height-parseFloat(el.style.height))<.2;
        },original.height);
        await find('.recent-study--events button').first().waitFor();
        await screen('research');
        for(const side of ['.research-qa','.research-news']){
          const trigger=find(side+' .recent-study button').first();
          await trigger.click();
          await find('.span-local').waitFor();
          await exitDialog();
          await page.waitForFunction(()=>document.getElementById('asset-detail')?.dataset.marketPage==='research'
            && Math.abs(document.getElementById('asset-detail').getBoundingClientRect().top-8)<3);
          assert.ok(await trigger.evaluate(el=>el===document.activeElement));
        }
        await page.mouse.move(width*.65,100);await page.mouse.wheel(0,-160);
        await page.waitForFunction(()=>scrollY<=1&&document.getElementById('asset-detail')?.dataset.marketPage==='chart'&&!document.documentElement.hasAttribute('data-returning-overview'));
        assert.equal(await plot.evaluate(node=>node.getAnimations().some(a=>a.transitionProperty==='height'&&(a.pending||a.playState==='running'))),false);
        const zoom=btn('放大图表').first(),start=page.getByRole('slider',{name:'视窗起点'}).first();
        const before=Number(await start.getAttribute('aria-valuenow'));
        await zoom.click();
        assert.ok(Number(await start.getAttribute('aria-valuenow'))>before);
        assert.ok(await page.evaluate(()=>scrollY<=1 && document.getElementById('asset-detail')?.dataset.marketPage==='chart'));
        const rail=find('.time-nav__track').first();
        await rail.dblclick();
        await page.waitForFunction(()=>document.querySelector('.market-chart__range [aria-pressed=true]')?.textContent==='全部');
        await page.waitForFunction(()=>document.querySelector('[aria-label="视窗终点"]')?.getAttribute('aria-valuenow')>2500);
        for(let i=0;i<5;i++)await zoom.click();
        await page.waitForFunction(()=>document.querySelector('.market-chart__date-label')?.textContent==='K 线');
        const end=page.getByRole('slider',{name:'视窗终点'}).first();
        const prior=Number(await end.getAttribute('aria-valuenow'));
        await end.press('Shift+ArrowLeft');
        assert.equal(Number(await end.getAttribute('aria-valuenow')),prior-10);
        await btn('回到最新').first().click();
        assert.equal(Number(await end.getAttribute('aria-valuenow')),prior);
      }
      if(width===1440||width===390){
        if(touch)await find('.market-chart__options').first().click();
        const scale=page.locator('.market-chart__range:visible').first();
        await scale.getByText('10年',{exact:true}).click();
        if(touch)await exitDialog();
        await page.waitForFunction(()=>document.querySelector('.market-chart__axis') && [...document.querySelectorAll('.market-chart__axis')].some(el=>/201[56]-/.test(el.textContent)));
        await screen('decade');
        if(width===1440)assert.ok(await find('.market-chart__time-tick text').count()>=6);
        const plot=find('.market-chart__svg').first();
        const frame=await plot.boundingBox();
        const a=Math.round(frame.x+frame.width*.18),b=Math.round(frame.x+frame.width*.61),y=Math.round(frame.y+frame.height*.46);
        if(touch) {
          await find('.market-chart__study').first().tap();
          const f=await plot.boundingBox();
          await page.touchscreen.tap(a,Math.round(f.y+f.height/2));
          await page.touchscreen.tap(b,Math.round(f.y+f.height/2));
        }else{
          await page.keyboard.down('Shift');await page.mouse.move(a,y);await page.mouse.down();await page.mouse.move(b,y,{steps:8});await page.mouse.up();await page.keyboard.up('Shift');
        }
        await find('.span-summary').waitFor();
        const selector=find('.span-period [aria-label="复盘价格口径"]');
        await selector.waitFor();
        await find('.span-journal__price').first().waitFor();
        await screen('interval');
        if(touch){
          await find('.span-tabs button').last().tap();
          await find('.span-local').waitFor();
          assert.ok(!await find('.span-journal').isVisible());
          await find('.span-tabs button').first().tap();
          await find('.span-journal').waitFor();
        }else{
          await find('.span-journal__price').first().hover();
          await find('.span-summary__trend line').waitFor({state:'attached'});
        }
        await selector.getByText('原价',{exact:true}).click();
        await selector.locator('button[aria-pressed=true]').filter({hasText:'原价'}).waitFor();
        await selector.getByText('可比价格',{exact:true}).click();
        await selector.locator('button[aria-pressed=true]').filter({hasText:'可比价格'}).waitFor();
        await exitDialog();
        if(!touch){
          await plot.focus();await page.keyboard.press('Shift+ArrowLeft');await page.keyboard.press('Enter');
          await find('.span-summary').waitFor();await exitDialog();
        }
      }
      if(width===1280)await page.route('**/discovery/catalog',async route=>{
        const response=await route.fetch();
        const data=await response.json();
        for(const item of [data.latest,...data.sessions.filter(s=>s.id===data.latest.id)]){
          item.complete=false;item.problems=['等待两市最新目录'];
        }
        await route.fulfill({response,json:data});
      });
      await page.getByRole('link',{name:'ETF 发现'}).click();
      if(width===1280)await find('.discovery-warning').filter({hasText:'暂停判断新变化'}).waitFor();
      await find('.opps-fund').first().waitFor();
      await page.waitForLoadState('networkidle');
      await screen('discover');
      if(width===1440||width===390||width===320) {
        await btn('我的等待').click();
        await find('.waiting-intro').waitFor();
        await screen('waiting-empty');
        await btn('发现机会').click();
        await find('.wait-one').first().click();
        await btn('开始记录').waitFor();
        await screen('start');
        await btn('有变化时').click();
        await btn('管理发件渠道').waitFor();
        await exitDialog();
        assert.equal(store.list('screens').length,0);
        await find('.wait-one').first().click();
        await btn('开始记录').click();
        await find('.wait-checks>div[data-met]').first().waitFor();
        assert.equal(store.list('screens').length,1);
        assert.match(store.list('screens')[0].spec.query,/^\d{6}$/);
        await screen('waiting');
        await btn('发现机会').click();
        await btn('查看等待').first().waitFor();
        await btn('查看等待').first().click();
        await btn('停订').waitFor();
        await exitDialog();
        assert.equal(store.list('screens').length,1);
        for(const i of [1,2]){
          await find('.opps-paths button').nth(i).click();
          await find('.opps-fund').first().waitFor();
          await btn('跟踪这组条件').click();
          await btn('开始记录').click();
          await find('.waiting-card').nth(i).waitFor();
          if(i===2)await screen('plans');
          await btn('发现机会').click();
          await btn('管理跟踪').waitFor();
        }
        assert.equal(store.list('screenSubscriptions').length,3);
        // A sector can leave the low-percentile screen as its price changes.
        // Pick a broad benchmark with at least four matches on this snapshot.
        const counts=new Map();
        for(const r of snapshot.rows)if(r.available && r.benchmark && r.values.med20>=3000 && r.values.fee<=.3)
          counts.set(r.benchmark,(counts.get(r.benchmark)??0)+1);
        const [group,total]=[...counts].sort((a,b)=>b[1]-a[1])[0];
        assert.ok(total>3);
        await find('.opps-paths button').nth(2).click();
        await page.getByLabel('搜索方向或产品').fill(group);
        await find('.dir-item').filter({hasText:group}).first().click();
        await btn('成交额优先').click();
        await btn('低费率优先').click();
        await screen('same-index');
        assert.ok(await find('.opps-more').isVisible());
        await find('.opps-more').click();
        assert.ok(await find('.opps-main').count()>3);
        await find('.opps-main').first().click();
        await find('.modal--fund .fund-reasons').waitFor();
        await find('.modal--fund .market-chart__svg').waitFor();
        await exitDialog();
        for(const col of ['screenChanges','screenSubscriptions','screenState','screenVersions','screens'])
          for(const item of store.list(col))store.remove(col,item.id);
        await page.reload({waitUntil:'networkidle'});
      }
      await btn('专业筛选').click();
      await find('.etf-card').first().waitFor();
      await screen('professional');
      if(width===1440||width===390||width===320) {
        await btn('一句话筛选').click();
        await page.getByText(examples[1],{exact:true}).click();
        await btn('生成条件').click();
        await find('.draft-match').waitFor();
        await screen('draft');
        await btn('应用到筛选器').click();
        await page.getByText('自定义筛选',{exact:true}).waitFor();
        await btn('全部方向').click();
        if(touch)await find('.etf-mobile-filter').click();
        await page.locator('.etf-filters:visible').getByText('组合条件与自定义公式',{exact:true}).click();
        await btn('回撤与波动之比').click();await btn('用作条件').click();
        await btn('多日确认').last().click();
        await btn('试算条件').click();
        await page.waitForFunction(()=>document.querySelector('.logic-preview b'));
        await screen('advanced');
        await btn('应用').click();
        await btn('全部方向').click();
        await page.waitForFunction(()=>document.querySelectorAll('.etf-card').length===12);
        await btn('保存条件').click();
        await find('.etf-save input').fill('本地隔离验收');
        await btn('保存').click();
        await btn('变化与订阅').click();
        await btn('开始记录').waitFor();
        await screen('subscription');
        await btn('开始记录').click();
        await find('.etf-sub').waitFor({state:'hidden'});
        assert.equal(store.list('screenSubscriptions')[0].mode,'record');
        await btn('我的筛选 · 1').click();
        await find('.etf-status-line').filter({hasText:'初始名单'}).waitFor();
        await btn('查看变化').waitFor();
        await screen('saved');
        // Fixture for acknowledgement only. Real memberships and price
        // packets remain untouched, and the tenant is discarded after QA.
        const base=store.list('screenChanges')[0];
        const change={...base,id:base.screen+':test:review',mode:'compared',at:new Date().toISOString(),
          changes:[{kind:'entered',code:'510300',name:'隔离示例'}]};
        store.put('screenChanges',change);
        await btn('查看变化').click();
        await find('.etf-sub summary').filter({hasText:'待复核'}).click();
        await btn('标记本次已复核').click();
        await find('.etf-sub summary').filter({hasText:'已复核'}).waitFor();
        assert.ok(store.get('screenChanges',change.id).reviewedAt);
        assert.ok(!store.get('screenChanges',base.id).reviewedAt);
        await exitDialog();
        assert.equal(store.list('deliveries').length,0);
      }
      if(width===1440||width===390){
        const cards=find('.etf-card');
        await cards.nth(0).locator('.etf-compare').click();
        await cards.nth(1).locator('.etf-compare').click();
        await find('.etf-tray .button').click();
        await find('[role=dialog]').waitFor();await screen('compare');await exitDialog();
        await cards.filter({hasText:'沪深300指数'}).first().locator('.etf-card__main').click();
        await find('.modal--fund .market-chart__svg').waitFor();await screen('fund');
        await exitDialog();
        await find('.etf-card .etf-watch[data-active=false]').first().click();
        await page.waitForFunction(n=>document.querySelectorAll('.etf-watch[data-active=true]').length>n,0);
        assert.equal(store.list('positions').length,count+1);
      }
      if(width===1440||width===390){
        // Create one recorded, untriggered evaluation only in the isolated
        // settings fixture. The report must never disclose its label or price.
        const target=store.list('positions')[0];
        const rule=validateRule({positionId:target.id,name:'私有规则示例',operator:'below',threshold:'0.00071',initialTrigger:false,channelIds:[]});
        store.put('rules',rule);
        const observed=new Date().toISOString();
        store.put('ruleStates',{id:rule.id,ruleVersion:rule.version,positionVersion:target.version,previousMatched:false,
          previousValue:'1',lastObservedAt:observed,evaluation:{at:observed,outcome:'outside'}});
        await btn('设置').click();
        await page.getByRole('tab',{name:'数据与诊断'}).click();
        await find('.observe__rule').filter({hasText:'1 条未达到条件'}).waitFor();
        await find('.observe__cards').waitFor();
        await find('.observe').getByRole('button',{name:'30 天'}).click();
        await page.waitForFunction(()=>document.querySelectorAll('.observe__plot i').length===30);
        await screen('observations');
        const download=page.waitForEvent('download');
        await btn('导出每日计数 CSV').click();
        const file=await download;
        assert.ok(file.suggestedFilename().startsWith('finance-'));
        const text=(await import('node:fs')).readFileSync(await file.path(),'utf8');
        assert.equal(text.split('\r\n').length,31);
        assert.ok(!text.includes(token)&&!text.includes('510300'));
        assert.ok(text.includes('http.p95_max_ms')&&text.includes('screen.previews')&&text.includes('screen.reviewed'));
        const report=page.waitForEvent('download');
        await btn('下载运行摘要').click();
        const contents=(await import('node:fs')).readFileSync(await (await report).path(),'utf8');
        assert.ok(contents.includes('1 条未达到条件')&&!contents.includes('私有规则示例')&&!contents.includes('0.00071'));
        assert.ok(contents.includes('市场与筛选')&&contents.includes('已手动复核 1 份')&&
          !contents.includes('本地隔离验收')&&!contents.includes('隔离示例')&&!contents.includes(token));
        await exitDialog();
      }
      if(width===1440){
        const requested=[];
        page.on('request',r=>requested.push(new URL(r.url())));
        // A background app polls even when the cards are ready. Test first
        // usable results and redundant requests, independent of downloads.
        const preview=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/discovery/opportunities')&&r.ok());
        await page.reload({waitUntil:'domcontentloaded'});
        await preview;
        await page.waitForFunction(()=>document.querySelectorAll('.opps-fund').length>0 && document.title.startsWith('发现 ETF'));
        const calls=requested.filter(u=>u.pathname.includes('/api/v1/'));
        const previews=calls.filter(u=>u.pathname.endsWith('/discovery/opportunities'));
        console.log('direct-discovery',JSON.stringify({readyMs:await page.evaluate(()=>Math.round(performance.now())),requests:calls.length,previews:previews.length}));
        assert.equal(previews.length,1);
        assert.ok(!calls.some(u=>u.pathname.endsWith('/discovery/preview')));
        assert.equal(calls.filter(u=>u.pathname.endsWith('/dashboard')).length,1);
        assert.ok(calls.length<=8,'Unexpected repeated discovery requests');
        assert.equal(requested.some(u=>u.searchParams.has('initialChart') || /\/positions\/[^/]+\/bars/.test(u.pathname)),false);
        assert.equal(await page.title(),'发现 ETF · 持仓观察');
      }
      assert.equal(store.list('deliveries').length,0);
    }catch(e){
      await capture('error');errors.push([width,e.message.slice(0,270),e.stack.split('\n').filter(s=>s.includes('check-discovery')).at(-1),await page.locator('body').innerText().then(s=>s.slice(0,140))]);
    }finally{
      await context.close();
      await new Promise(r=>server.close(r));
      await service.waitForRequests();
      store.close();
    }
  }
}finally{await browser.close();market.close();await rm(dir,{recursive:true,force:true});}
assert.deepEqual(errors,[]);
console.log('ETF discovery UI ok');
