/** Full built asset flows on loopback, with a new isolated book per device. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import express from 'express';
import {createApplication} from '../server/app.ts';
import {Store} from '../server/store.ts';
import {benchmark} from '../shared/index-plans.ts';

const {values}=parseArgs({options:{screenshots:{type:'string'},webkit:{type:'boolean'},layout:{type:'boolean'}}});
const pw=await import(process.env.FINANCE_PLAYWRIGHT_MODULE??'playwright');
const browser=await (values.webkit?pw.webkit:pw.chromium).launch();
const at=new Date('2026-11-18T12:00:00Z'),day=n=>new Date(+at-n*86400000).toISOString().slice(0,10);
const names=['示例中证500ETF联接A','示例灵活配置混合型基金C','示例科创50ETF联接A','示例中证银行ETF联接C',
  '示例中证全指证券公司指数证券投资基金A','示例中证1000ETF联接A','示例上证指数ETF联接A','示例中证红利ETF联接B','示例平衡债券A'];
const fetchImpl=async input=>{
  const url=new URL(String(input));
  assert.equal(url.origin,'https://www.csindex.com.cn');
  const b=benchmark(url.searchParams.get('indexCode'));
  assert(b);
  return Response.json({code:'200',success:true,data:Array.from({length:30},(_,i)=>({
    tradeDate:day(29-i).replaceAll('-',''),indexCode:b.code,indexNameCnAll:b.fullName,
    close:i===29?4000:Math.round(3750+9*i+Math.sin(i*.74)*57+Math.cos(i*.3)*38),
  }))});
};
function seed(store) {
  for(const [i,name] of names.entries()) {
    const id='test-'+i,code='0004'+String(i).padStart(2,'0');
    const offset=i>=7?1:0;
    const rows=Array.from({length:22},(_,n)=>{
      const value=(1.37+i*.045+n*.002+.053*Math.sin(n*.71+i*.3)+.018*Math.cos(n*2+i*.4)).toFixed(4);
      return {day:day(n+offset),value,change:null};
    });
    const quantity=3250-i*368;
    const totalCost=String((quantity*Number(rows[0].value)+(i%2?1:-1)*(i*16+42.5)).toFixed(2));
    const anchor=rows[3];
    store.put('fundHoldings',{id,account:'示例账户',code,name,units:String(quantity),version:1,anchor,totalCost,
      amount:String((quantity*Number(anchor.value)).toFixed(2)),updatedAt:new Date(+at-3*86400000).toISOString()});
    store.put('fundNav',{id:code,rows,checkedAt:at.toISOString()});
  }
  store.put('channels',{id:'example',name:'模拟投递',kind:'email',enabled:true,version:1,config:{preview:true}});
  store.put('meta',{id:'scheduler',lastTickAt:at.toISOString()});
  store.put('meta',{id:'poll',at:at.toISOString()});
}
try {
  for(const [width,height] of [[1440,900],[390,844],[1366,768],[360,640],[320,568],[844,390],[1280,650],[1920,1080]]) {
    const store=new Store();seed(store);
    const app=express();
    const service=createApplication({store,publicBasePath:'/finance',staticDir:resolve('dist'),now:()=>at,fetchImpl,serverAiKey:''});
    service.book.capture();
    app.use('/finance',service.app);
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    const root='http://127.0.0.1:'+server.address().port+'/finance/';
    const phone=width<=900;
    const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',serviceWorkers:'block',isMobile:phone,hasTouch:phone,reducedMotion:'reduce'});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      if(route.request().url().startsWith(root))return route.continue();
      errors.push('external');return route.abort();
    });
    await page.addInitScript(({time,theme})=>{Date.now=()=>time;localStorage.setItem('finance-theme',theme);},
      {time:+at,theme:width===1366||width===360?'midnight':width===844?'forest':'paper'});
    page.setDefaultTimeout(6000);
    const find=s=>page.locator(s);
    const button=name=>page.getByRole('button',{name,exact:true});
    const pick=name=>find('.pf-switch button').filter({hasText:name}).click();
    const capture=async(name)=>{
      if(values.screenshots)await page.screenshot({path:join(values.screenshots,name+'-'+width+'.png')});
      const box=await page.evaluate(()=>{
        const q=s=>document.querySelector(s);
        const bottom=el=>Math.ceil(el?.getBoundingClientRect().bottom??0);
        const targets=[...document.querySelectorAll('.ph,.pf-sheet,.modal,.modal__body,.pf-positions>button,.pf-level-inputs,.pf-timeline>div,.pf-switch,.ph-heading,.pf-dialog form,.pf-overview')];
        const collision=[...document.querySelectorAll('.pf-positions button')].some(button=>{
          const row=button.getBoundingClientRect();
          return [...button.children].some(child=>{
            const cell=child.getBoundingClientRect();
            return cell.bottom>row.bottom+.5||cell.top<row.top-.5;
          });
        });
        return {width:innerWidth,collision,over:document.documentElement.scrollWidth-innerWidth,
          clipped:targets.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>el.className).slice(0,4),
          total:bottom(q('.ph-total')),last:bottom(q('.pf-positions button:last-child')??q('.ph-list tbody:last-child')),
          panel:bottom(q('.pf-effects')??q('.pf-steps')),fold:innerHeight};
      });
      console.log(name,JSON.stringify(box));
      if(!values.layout){
        assert.ok(box.over<=1,name+' overflows');
        assert.equal(box.collision,false,name+' row collision');
        assert.deepEqual(box.clipped,[],name+' clipped');
        if(width>=1024&&name==='overview')assert.ok(Math.max(box.last,box.panel)<=height+1);
        if(width===390&&name==='table')assert.ok(box.last<=height-64);
      }
    };
    try {
      await page.goto(root);
      await find('.pf-positions button').first().waitFor();
      await find('.pf-break-title span').filter({hasText:'自录入'}).waitFor();
      await capture('overview');
      const total=await find('.ph-total').innerText();
      assert.equal(await find('.pf-positions button').count(),9);
      await button('实录市值').click();
      await find('.pf-cross').press('ArrowLeft');
      assert.match(await find('.pf-cross output').innerText(),/录入/);
      await button('份额回看').click();
      await pick('点位');
      await find('.pf-index-quote .pf-headline strong').filter({hasText:'4,000.00'}).waitFor();
      await capture('levels');
      assert.equal(await find('.pf-tickers button').count(),7);
      assert.equal(await find('.pf-timeline>div').count(),5);
      await button('试算与提醒').click();
      await find('.pf-plan-editor').waitFor();
      await capture('plan');
      assert.equal(store.list('indexPlans').length,0);
      if(!values.layout&&(width===390||width===1440||width===320)) {
        await button('用当前点位').click();
        await page.getByLabel('基准点位').fill(' 5000 ');
        assert.equal(await button('更新下方档位').isDisabled(),true);
        await page.getByLabel('第1档点位').fill('3740');
        await page.getByLabel('第1档点位').press('Enter');
        assert.equal(await button('启用站内提醒').isEnabled(),true);
        assert.equal(store.list('indexPlans').length,0);
        await button('用当前点位').click();
        await page.getByLabel('总预算（元，可选）').fill('1000');
        await button('更新下方档位').click();
        assert.equal(await page.getByLabel('第3档计划金额').inputValue(),'333.34');
        await page.getByLabel('第1档点位').fill('4100');
        assert.equal(await button('启用站内提醒').isDisabled(),true);
        await page.getByLabel('第1档点位').fill('3800');
        await page.getByLabel('通知方式').selectOption('example');
        await button('启用预览提醒').click();
        await find('.pf-plan-editor').waitFor({state:'detached'});
        await button('编辑计划').click();
        await page.getByLabel('第1档点位').fill('3701');
        const original=service.indices.plans()[0];
        service.indices.disable(original.id,original.version);
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
        await button('已核对，保留本次输入').waitFor();
        assert.equal(await page.getByLabel('第1档点位').inputValue(),'3701');
        assert.equal(await button('启用预览提醒').isDisabled(),true);
        await button('已核对，保留本次输入').click();
        await button('启用预览提醒').click();
        await button('暂停').click();
        await button('重新启用').waitFor();
        assert.equal(store.list('indexPlans')[0].enabled,false);
        assert.equal(store.list('events').length,0);
      }else await button('取消').click();
      await pick('明细');
      await capture('table');
      if(!values.layout&&width<641){
        const names=await find('.ph-line b').allTextContents();
        for(const metric of ['盈亏','最近一期','持有']){
          await button(metric).click();
          assert.deepEqual(await find('.ph-line b').allTextContents(),names);
          await capture('table-'+metric);
        }
      }
      await pick('总览');
      if(!values.layout && (width===390||width===1440||width===320)){
        await find('.ph-tools .ph-import').click();
        await page.getByRole('button',{name:/记一笔买卖/}).click();
        await find('.pf-pick button').first().click();
        await button('卖出').click();
        await page.getByRole('button',{name:/全部卖出/}).click();
        await find('.pf-preview').filter({hasText:'已实现盈亏'}).waitFor();
        await button('关闭对话框').click();
        assert.equal(store.list('fundFills').length,0);
        await find('.pf-positions button').first().click();
        await find('.pf-detail').waitFor();
        await capture('detail');
        await find('.pf-detail-actions .button--primary').click();
        await page.getByLabel('净申购金额（不含费用）').fill('1000');
        await page.getByLabel('费用（元）',{exact:true}).fill('1.20');
        await capture('buy');
        await button('确认登记买入').click();
        await find('.pf-fund-form').waitFor({state:'detached'});
        await find('.pf-breakdown dd').nth(1).filter({hasText:'+1,001.20'}).waitFor();
        assert.notEqual(await find('.ph-total').innerText(),total);
        await button('基金流水').click();
        await button('撤销登记').click();
        await button('确认撤销').click();
        await find('.ph-total').filter({hasText:total}).waitFor();
        await button('隐藏金额和数量').click();
        assert.equal(await find('.pf-cross').count(),0);
        assert.equal(await find('.ph-total').innerText(),'••••');
        await button('提醒').click();
        await page.getByRole('button',{name:/指数点位提醒/}).click();
        await find('.pf-index-head').waitFor();
        assert.equal(await find('.pf-basis-mark').count(),0);
        await button('显示金额和数量').click();
        await button('设置').click();
        await find('.pf-prefs').waitFor();
        await capture('settings');
        await find('.pf-prefs button[data-layout=table]').click();
        await button('绿涨红跌').click();
        await button('关闭对话框').click();
        await page.reload();
        await find('.ph-list').waitFor();
        assert.equal(await find('.ph').getAttribute('data-red-up'),null);
      }
      assert.deepEqual(errors,[]);
    }catch(error){
      if(values.screenshots)await page.screenshot({path:join(values.screenshots,'failed-'+width+'.png')});
      console.error(errors);
      throw error;
    }finally{
      await context.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await service.waitForRequests();store.close();
    }
  }
}finally{await browser.close();}
