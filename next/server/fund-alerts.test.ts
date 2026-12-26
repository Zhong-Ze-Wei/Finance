import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApplication } from './app.ts';
import { Store } from './store.ts';
import type { Channel, Delivery, EventRecord } from '../shared/contracts.ts';
import { validateChannel } from './notifications.ts';
import { chooseFundChannels } from './fund-alerts.ts';

const at=new Date('2026-11-18T14:30:00.000Z');
const code='000105';
const secret='x'.repeat(32);
const previous = {day:'2026-11-17', value:'1', change:'0'};
function setup(change='-2.00', distribution=false) {
  const store=new Store();
  const calls:string[]=[];
  const fetchImpl:typeof fetch=async(url,init)=>{
    if (String(url).startsWith('https://api.fund.eastmoney.com/')) {
      return Response.json({ErrCode:0,Data:{FCODE:code,LSJZList:[
        {FSRQ:'2026-11-18',DWJZ:'0.98',JZZZL:change,...(distribution&&{FHFCZ:'distribution'})},
        {FSRQ:previous.day,DWJZ:previous.value,JZZZL:'0'},
      ]}});
    }
    calls.push(String(init?.body));
    return Response.json({code:200});
  };
  const app=createApplication({store,fetchImpl,now:()=>at});
  const c=validateChannel({kind:'pushplus',config:{secret}});
  store.put('channels',c);
  store.put('fundNav',{id:code,rows:[previous],checkedAt:'2026-11-17T12:00:00Z'});
  for (const account of ['A','B']) {
    store.put('fundHoldings',{id:account,account,code,name:'示例联接基金',anchor:previous,units:'100',version:1,updatedAt:'2026-11-17T13:30:00Z'});
  }
  const prefs={id:'portfolio-movement',version:1,threshold:2,fundChannels:[{id:c.id,version:c.version}]};
  return {...app,c,store,calls,prefs};
}

test('基金波动通过用户选择的渠道发送，同码跨账户、并发刷新和重启不重复',async t=>{
  const {store,funds,prefs,deliveries,calls}=setup();
  t.after(()=>store.close());
  store.put('prefs',prefs);
  await Promise.all([funds.refresh(),funds.refresh()]);
  await deliveries.drain();
  await funds.refresh();
  await deliveries.drain();
  const events=store.list<EventRecord>('events');
  assert.equal(events.length,1);
  assert.equal(events[0].kind,'movement');
  assert.match(events[0].body,/-2.00%/);
  assert.equal(calls.length,1);
  assert.doesNotMatch(calls[0],/示例联接基金|2.00%|000105/);
  assert.equal(store.list<Delivery>('deliveries')[0].status,'accepted');
});

test('没有选择、首次同步、同日修订、分红、未达到阈值和变更渠道时跳过',async()=>{
  for(const mode of ['opt-out','first','correction','distribution','small','edited','off','inactive']){
    const {store,funds,prefs,c}=setup(mode==='small'?'1.99':'+2.10',mode==='distribution');
    try {
      if (mode!=='opt-out')store.put('prefs',prefs);
      if (mode==='first')store.remove('fundNav',code);
      if (mode==='correction')store.put('fundNav',{id:code,rows:[{...previous,day:'2026-11-18'}],checkedAt:'2026-11-18T11:00:00Z'});
      if (mode==='edited')store.put('channels',validateChannel({config:{details:true}},c));
      if (mode==='off')store.put('prefs',{...prefs,threshold:0});
      await funds.refresh(()=>mode!=='inactive');
      assert.equal(store.list('events').length,0,mode);
      if (mode!=='inactive') assert.equal(store.get<{rows:{day:string}[]}>('fundNav',code)?.rows[0].day,'2026-11-18');
    } finally {store.close();}
  }
});

test('基金波动撤销授权时取消待发，未选和预览渠道不能代发',async t=>{
  const {store,funds,prefs,deliveries,calls}=setup('');
  t.after(()=>store.close());
  const preview=store.put('channels',validateChannel({kind:'email',config:{preview:true}}));
  assert.throws(()=>chooseFundChannels(store,[{id:preview.id,version:preview.version}]));
  assert.throws(()=>chooseFundChannels(store,[...prefs.fundChannels,...prefs.fundChannels]));
  store.put('prefs',prefs);
  await funds.refresh();
  assert.equal(store.list('events').length,1);
  store.put('prefs',{...prefs,version:2,fundChannels:[]});
  await deliveries.drain();
  assert.equal(store.list<Delivery>('deliveries')[0].status,'failed');
  assert.equal(calls.length,0);
});

test('API checks versions and deletion guards, tests once, redacts exports, and exposes movement records',async t=>{
  const {app,store,c,calls,prefs,funds}=setup();
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();store.close();});
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/v1';
  const write=(path:string,body:unknown,method='POST')=>fetch(base+path,{method,body:JSON.stringify(body),headers:{'Content-Type':'application/json'}});
  const device=await write('/channels/device-key',{});
  const keys=await device.json() as {publicKey:string};
  assert.deepEqual(Object.keys(keys),['publicKey']);
  const creation=await write('/channels',{kind:'ntfy',config:{secret:'y'.repeat(32)}});
  assert.equal(creation.status,201);
  const channel=await creation.json() as Channel;
  assert.equal(channel.config.secretConfigured,true);
  const path='/channels/'+c.id;
  for (let i=0;i<2;i++)assert.equal((await write(path+'/test',{version:c.version})).status,200);
  assert.equal(calls.length,1);
  const save=(version:number,items:unknown)=>write('/portfolio/movement',{version,threshold:2,fundChannels:items},'PATCH');
  assert.equal((await save(0,[{id:c.id,version:10}])).status,409);
  assert.equal((await save(0,prefs.fundChannels)).status,200);
  assert.equal((await save(0,[])).status,409);
  assert.equal((await fetch(base+path+'?version=1',{method:'DELETE'})).status,409);
  await funds.refresh();
  assert.match(await (await fetch(base+'/events?kind=movement')).text(),/示例联接基金/);
  for(const resource of ['/channels','/dashboard','/export']){
    const response=await fetch(base+resource);
    assert.equal(response.status,200);
    const text=await response.text();
    assert.doesNotMatch(text,/x{32}|y{32}/);
    assert.ok(!text.includes(keys.publicKey));
  }
  assert.equal((await save(1,[])).status,200);
  assert.equal((await fetch(base+path+'?version=1',{method:'DELETE'})).status,200);
});

test('更换收件方后，必须重新绑定并人工核对才能重试旧基金波动通知',async t=>{
  const {app,store,funds,prefs,c,calls,deliveries}=setup();
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();store.close();});
  store.put('prefs',prefs);
  await funds.refresh();
  const replacement=store.put('channels',validateChannel({config:{secret:'y'.repeat(32)}},c));
  await deliveries.drain();
  const [delivery]=store.list<Delivery>('deliveries');
  assert.equal(delivery.status,'failed');
  assert.equal(calls.length,0);
  const expected={attempts:delivery.attempts,status:delivery.status,channelVersion:replacement.version};
  const retry=(body:object)=>fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+
    '/api/v1/deliveries/'+encodeURIComponent(delivery.id)+'/retry',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
  assert.equal((await retry({expected})).status,409);
  store.put('prefs',{...prefs,version:2,fundChannels:[{id:c.id,version:replacement.version}]});
  assert.equal((await retry({})).status,409);
  assert.equal((await retry({expected})).status,200);
  assert.equal(calls.length,1);
  assert.equal(JSON.parse(calls[0]).token,replacement.config.secret);
  assert.equal(store.list<Delivery>('deliveries')[0].status,'accepted');
});

test('Telegram validates the draft before reserving a lookup slot and never returns unrelated updates',async t=>{
  const store=new Store();
  let lookups=0;
  const phrase='/start finance_'+'e'.repeat(24);
  const {app}=createApplication({store, now:()=>at,fetchImpl:async()=>{
    lookups++;
    return Response.json({ok:true,result:[{message:{date:+at/1000,text:phrase,chat:{type:'private',id:999}}}]});
  }});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();store.close();});
  const post=(secret:string)=>fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/v1/channels/telegram-match',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret,phrase}),
  });
  assert.equal((await post('invalid')).status,400);
  assert.deepEqual(await (await post('123456:'+secret)).json(),{destination:'999'});
  assert.equal((await post('123456:'+secret)).status,429);
  assert.equal(lookups,1);
});
