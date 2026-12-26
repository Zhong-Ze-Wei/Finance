import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { generateVAPIDKeys } from 'web-push';
import type { Channel, Delivery, EventRecord } from '../shared/contracts.ts';
import type { PushKind } from '../shared/channels.ts';
import { Store } from './store.ts';
import { createDeliveryService, enqueueEvent, redactChannel, validateChannel } from './notifications.ts';
import { publicDeviceKey, validateDeviceBinding } from './device-push.ts';
import { checkMemberChannel } from './member-policy.ts';
import { matchTelegram, pairingRequest, sendPush } from './push-channels.ts';

const at = new Date('2026-11-20T12:00:00Z');
const token = 'x'.repeat(32);
const bot = '123456:'+token;
const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='+token;
const event = (c:Channel): EventRecord => ({
  id:'sensitive-id',kind:'rule',occurredAt:at.toISOString(),channelIds:[c.id,c.id],
  title:'private-title',body:'private-amount',evidence:{internal:'private-evidence'},
});
type Example = [Exclude<PushKind,'webpush'>,string,string,object,object];
const examples: Example[] = [
  ['pushplus',token,'https://www.pushplus.plus/send',{code:200,data:'serial'},{code:401}],
  ['serverchan','SCT'+token,'https://sctapi.ftqq.com/SCT'+token+'.send',{code:0,data:{errno:0}},{code:0,data:{errno:100}}],
  ['serverchan','sctp12t'+token,'https://12.push.ft07.com/send/sctp12t'+token+'.send',{code:0},{code:403}],
  ['wecom',hook,hook,{errcode:0},{errcode:40013}],
  ['bark','https://api.day.app/'+token+'/example-text','https://api.day.app/push',{code:200},{code:400}],
  ['ntfy',token,'https://ntfy.sh/',{event:'message',id:'receipt'},{event:'error',id:'error'}],
  ['telegram',bot,'https://api.telegram.org/bot'+bot+'/sendMessage',{ok:true},{ok:false}],
];

async function sendOnce(channel:Channel, fetchImpl:typeof fetch, options:{demo?:boolean;test?:boolean;store?:Store}={}) {
  const store = options.store ?? new Store();
  try {
    store.put('channels',channel);
    const request = event(channel);
    if (options.test) request.kind='test';
    enqueueEvent(store,request);
    await createDeliveryService({store,isDemo:()=>!!options.demo,now:()=>at,fetchImpl,allowPrivateWebhooks:true}).drain();
    const all = store.list<Delivery>('deliveries');
    assert.equal(all.length,1);
    assert.ok(!JSON.stringify(store.list('deliveryAttempts')).includes(token));
    return all[0];
  } finally { if (!options.store) store.close(); }
}

for (const [kind,secret,url,ok,rejected] of examples) {
  test(kind+' '+new URL(url).hostname+' locks destinations, hides credentials and checks the actual receipt',async()=>{
    const c = validateChannel({kind,config:{secret,destination:'-2024001',extra:'sensitive',url:'http://localhost'}});
    checkMemberChannel(c);
    const safe = redactChannel(c);
    assert.ok(!JSON.stringify(safe).includes(token));
    assert.doesNotMatch(JSON.stringify(safe),/sensitive|localhost|-2024001/);
    assert.equal(safe.config.secretConfigured,true);
    assert.deepEqual(validateChannel({config:{secret:'',destination:''}},c).config,c.config);
    assert.throws(()=>validateChannel({kind:'webhook',config:{url:'https://example.org'}},c),/类型/);
    let calls=0;
    const delivery = await sendOnce(c,async (target,init)=>{
      assert.equal(String(target),url);
      assert.equal(init?.method,'POST');
      assert.equal(init?.redirect,'manual');
      const raw=String(init!.body);
      assert.doesNotMatch(raw,/sensitive-id|private-|example-text/);
      assert.match(raw,/持仓观察/);
      const payload=JSON.parse(raw);
      if (kind==='telegram') assert.equal(payload.chat_id,'-2024001');
      if (kind==='wecom') assert.equal(payload.msgtype,'text');
      if (kind==='pushplus') assert.equal(payload.template,'txt');
      if (kind==='bark') assert.equal(payload.device_key,token);
      if (kind==='ntfy') assert.equal(payload.topic,token);
      calls++;
      return Response.json(ok);
    });
    assert.equal(calls,1);
    assert.equal(delivery.status,'accepted');
    assert.ok(delivery.acceptedAt);
    assert.equal((await sendOnce(c,async()=>Response.json({...rejected,error:token}))).status,'failed');
    assert.equal((await sendOnce(c,async()=>Response.json({message:token}))).status,'unknown');
    const detailed = validateChannel({config:{details:true,link:true}},c);
    let body='';
    await sendOnce(detailed,async(_,init)=>{body=String(init?.body);return Response.json(ok);});
    assert.equal(body.includes('private-amount'),kind!=='ntfy');
    assert.ok(body.includes('https://www.zz-home.site/finance/?notifications=records'));
    assert.doesNotMatch(body,/sensitive-id|private-evidence/);
    await sendOnce(detailed,async(_,init)=>{body=String(init?.body);return Response.json(ok);},{test:true});
    assert.doesNotMatch(body,/private-|sensitive-id/);
    assert.match(body,/连接测试/);
    assert.ok(body.includes('https://www.zz-home.site/finance/?notifications=channels'));
  });
}

test('refuse non-provider targets, redirects, malformed credentials, and unsafe member channels',async()=>{
  for (const [kind,secret] of [
    ['wecom',hook+'&extra=1'],['wecom',hook.replace('qq.com','qq.com.example.org')],['bark','https://api.day.app.evil/'+token],
    ['ntfy','public'],['ntfy','https://example.org/'+token],['telegram',bot+'/getUpdates'],['serverchan','sctp12x'+token],['pushplus','https://example.org'],
  ]) assert.throws(()=>validateChannel({kind,config:{secret,destination:'2'}}));
  assert.throws(()=>checkMemberChannel(validateChannel({kind:'webhook',config:{url:'https://example.org'}})));
  const c=validateChannel({kind:'wecom',config:{secret:hook}});
  for(const [status,expected] of [[302,'failed'],[403,'failed'],[408,'unknown'],[502,'unknown'],[504,'unknown'],[429,'pending'],[503,'pending']] as const) {
    const d = await sendOnce(c,async()=>new Response(token,{status,headers:{location:'https://example.org'}}));
    assert.equal(d.status,expected);
  }
  assert.equal((await sendOnce(c,async()=>{throw new Error(hook);})).status,'unknown');
  let called=false;
  assert.equal((await sendOnce(c,async()=>{called=true;throw new Error();},{demo:true})).status,'preview');
  assert.equal(called,false);
});

test('Web Push uses the workspace key, encrypts a private notification, rejects forged hosts and reports expired devices',async t=>{
  const store=new Store(), other=new Store();
  t.after(()=>{store.close();other.close();});
  const applicationKey=publicDeviceKey(store);
  assert.equal(publicDeviceKey(store),applicationKey);
  assert.notEqual(publicDeviceKey(other),applicationKey);
  const keys={p256dh:generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url')};
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/'+token,keys};
  const c=validateChannel({kind:'webpush',config:{subscription,applicationKey,details:true}});
  checkMemberChannel(c);
  validateDeviceBinding(store,c);
  const padded = Object.fromEntries(Object.entries(keys).map(([key,v])=>[key,Buffer.from(v,'base64url').toString('base64')]));
  const normal = validateChannel({config:{subscription:{...subscription,keys:padded}}},c);
  assert.deepEqual(normal.config.subscription,subscription);
  for(const bad of [{...keys,auth:keys.auth+'A'},{...keys,p256dh:'A'.repeat(87)},{...keys,auth:keys.auth+'='}]) {
    assert.throws(()=>validateChannel({config:{subscription:{...subscription,keys:bad}}},c),/不完整/);
  }
  assert.deepEqual(redactChannel(c).config,{secretConfigured:false,destinationConfigured:false,deviceConfigured:true,details:false,link:false});
  assert.throws(()=>validateDeviceBinding(other,c),/工作区/);
  for (const endpoint of ['https://localhost/'+token,'https://web.push.apple.com.example.org/'+token,
    'https://fcm.googleapis.com:8888/fcm/send/'+token,'https://evil@fcm.googleapis.com/fcm/send/'+token,
    'https://fcm.googleapis.com/v1/'+token,'http://web.push.apple.com/'+token,'https://example.org/?url='+subscription.endpoint]) {
    assert.throws(()=>validateChannel({config:{subscription:{endpoint,keys}}},c),/推送地址/);
  }
  for (const prefix of ['https://web.push.apple.com/','https://updates.push.services.mozilla.com/wpush/v2/','https://wns2-am3p.notify.windows.com/w/?token=']) {
    assert.doesNotThrow(()=>validateChannel({config:{subscription:{endpoint:prefix+token,keys}}},c));
  }
  let outbound:RequestInit|undefined, endpoint='';
  const d = await sendOnce(c,async(url,options)=>{outbound=options;endpoint=String(url);return new Response(null,{status:201});},{store});
  assert.equal(d.status,'accepted');
  assert.equal(endpoint,subscription.endpoint);
  assert.match(new Headers(outbound?.headers).get('authorization')!,/^vapid /);
  assert.equal(new Headers(outbound?.headers).get('content-encoding'),'aes128gcm');
  assert.ok(outbound?.body instanceof Uint8Array);
  assert.doesNotMatch(Buffer.from(outbound.body).toString(),/private|持仓观察/);
  assert.throws(()=>validateDeviceBinding(store,{...c,id:'duplicate'}),/已接入/);
  const expire={...c,id:'expired'};
  store.remove('events','sensitive-id');
  store.remove('deliveries',d.id);
  const gone=await sendOnce(expire,async()=>new Response('',{status:410}),{store});
  assert.equal(gone.status,'failed');
  assert.match(gone.lastError!,/重新连接/);
});

test('Telegram pairing matches only a fresh private challenge without confirming or returning unrelated updates',async()=>{
  const phrase='/start finance_'+'d'.repeat(24);
  const entry=(id:number,age:number,type='private',text=phrase)=>({message:{chat:{id,type},text,date:at.getTime()/1000-age}});
  const match = (result:object[])=>matchTelegram(pairingRequest({secret:bot,phrase}),at,async(url,init)=>{
    assert.equal(url,'https://api.telegram.org/bot'+bot+'/getUpdates');
    assert.equal('offset' in JSON.parse(String(init?.body)),false);
    return Response.json({ok:true,result});
  });
  const ignored=[entry(-1,0,'group'),entry(2,601),entry(3,0,'private','unrelated')];
  await assert.rejects(match(ignored),/唯一/);
  await assert.rejects(match([entry(9,0),entry(4,0)]),/唯一/);
  assert.deepEqual(await match([...ignored,entry(4,10)]),{destination:'4'});
  await assert.rejects(matchTelegram(pairingRequest({secret:bot,phrase}),at,async()=>{throw new Error(bot);}),/无法读取/);
});

test('PushPlus sends local recovery guidance, never the remote diagnostic or token', async()=>{
  const channel=validateChannel({kind:'pushplus',config:{secret:token}});
  for (const [code,hint] of [[903,'令牌无效'],[905,'实名认证'],[404,'消息规则']] as const) {
    const result=await sendOnce(channel,async()=>Response.json({code,msg:token,data:token}),{test:true});
    assert.equal(result.status,'failed');
    assert.ok(result.lastError?.includes(hint));
    assert.doesNotMatch(JSON.stringify(result),new RegExp(token));
  }
});

test('PushPlus 900 stops this channel through Shanghai midnight, even across service instances',async t=>{
  const store=new Store();t.after(()=>store.close());
  const channel=validateChannel({kind:'pushplus',config:{secret:token}});
  const other=validateChannel({kind:'pushplus',config:{secret:'z'.repeat(32)}});
  const limited=await sendOnce(channel,async()=>Response.json({code:900,data:token}),{store});
  assert.equal(limited.status,'failed');
  assert.match(limited.lastError??'',/今日暂停/);
  assert.ok(!JSON.stringify(store.list('meta')).includes(token));
  let sent=0;
  const send=async()=>{sent++;return Response.json({code:200});};
  const attempt=(c:Channel,at:Date)=>sendPush(store,'pushplus',c,event(c),send,at);
  assert.equal((await attempt(channel,new Date('2026-11-20T15:59:59Z'))).status,'failed');
  assert.equal(sent,0);
  assert.equal((await attempt(other,at)).status,'accepted');
  assert.equal((await attempt(channel,new Date('2026-11-20T16:00:00Z'))).status,'accepted');
  assert.equal(sent,2);
});

test('A pending notification cannot move to a changed destination',async t=>{
  const store=new Store();t.after(()=>store.close());
  const channel=validateChannel({kind:'pushplus',config:{secret:token}});
  store.put('channels',channel);
  enqueueEvent(store,event(channel));
  store.put('channels',validateChannel({config:{secret:'y'.repeat(32)}},channel));
  let called=false;
  await createDeliveryService({store,isDemo:()=>false,now:()=>at,fetchImpl:async()=>{called=true;return Response.json({code:200});}}).drain();
  assert.equal(called,false);
  assert.equal(store.list<Delivery>('deliveries')[0].status,'failed');
});
