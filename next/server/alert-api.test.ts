import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { publicBasePath } from './public-path.ts';
import { alertDeliveryCurlExample } from '../web/alert-api-example.ts';

const token='external-alert-regression-private-token';
test('public mount validation accepts root/nested paths and rejects untrusted URL forms',()=>{
  for(const [input,output] of [['',''],['/',''],['/finance/','/finance'],['/apps/finance','/apps/finance']]) assert.equal(publicBasePath(input),output);
  for(const input of ['https://evil.example','//evil.example','/../elsewhere','/finance?x=1','/finance#x','finance','/a%2fb','/a\\b','/a//b']) assert.throws(()=>publicBasePath(input));
});

test('external alerts expose usable query URLs behind a proxy and replay after channel removal without another delivery',async()=>{
  const store=new Store();let calls=0;
  const services=createApplication({store,token,publicBasePath:'/finance/',fetchImpl:(async()=>{calls++;throw new Error('No network in API regression');}) as typeof fetch});
  const proxy=express();proxy.use('/finance',services.app);
  const server=proxy.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  async function request(path:string,method='GET',body?:unknown,headers:Record<string,string>={}) {
    const response=await fetch(new URL(path,origin),{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json() as any,headers:response.headers};
  }
  try {
    const base='/finance/api/v1';
    const channel=await request(base+'/channels','POST',{name:'API preview',kind:'email',config:{preview:true}});assert.equal(channel.status,201);
    const payload={title:'external fixture',body:'no real notification',channelIds:[channel.data.id,channel.data.id]};
    const malformed=await request(base+'/alerts','POST',undefined,{'Idempotency-Key':'empty-body','Content-Type':'text/plain'});
    assert.equal(malformed.status,400);
    assert.equal(malformed.data.code,'ALERT_INPUT');
    const first=await request(base+'/alerts','POST',payload,{'Idempotency-Key':'proxy-case','X-Forwarded-Prefix':'//evil.example'});
    assert.equal(first.status,202);assert.ok(first.data.deliveriesUrl.startsWith(base+'/events/'));assert.equal(first.headers.get('Location'),first.data.deliveriesUrl);
    const pending=await request(first.data.deliveriesUrl);assert.equal(pending.status,200);assert.equal(pending.data.deliveries.length,1);assert.equal(pending.data.deliveries[0].status,'pending');
    await services.deliveries.drain();
    const delivered=await request(first.data.deliveriesUrl);assert.equal(delivered.data.deliveries[0].status,'preview');assert.equal(delivered.data.attempts.length,1);
    const disabled=await request(base+`/channels/${channel.data.id}`,'PATCH',{version:1,enabled:false});
    assert.equal(disabled.status,200);
    const unavailable=await request(base+'/alerts','POST',payload,{'Idempotency-Key':'disabled-channel'});
    assert.equal(unavailable.status,409);
    assert.equal(unavailable.data.code,'CHANNEL_UNAVAILABLE');
    assert.deepEqual((await request(base+'/alerts','POST',payload,{'Idempotency-Key':'proxy-case'})).data,first.data);
    assert.equal((await request(base+`/channels/${channel.data.id}?version=2`,'DELETE')).status,200);
    const replay=await request(base+'/alerts','POST',payload,{'Idempotency-Key':'proxy-case'});
    assert.equal(replay.status,202);assert.deepEqual(replay.data,first.data);
    assert.equal((await request(base+'/alerts','POST',{...payload,body:'different'},{'Idempotency-Key':'proxy-case'})).status,409);
    assert.equal((await request(base+'/alerts','POST',payload,{'Idempotency-Key':'new-key'})).status,400);
    assert.equal((await request(base+'/events/missing/deliveries')).status,404);
    const schema=await request(base+'/openapi.json');assert.equal(schema.data.servers[0].url,base);
    const created = schema.data.paths['/alerts'].post.responses['202'];
    assert.equal(created.headers.Location.schema.type, 'string');
    assert.deepEqual(created.content['application/json'].schema.required, Object.keys(first.data));
    const deliverySchema = schema.data.paths['/events/{id}/deliveries'].get.responses['200'].content['application/json'].schema;
    assert.deepEqual(deliverySchema.required, Object.keys(delivered.data));
    assert.ok(deliverySchema.properties.deliveries.items.properties.status.enum.includes(delivered.data.deliveries[0].status));
    assert.equal((await request(first.data.deliveriesUrl,'GET',undefined,{Authorization:''})).status,401);
    assert.equal(store.list('events').length,1);assert.equal(store.list('deliveries').length,1);assert.equal(store.list('deliveryAttempts').length,1);assert.equal(calls,0);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('delivery lookup example keeps the response path on the Finance origin', () => {
  const lookup = alertDeliveryCurlExample('https://example.test/finance/');
  assert.ok(lookup.includes("'https://example.test/'"));
  assert.ok(lookup.includes('"\${FINANCE_DELIVERIES_PATH#/}"'));
  assert.ok(lookup.includes('Bearer $FINANCE_API_TOKEN'));
  assert.ok(!lookup.includes('--location'));
});
