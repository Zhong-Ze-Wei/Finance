/** Built UI acceptance. Only loopback, an in-memory store and synthetic data. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {resolve} from 'node:path';
import express from 'express';
import {createApplication} from '../server/app.ts';
import {Store} from '../server/store.ts';
import {CATALOGUE} from '../server/market.ts';
import {createPosition} from '../server/domain.ts';

const pw=await import(process.env.FINANCE_PLAYWRIGHT_MODULE??'playwright');
const token=randomBytes(32).toString('hex');
const day=n=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
const forbid=async()=>{throw Error('Offline acceptance');};
const fetchImpl=async input=>{
  const url=new URL(String(input));
  if(url.href==='https://fund.eastmoney.com/js/fundcode_search.js')return new Response(JSON.stringify([
    ['000101','','示例均衡混合A','混合'],['000102','','示例均衡混合C','混合'],['000103','','示例债券A','债券'],
  ]));
  if(url.origin==='https://api.fund.eastmoney.com' && url.pathname==='/f10/lsjz') {
    const historical=url.searchParams.get('startDate');
    return Response.json({ErrCode:0,Data:{LSJZList:historical?
      [{FSRQ:historical,DWJZ:'1.0000'}]:[{FSRQ:day(1),DWJZ:'1.5000',JZZZL:'3.45'},{FSRQ:day(2),DWJZ:'1.4500'}]}});
  }
  return forbid();
};
const browser=await (process.argv.includes('--webkit')?pw.webkit:pw.chromium).launch();
try {
  for(const [width,height] of [[320,568],[390,844],[844,390],[1440,900]]) {
    const store=new Store();
    const asset=CATALOGUE[0];
    store.put('instruments',asset);
    store.put('positions',createPosition({holdingEnabled:false},asset.id));
    store.put('meta',{id:'scheduler',lastTickAt:new Date().toISOString()});
    store.put('meta',{id:'poll',at:new Date().toISOString()});
    const service=createApplication({store,token,publicBasePath:'/finance',staticDir:resolve('dist'),
      serverAiKey:'',fetchImpl,engineOptions:{quoteFetcher:forbid,barFetcher:forbid}});
    const app=express();
    // Mirror the subpath cookie rewrite from deploy/huawei/sites-https.conf.
    app.use('/finance',(req,res,next)=>{
      const set=res.setHeader.bind(res);
      res.setHeader=(name,value)=>set(name,name.toLowerCase()==='set-cookie'?
        [value].flat().map(s=>s.replace('Path=/api','Path=/finance/api')):value);
      // Exercise the disabled file picker while the phone waits for its catalogue.
      if(width===320 && req.path.endsWith('/imports/catalogue'))return void setTimeout(next,350);
      next();
    },service.app);
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/finance/';
    const context=await browser.newContext({viewport:{width,height},isMobile:width<900,hasTouch:width<900,
      locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'});
    try {
      const page=await context.newPage();
      page.setDefaultTimeout(8000);
      const errors=[],writes=[];
      page.on('pageerror',e=>errors.push(e.name));
      await page.route('**/*',route=>{
        const req=route.request();
        if(!req.url().startsWith(url)){errors.push('external');return route.abort();}
        const path=new URL(req.url()).pathname;
        if(path.endsWith('/bars') || new URL(req.url()).searchParams.has('initialChart'))errors.push('unnecessary chart');
        if(req.method()==='POST' && path.endsWith('/imports/balances'))writes.push(path);
        return route.continue();
      });
      const locate=s=>page.locator(s);
      const button=name=>page.getByRole('button',{name,exact:true});
      const fill=(name,value)=>page.getByLabel(name,{exact:true}).fill(value);
      const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll('.ph,.modal,.hi-scroll,.modal__body')].every(el=>el.scrollWidth<=el.clientWidth+1)));
      const enter=async code=>{
        await locate('.ph-import').click();
        await fill('搜索已有资产',code);
        await locate('.hi-search-results button').filter({hasText:code}).first().click();
        await locate('.hi-asset small').filter({hasText:'净值'}).waitFor();
      };
      const save=async label=>{
        await fits();
        await button(label).click();
        await locate('.import-sheet').waitFor({state:'detached'});
      };
      await page.goto(url);
      await locate('.login input[type=password]').fill(token);
      await locate('.login button[type=submit],.login .button--primary').first().click();
      await locate('.ph-start').waitFor();
      await locate('.pf-switch button').filter({hasText:'明细'}).click();
      await fits();
      assert.equal(await locate('.ph-total').count(),0);
      assert.equal(await locate('.ph-add-watch').count(),0);
      await enter('000101');
      await fill('持有金额（元）','300');
      await button('亏损').click();await fill('持有盈亏','12');
      assert.equal(writes.length,0);
      await save('开始追踪');
      await locate('.ph-total').filter({hasText:'300.00'}).waitFor();
      assert.match(await locate('.ph-numbers').innerText(),/-12\.00/);
      await enter('000102');
      await button('买入日').click();
      await fill('份额确认日',day(45));
      await locate('.hi-when').filter({hasText:'净值 1.0000'}).waitFor();
      await fill('净买入金额（元）','100');
      await fill('手续费（元）','2');
      await save('开始追踪');
      await locate('.ph-total').filter({hasText:'450.00'}).waitFor();
      await locate('.ph-import').click();
      await page.getByRole('button',{name:/批量录入/}).click();
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),locate('.hi-file').click()]);
      await picker.setFiles({name:'sample.csv',mimeType:'text/csv',
        buffer:Buffer.from('基金代码,持有金额,持有收益\n000101,550,15\n000103,75,-3\n')});
      await button('确认追踪 1 笔').waitFor();
      assert.equal(writes.length,2);
      await save('确认追踪 1 笔');
      await locate('.ph-total').filter({hasText:'525.00'}).waitFor();
      await page.reload();
      await locate('.ph-total').filter({hasText:'525.00'}).waitFor();
      const funds=store.list('fundHoldings');
      assert.equal(funds.length,3);
      assert.equal(funds.find(f=>f.code==='000101').amount,'300');
      assert.equal(funds.find(f=>f.code==='000102').totalCost,'102');
      assert.equal(store.list('positions').length,1);
      await locate('.ph-moves').click();
      await locate('.pm-group').waitFor();
      await fits();
      await locate('.pm-intro summary').click();
      await button('5%').click();
      await locate('.pm-intro summary').filter({hasText:'5%'}).waitFor();
      await locate('.pm-group button').last().click();
      await locate('.ph-detail').waitFor();
      await fits();
      await button('隐藏金额和数量').click();
      assert.equal(await locate('.ph-total').innerText(),'••••');

      // Exercise a full ledger, including long names and a second NAV date.
      for(let i=0;i<6;i++){
        const code='00020'+i,units=(i+3)*100,offset=i<4?1:2;
        const anchor={day:day(offset),value:'1.2000',change:'-7.69'};
        const now=new Date().toISOString();
        store.put('fundHoldings',{id:'synthetic-'+i,code,account:funds[0].account,version:1,updatedAt:now,
          name:i===4?'示例中证新兴行业多因子增强指数证券投资基金A':'示例行业指数联接'+i,
          units:String(units),totalCost:String(i%2?units+300:units),anchor});
        store.put('fundNav',{id:code,checkedAt:now,rows:[anchor,{day:day(offset+1),value:'1.3000',change:null}]});
      }
      await page.reload();
      await locate('.ph-total').filter({hasText:'4,485.00'}).waitFor();
      assert.equal(await locate('.ph-row').count(),9);
      assert.deepEqual(await locate('.ph-period dd').allInnerTexts(),['-162.50','-150.00']);
      assert.equal(await locate('.ph-row .asset-sparkline').count(),9);
      const sizes=width===1440?[[650,800],[1024,720],[1112,690],[1280,650],[1366,768],[1800,1020],[1940,1104],[1440,900]]:[[width,height]];
      for(const [w,h] of sizes){
        await page.setViewportSize({width:w,height:h});
        await fits();
        const layout=await page.evaluate(()=>{
          const rect=selector=>document.querySelector(selector).getBoundingClientRect();
          const nav=document.querySelector('.app-views');
          const bottom=getComputedStyle(nav).position==='fixed'?rect('.app-views').top:innerHeight;
          const rows=[...document.querySelectorAll('.ph-row')];
          return {fraction:rect('.ph-list').width/innerWidth,scroll:document.documentElement.scrollHeight-innerHeight,
            visible:rows.filter(el=>el.getBoundingClientRect().bottom<=bottom+1).length,
            clipped:rows.some(el=>[...el.querySelectorAll('button,td')].some(cell=>cell.scrollWidth>cell.clientWidth+1))};
        });
        assert.equal(layout.clipped,false);
        if(w>=1024) {
          assert.ok(layout.fraction>=.94,'Wide screen gutters');
          assert.ok(layout.scroll<=1,`Unexpected page scroll at ${w}×${h}: ${layout.scroll}`);
        }
        if(w>=1024 || w===390)assert.equal(layout.visible,9,`Last holding outside ${w}×${h}`);
      }
      const values=locate('.ph-row .ph-marketValue b');
      assert.equal(await values.first().innerText(),'960.00');
      await button('市值').click();
      assert.equal(await values.first().innerText(),'75.00');
      if(page.viewportSize().width<=640)await button('盈亏').click();
      await button('持有盈亏').click();
      if(page.viewportSize().width<=640)await button('持有').click();
      assert.equal(await values.first().innerText(),'840.00');
      if(width===844){
        for(const key of ['profitPercent','impact','change']){
          await locate('th.ph-'+key+' button').click();
          assert.equal(await locate('th.ph-'+key).getAttribute('aria-sort'),'descending');
        }
        await page.setViewportSize({width:390,height:844});
        assert.match(await locate('thead .ph-name').innerText(),/涨跌幅 ↓/);
        await page.setViewportSize({width,height});
      }
      const nameWidth=()=>locate('thead .ph-name').evaluate(el=>el.getBoundingClientRect().width);
      const collapsed=await nameWidth();
      await locate('.ph-line').last().press('Enter');
      await locate('.ph-detail').waitFor();
      await fits();
      assert.ok(Math.abs(await nameWidth()-collapsed)<2,'Expanding a holding shifted the name column');
      assert.ok(await locate('.ph-detail').evaluate(el=>el.clientWidth>=el.closest('table').clientWidth-2));
      await button('隐藏金额和数量').click();
      assert.ok((await values.allInnerTexts()).every(v=>v==='••••'));
      assert.equal(await locate('.ph-qty,.ph-weight i,.ph-profit.is-positive,.ph-profit.is-negative').count(),0);
      assert.ok((await locate('.ph-period dd').allInnerTexts()).every(v=>v==='••••'));
      assert.ok((await locate('.ph-detail dd').allInnerTexts()).slice(0,6).every(v=>v==='••••'));

      if(width===320 || width===1440){
        const now=new Date().toISOString();
        for(const item of [CATALOGUE[1],CATALOGUE[3]]){
          store.put('instruments',item);
          store.put('positions',createPosition({quantity:'10',averageCost:'55000',direction:'short',account:'第二账户'},item.id));
          if(item.currency==='USDT')store.put('quotes',{id:item.id,instrumentId:item.id,price:'123456.78',
            currency:item.currency,asOf:now,receivedAt:now,quality:'fresh',changePercent:'-10.25',source:'fixture'});
        }
        await page.reload();
        await locate('.ph-caveat').filter({hasText:'1 只暂无报价'}).waitFor();
        assert.equal(await locate('.ph-row').last().locator('.ph-stamp').count(),0);
        await button('USDT').click();
        await locate('.ph-total').filter({hasText:'1,234,567.80'}).waitFor();
        assert.equal(await locate('.ph-row').count(),1);
        assert.match(await locate('.ph-cap').innerText(),/多空/);
        if(width===1440)await page.setViewportSize({width:650,height:800});
        await fits();
        for(const field of ['.ph-total','.ph-marketValue .ph-amount','.ph-profit .ph-amount','.ph-row .ph-change']){
          assert.ok(await locate(field).first().evaluate(el=>{
            const range=document.createRange();
            range.selectNodeContents(el);
            return range.getBoundingClientRect().height<=Number.parseFloat(getComputedStyle(el).lineHeight)+2;
          }),field+' wraps');
        }
        await locate('.ph-line').click();
        assert.match(await locate('.ph-detail').innerText(),/1,234,567.80/);
        await button('隐藏金额和数量').click();
        assert.equal(await locate('.ph-amount,.ph-total[data-long]').count(),0);
        assert.doesNotMatch(await locate('.ph-detail').innerText(),/1,234,567.80/);
      }
      assert.deepEqual(errors,[]);
      assert.equal(writes.length,3);
      console.log('Passed',width,height);
    } finally {
      await context.close();
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      await service.waitForRequests();
      store.close();
    }
  }
} finally {await browser.close();}
