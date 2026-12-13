import { checkEmailJs, sendEmailJs } from './emailjs.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Channel, Delivery, EventRecord } from '../shared/contracts.ts';
import { createDeliveryService,enqueueEvent,redactChannel,validateChannel } from './notifications.ts';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import type { AddressInfo } from 'node:net';

const config={transport:'emailjs',preview:false,serviceId:'service_fixture',templateId:'template_fixture',publicKey:'public-fixture-secret',privateKey:'private-fixture-secret',to:'fixture@example.test'};
const mail=():Channel=>({...validateChannel({name:'legacy template',kind:'email',config}),id:'email'});
const at='2026-11-16T00:00:00.000Z';
const event=(id='event',channelIds=['email']):EventRecord=>({id,kind:'external',title:'test <img>\r\nsubject',body:'One & two\n<script>no</script>',occurredAt:at,channelIds,evidence:{}});

test('EmailJS account check uses only history, and requires both service and template to match', async () => {
  let calls=0;
  const history: typeof fetch = async (target, init) => {
    calls++;
    const url=new URL(String(target));
    assert.equal(url.pathname,'/api/v1.1/history');
    assert.equal(url.searchParams.get('accessToken'),config.privateKey);
    assert.equal(init?.redirect,'error');
    return Response.json({rows:[{result:1,service_id:config.serviceId,template_id:'other',template_params:{secret:'private history'}}]});
  };
  assert.deepEqual(await checkEmailJs(config,history),{status:'verified',matchingSuccessfulSend:false});
  assert.deepEqual(await checkEmailJs({...config,privateKey:''},history),{status:'private_key_missing'});
  assert.equal(calls,1);
  assert.deepEqual(await checkEmailJs(config,async()=>Response.json({rows:[{result:1,original_service_id:config.serviceId,template_id:config.templateId}]})),{status:'verified',matchingSuccessfulSend:true});
  assert.deepEqual(await checkEmailJs(config,async()=>new Response('forbidden',{status:403,headers:{'cf-mitigated':'challenge'}})),{status:'unavailable'});
});

test('channel account check is authenticated, versioned and throttled without storing email history',async()=>{
  const store=new Store(), token='isolated-email-check-token';
  store.put('channels',mail());
  let external=0;
  const {app}=createApplication({store,token,now:()=>new Date(at),fetchImpl:async(target)=>{
    external++;assert.match(String(target),/^https:\/\/api.emailjs.com\/api\/v1.1\/history\?/);
    return Response.json({rows:[{result:1,service_id:config.serviceId,template_id:config.templateId,template_params:'never return me'}]});
  }});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/channels/email/emailjs-check`;
  const request=(version:number,authenticated=true)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(authenticated?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify({version})});
  try {
    await (await request(1,false)).body?.cancel();
    assert.equal((await request(2)).status,409);
    assert.equal(external,0);
    const response=await request(1);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{status:'verified',matchingSuccessfulSend:true,checkedAt:at});
    assert.equal((await request(1)).status,429);
    assert.equal(external,1);
    assert.equal(store.list('events').length,0);
    assert.equal(store.list('deliveries').length,0);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('EmailJS settings validate, redact both keys, preserve blank edits and reject invalid recipient or transport',()=>{
  const channel=mail(),safe=redactChannel(channel);
  for(const key of ['publicKey','privateKey']){assert.equal(safe.config[key],'');assert.equal(safe.config[key+'Configured'],true);assert.equal(validateChannel({config:{[key]:''}},channel).config[key],config[key as keyof typeof config]);}
  assert.equal(channel.config.from,undefined,'EmailJS uses the configured template sender, not a fabricated SMTP sender');
  assert.throws(()=>validateChannel({kind:'email',config:{...config,publicKey:''}}),/publicKey/);
  assert.throws(()=>validateChannel({kind:'email',config:{...config,to:'a@b\r\nBcc:x@y'}}),/邮箱/);
  assert.throws(()=>validateChannel({kind:'email',config:{...config,transport:'unrecognized'}}),/邮件服务/);
});

test('server EmailJS delivery reuses legacy variables, escapes HTML and accepts only a documented successful receipt',async()=>{
  const store=new Store();store.put('channels',mail());enqueueEvent(store,event());let calls=0;
  try {
    const service=createDeliveryService({store,isDemo:()=>false,now:()=>new Date(at),fetchImpl:(async(url,init)=>{
      calls++;assert.equal(url,'https://api.emailjs.com/api/v1.0/email/send');assert.equal(init?.redirect,'error');
      const body=JSON.parse(String(init?.body));assert.equal(body.user_id,config.publicKey);assert.equal(body.accessToken,config.privateKey);
      assert.equal(body.service_id,config.serviceId);assert.equal(body.template_id,config.templateId);assert.equal(body.template_params.to_email,config.to);
      assert.ok(!/[\r\n]/.test(body.template_params.subject));assert.match(body.template_params.message,/&lt;script&gt;no&lt;\/script&gt;/);assert.match(body.template_params.message,/&amp;/);assert.match(body.template_params.message,/<br>/);assert.ok(!body.template_params.message.includes('<img>'));
      return new Response('OK',{status:200});
    }) as typeof fetch});
    await service.drain();await service.drain();assert.equal(calls,1);
    const delivery=store.get<Delivery>('deliveries','event:email')!;assert.equal(delivery.status,'accepted');assert.equal(delivery.acceptedAt,at);assert.equal(delivery.messageId,undefined);
    assert.ok(!JSON.stringify(store.list('deliveryAttempts')).includes(config.publicKey));
  }finally{store.close();}
});

test('EmailJS protocol failures are explicit, non-browser restrictions permanent, transient failures retry and timeout stays unknown',async()=>{
  const cases:[number,string,string][]=[[403,'API calls are disabled for non-browser applications '+config.privateKey,'failed'],[429,'limited','pending'],[503,'temporary','pending'],[200,'','unknown'],[200,'<html>proxy page</html>','unknown']];
  for(const [status,body,expected] of cases){
    const store=new Store();store.put('channels',mail());enqueueEvent(store,event());
    try{await createDeliveryService({store,isDemo:()=>false,now:()=>new Date(at),fetchImpl:(async()=>new Response(body,{status})) as typeof fetch}).drain();
      const d=store.get<Delivery>('deliveries','event:email')!;assert.equal(d.status,expected);assert.ok(!JSON.stringify(d).includes(config.privateKey));if(status===403)assert.match(d.lastError!,/服务器调用/);
    }finally{store.close();}
  }
  const store=new Store();store.put('channels',mail());enqueueEvent(store,event());let calls=0;
  try{const service=createDeliveryService({store,isDemo:()=>false,now:()=>new Date(at),fetchImpl:(async()=>{calls++;throw new DOMException('timeout','TimeoutError');}) as typeof fetch});await service.drain();await service.drain();assert.equal(calls,1);assert.equal(store.get<Delivery>('deliveries','event:email')?.status,'unknown');}finally{store.close();}
});

test('EmailJS account rate limit survives worker recreation and postpones other channels without consuming an attempt',async()=>{
  const store=new Store();store.put('channels',mail());store.put('channels',{...mail(),id:'email2'});enqueueEvent(store,event('one'));enqueueEvent(store,event('two',['email2']));
  let clock=Date.parse(at),calls=0;const options={store,isDemo:()=>false,now:()=>new Date(clock),fetchImpl:(async()=>{calls++;return new Response('OK');}) as typeof fetch};
  try{await createDeliveryService(options).drain();assert.equal(calls,1);assert.equal(store.get<Delivery>('deliveries','two:email2')?.attempts,0);
    clock+=1000;await createDeliveryService(options).drain();assert.equal(calls,1);
    clock+=100;await createDeliveryService(options).drain();assert.equal(calls,2);assert.equal(store.get<Delivery>('deliveries','two:email2')?.status,'accepted');
  }finally{store.close();}
});

test('EmailJS preview and disabled channel never make provider calls',async()=>{
  for(const mode of ['preview','demo','disabled']){const store=new Store();const c=mail();if(mode==='preview')c.config.preview=true;if(mode==='disabled')c.enabled=false;store.put('channels',c);enqueueEvent(store,event());let calls=0;
    try{await createDeliveryService({store,isDemo:()=>mode==='demo',now:()=>new Date(at),fetchImpl:(async()=>{calls++;throw new Error('must not send');}) as typeof fetch}).drain();assert.equal(calls,0);assert.equal(store.get<Delivery>('deliveries','event:email')?.status,mode==='disabled'?'failed':'preview');}finally{store.close();}
  }
});

test('EmailJS HTTP creation, editing and export never expose either key and preserve saved keys on blank edit',async()=>{
  const store=new Store(),{app}=createApplication({store});const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  try{
    const response=await fetch(origin+'/channels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'EmailJS fixture',kind:'email',config})});assert.equal(response.status,201);
    const channel=await response.json() as Channel;assert.equal(channel.config.publicKey,'');assert.equal(channel.config.privateKey,'');
    const edit=await fetch(origin+'/channels/'+channel.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:channel.version,config:{...channel.config,publicKey:'',privateKey:''}})});assert.equal(edit.status,200);await edit.body?.cancel();
    assert.equal(store.get<Channel>('channels',channel.id)?.config.privateKey,config.privateKey);assert.equal(store.get<Channel>('channels',channel.id)?.config.publicKey,config.publicKey);
    for(const path of ['/channels','/dashboard','/export']){const body=await (await fetch(origin+path)).text();assert.ok(!body.includes(config.publicKey),path);assert.ok(!body.includes(config.privateKey),path);}
    const cleared = await fetch(origin + '/channels/' + channel.id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: channel.version + 1, config: { privateKey: null } }),
    });
    assert.equal(cleared.status, 200);
    const updated = await cleared.json() as Channel;
    assert.equal(updated.config.privateKeyConfigured, false);
    const stored = store.get<Channel>('channels', channel.id)!;
    assert.equal(stored.config.privateKey, undefined);
    assert.equal(stored.config.publicKey, config.publicKey);
    const provider = (async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(Object.hasOwn(body, 'accessToken'), false);
      assert.equal(body.user_id, config.publicKey);
      return new Response('OK');
    }) satisfies typeof fetch;
    assert.equal((await sendEmailJs(stored.config, 'fixture', 'body', provider)).status, 'accepted');
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('EmailJS 403 explains actionable rejection categories without revealing the provider body', async () => {
  const cases = [
    { body: 'API calls are disabled for non-browser applications', key: '', hint: /启用非浏览器/ },
    { body: 'Invalid accessToken', key: 'fixture', hint: /拒绝了 Private Key/ },
    { body: 'Origin is not allowed', key: 'fixture', hint: /拒绝了请求来源/ },
    { body: 'Forbidden', key: '', hint: /未配置 Private Key/ },
    { body: 'Forbidden', key: 'fixture', hint: /回执未说明具体原因/ },
    { body: 'reCAPTCHA verification failed', key: 'fixture', hint: /模板要求人机验证/ },
    { body: '<html>Forbidden</html>', key: 'fixture', hint: /上游安全验证拦截/, headers: {'cf-mitigated':'challenge'} },
  ];
  for (const item of cases) {
    await assert.rejects(sendEmailJs({ ...config, privateKey: item.key }, 'test', 'test',
      async () => new Response(item.body + ' secret-provider-data', { status: 403, headers: item.headers })), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, item.hint);
      assert.doesNotMatch(error.message, /secret-provider-data/);
      assert.equal((error as Error & { permanent: boolean }).permanent, true);
      return true;
    });
  }
});

test('concurrent mail connection tests share a receipt; cooldown, config edits and pending requests do not duplicate sends', async () => {
  const store = new Store();
  const channel = mail();
  store.put('channels', channel);
  let clock = Date.parse(at), calls = 0;
  let received!: () => void, finish!: (response: Response) => void;
  const entered = new Promise<void>(resolve => { received = resolve; });
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const { app } = createApplication({store, now:()=>new Date(clock), fetchImpl:async () => {
    if (++calls === 1) { received(); return delayed; }
    return new Response('OK');
  }});
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve => server.once('listening',resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/channels/email/test`;
  const send = async (version: number) => {
    const r = await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version})});
    assert.equal(r.status,200);
    return r.json() as Promise<{event:EventRecord;reused:boolean;deliveries:Delivery[]}>;
  };
  try {
    const firstRequest = send(channel.version);
    await entered;
    const concurrent = await send(channel.version);
    assert.equal(concurrent.reused,true);
    assert.equal(concurrent.deliveries[0].status,'sending');
    assert.equal(calls,1);
    assert.equal(store.list('events',{kind:'test'}).length,1);
    finish(new Response('OK'));
    const first = await firstRequest;
    assert.equal(first.reused,false);
    assert.equal(first.event.id,concurrent.event.id);
    clock+=1150;
    const replay = await send(channel.version);
    assert.equal(replay.reused,true);
    assert.equal(replay.event.id,first.event.id);
    assert.equal(replay.deliveries[0].status,'accepted');
    assert.equal(calls,1);
    clock+=30_000;
    const second = await send(channel.version);
    assert.notEqual(second.event.id,first.event.id);
    assert.equal(second.reused,false);
    assert.equal(calls,2);
    clock+=1150;
    store.put('channels',{...channel,version:channel.version+1});
    const afterEdit = await send(channel.version+1);
    assert.equal(afterEdit.reused,false);
    assert.equal(calls,3);
    store.put('deliveries',{...first.deliveries[0],status:'failed'});
    const retryUrl = new URL(`/api/v1/deliveries/${encodeURIComponent(first.deliveries[0].id)}/retry`,url);
    const outdated = await fetch(retryUrl,{method:'POST'});
    assert.equal(outdated.status,409);
    assert.equal((await outdated.json()).code,'TEST_CONFIGURATION_CHANGED');
    assert.equal(calls,3);
  } finally {
    finish(new Response('OK'));
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

test('queued connection tests using an edited channel never send under the new settings',async()=>{
  const store = new Store(), channel = mail();
  store.put('channels', {...channel,version:channel.version+1});
  const record: EventRecord = {...event(),kind:'test',evidence:{test:true,channelVersion:channel.version}};
  enqueueEvent(store,record);
  let calls=0;
  try {
    await createDeliveryService({store,isDemo:()=>false,now:()=>new Date(at),fetchImpl:async()=>{calls++;return new Response('OK');}}).drain();
    assert.equal(calls,0);
    const outcome=store.get<Delivery>('deliveries','event:email')!;
    assert.equal(outcome.status,'failed');
    assert.equal(outcome.attempts,0);
    assert.match(outcome.lastError!,/渠道配置已更改/);
  } finally {store.close();}
});
