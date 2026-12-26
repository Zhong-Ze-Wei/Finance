// Isolated browser acceptance on the same mount as production. No real logins or delivery calls.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { generateVAPIDKeys } from 'web-push';
import { Store } from '../server/store.ts';
import { createApplication } from '../server/app.ts';

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const mount = '/finance/';
const build = new URL('../dist/',import.meta.url);
assert.ok(readFileSync(new URL('index.html',build),'utf8').includes(mount+'assets/'), 'Build with npm run build -- --base=/finance/ first.');
const browser = await chromium.launch({headless:true});
const now = () => new Date('2026-11-18T14:30:00Z');
const code = '000105';

async function verify(width,height) {
  const store = new Store();
  store.put('fundHoldings',{id:'example',code,name:'示例中证500ETF联接A',account:'测试账户',units:'1500',totalCost:'1700',
    anchor:{day:'2026-11-16',value:'1.01',change:null},version:1,updatedAt:now().toISOString()});
  store.put('fundNav',{id:code,checkedAt:now().toISOString(),rows:[
    {day:'2026-11-18',value:'1.07',change:'3.51'},{day:'2026-11-17',value:'1.03',change:'-0.92'},
  ]});
  const calls = [];
  const fetchImpl = async (input,options={})=>{
    const url = new URL(input);
    if(url.hostname==='www.csindex.com.cn')return Response.json({code:'200',success:true,data:[
      {indexCode:'000905',indexNameCnAll:'中证小盘500指数',tradeDate:'20261118',close:4100},
    ]});
    if(options.method!=='POST')return new Response(null,{status:503});
    calls.push(url.hostname);
    if(url.hostname==='fcm.googleapis.com')return new Response(null,{status:201});
    if(url.hostname==='www.pushplus.plus')return Response.json({code:905});
    throw new Error('Unexpected provider');
  };
  const services = createApplication({store,now,fetchImpl,publicBasePath:mount});
  const site=express();
  let upgrading=true;
  site.get(mount+'old',(_req,res)=>res.type('html').send('<title>Old shell</title>'));
  site.get(mount+'finance-shell.js',(_req,res,next)=>{
    if(upgrading)res.type('js').send('self.addEventListener("install",e=>e.waitUntil(self.skipWaiting()))');
    else next();
  });
  site.use(mount,services.app);
  const server=site.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+mount;
  const context=await browser.newContext({viewport:{width,height},isMobile:width<600,hasTouch:width<600});
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(keys=>{
    window.prompts=0;
    window.Notification=class {
      static permission='default';
      static async requestPermission(){ window.prompts++; this.permission='granted';return 'granted'; }
    };
    const manager={
      async getSubscription(){return this.sub??null;},
      async subscribe({userVisibleOnly,applicationServerKey}){
        if(!userVisibleOnly || applicationServerKey.length!==65)throw new Error('Missing options');
        this.sub={options:{applicationServerKey:applicationServerKey.buffer},
          toJSON:()=>({endpoint:'https://fcm.googleapis.com/fcm/send/syntheticBrowserToken',keys})};
        return this.sub;
      },
    };
    Object.defineProperty(ServiceWorkerRegistration.prototype,'pushManager',{get:()=>manager});
  },{p256dh:generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url')});
  const click=name=>page.getByRole('button',{name,exact:typeof name==='string'}).last().click();
  async function checkLayout() {
    const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '[role=dialog],.modal__body,.settings__body,.nc-choice,.nc-funds,.nc-steps,.nc-reminder-nav',
    )].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.className));
    assert.deepEqual(overflow,[]);
  }
  try {
    await page.goto(base+'old');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('./finance-shell.js');await navigator.serviceWorker.ready;});
    upgrading=false;
    await page.goto(base+'?notifications=channels');
    await page.locator('.nc-catalog').waitFor();
    await checkLayout();
    await click(/本机通知/);
    assert.equal(await page.evaluate(()=>window.prompts),0);
    await click('允许通知并测试');
    await page.getByText(/服务已受理，请到接收/).waitFor();
    assert.equal(await page.evaluate(()=>window.prompts),1);
    await click('返回通知渠道');
    await click('添加渠道');
    await click(/微信 · PushPlus/);
    await page.getByRole('link',{name:'实名认证'}).waitFor();
    await checkLayout();
    const token=randomBytes(16).toString('hex');
    await page.getByLabel('PushPlus 令牌').fill(token);
    await click('保存并测试');
    await page.getByText(/PushPlus 需要实名认证/).first().waitFor();
    await click('编辑配置');
    assert.equal(await page.getByLabel(/PushPlus 令牌/).inputValue(),'');
    await click('返回通知渠道');
    await page.goto(base+'?notifications=records');
    await page.getByRole('tab',{name:/触发记录/,selected:true}).waitFor();
    await checkLayout();
    await click('通知渠道');
    await page.locator('.channel-grid').waitFor();
    assert.equal(await page.getByRole('dialog').count(),1);
    await page.keyboard.press('Escape');
    await page.getByRole('tab',{name:/触发记录/,selected:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    await page.goto(base+'#holdings');
    await click(/全部账户持仓波动/);
    await page.locator('.nc-funds summary').click();
    await page.locator('.nc-funds').getByRole('checkbox',{name:'本机通知'}).check();
    await click('保存基金通知');
    await page.getByText(/下次公布新净值/).waitFor();
    await checkLayout();
    await click(/指数点位提醒/);
    await click('试算与提醒');
    await click('添加通知渠道');
    await click(/Bark/);
    await page.getByLabel('设备地址或密钥').fill('https://api.day.app/'+'x'.repeat(22)+'/example');
    await click('仅保存');
    await page.getByText(/到点后通过 Bark/).waitFor();
    await click('启用到点通知');
    await page.getByText('编辑计划',{exact:true}).waitFor();
    assert.equal(store.get('channels',store.list('indexPlans')[0].channelId).kind,'bark');
    store.remove('fundHoldings','example');
    await page.goto(base+'?notifications=channels');
    await page.locator('.nc-funds summary').click();
    await page.locator('.nc-funds').getByRole('checkbox',{name:'本机通知'}).uncheck();
    await click('关闭外发');
    await page.locator('.nc-funds').waitFor({state:'hidden'});
    await page.getByText('基金波动外发已关闭。').waitFor();
    assert.equal(store.get('prefs','portfolio-movement').fundChannels,undefined);
    assert.equal(await page.evaluate(secret=>JSON.stringify([sessionStorage,localStorage,document.body.innerText]).includes(secret),token),false);
    assert.deepEqual(calls,['fcm.googleapis.com','www.pushplus.plus']);
    assert.deepEqual(errors,[]);
    console.log('Isolated channel flows passed at',width,height);
  } finally {
    await context.close();
    server.closeAllConnections();server.close();
    await services.waitForRequests();store.close();
  }
}

try {
  for (const [width,height] of [[320,568],[390,844],[844,390],[1366,768]]) await verify(width,height);
} finally {await browser.close();}
