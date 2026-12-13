import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Delivery, EventPage, EventRecord } from '../shared/contracts.ts';
import { createApplication } from './app.ts';
import { eventHistoryPage, deliveryIssueCount, eventView, updateEventView } from './event-history.ts';
import { Store } from './store.ts';
import { EventHistoryReader, type EventHistory, type EventQuery } from '../web/event-history.ts';

function event(index: number, kind: EventRecord['kind'] = 'rule'): EventRecord {
  return { id: `event-${String(index).padStart(4,'0')}`, kind, title: `测试 ${index}`, body: '隔离测试记录', occurredAt: new Date(Date.UTC(2026,10,1,0,Math.floor(index/3))).toISOString(), evidence: {}, channelIds: [] };
}
function putDelivery(store: Store, eventId: string, status: Delivery['status'], channelId = 'mail') {
  store.put<Delivery>('deliveries', { id: `${eventId}:${channelId}`, eventId, channelId, status, attempts: 1, nextAttemptAt: '2026-11-01T00:00:00.000Z', preview: 'private mail body', lastError: 'private diagnostic' });
}

test('reading and archiving are reversible versioned metadata, independent of delivery and rule evidence',()=>{
 const s=new Store(),now=new Date('2026-11-17T00:00:00Z');try{
  s.put('events',event(1));putDelivery(s,event(1).id,'failed');const original=s.list('events'),deliveries=s.list('deliveries');
  const initial=eventView(s,event(1).id);assert.equal(initial.version,0);assert.equal(s.list('eventViews').length,0,'reading metadata does not mark read');
  const read=updateEventView(s,event(1).id,{version:0,read:true},now);assert.equal(read.version,1);
  assert.throws(()=>updateEventView(s,event(1).id,{version:0,archived:true},now),/其他页面/);
  const archived=updateEventView(s,event(1).id,{version:1,archived:true},now);assert.equal(archived.read,true);
  assert.equal(eventHistoryPage(s,{view:'inbox'}).events.length,0);assert.equal(eventHistoryPage(s,{view:'archived',delivery:'issues'}).events.length,1);assert.equal(deliveryIssueCount(s),1);
  const restored=updateEventView(s,event(1).id,{version:2,archived:false,read:false},now);assert.equal(restored.version,3);assert.equal(eventHistoryPage(s,{view:'unread'}).events.length,1);
  assert.equal(updateEventView(s,event(1).id,{version:3,read:false},now).version,3,'idempotent no-op does not advance revision');
  assert.deepEqual(s.list('events'),original);assert.deepEqual(s.list('deliveries'),deliveries);assert.equal(s.list('deliveryAttempts').length,0);
 }finally{s.close();}
});

test('reading filters apply before page bounds and cannot reuse another reading-view cursor',()=>{
 const s=new Store(),now=new Date();try{
  for(let i=0;i<50;i++){s.put('events',event(i));if(i>=3)updateEventView(s,event(i).id,{version:0,read:true},now);}
  const first=eventHistoryPage(s,{view:'unread',limit:'2'});assert.deepEqual(first.events.map(e=>e.id),[event(2).id,event(1).id]);
  assert.deepEqual(first.views?.map(v=>v.read),[false,false]);
  const second=eventHistoryPage(s,{view:'unread',limit:'2',cursor:first.nextCursor});assert.deepEqual(second.events.map(e=>e.id),[event(0).id]);
  assert.throws(()=>eventHistoryPage(s,{view:'inbox',cursor:first.nextCursor}),/翻页位置/);
  for(const input of [{version:0,read:'true'},{version:-1,read:true},{version:0},{read:true}])assert.throws(()=>updateEventView(s,event(0).id,input,now));
  assert.throws(()=>updateEventView(s,'missing',{version:0,read:true},now),/不存在/);assert.throws(()=>eventHistoryPage(s,{view:['unread']}),/筛选无效/);
 }finally{s.close();}
});

test('event-view HTTP API persists state with conflict protection without outbound delivery',async()=>{
 const s=new Store();s.put('events',event(1));let outbound=0;
 const {app}=createApplication({store:s,fetchImpl:(async()=>{outbound++;throw new Error('No network');}) as typeof fetch});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/events/${event(1).id}/view`;
 try{
  assert.equal((await (await fetch(url)).json()).read,false);
  const patch=(value:unknown)=>fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  const saved=await patch({version:0,read:true});assert.equal(saved.status,200);assert.equal((await saved.json()).read,true);
  assert.equal((await patch({version:0,archived:true})).status,409);assert.equal((await patch({version:1,archived:true})).status,200);
  assert.equal((await (await fetch(url)).json()).archived,true);assert.equal(outbound,0);assert.equal(s.list('deliveries').length,0);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));s.close();}
});

test('event pages traverse beyond 1000 records with tied timestamps and concurrent new arrivals', () => {
  const store = new Store();
  try {
    store.transaction(()=>{for(let i=0;i<1031;i++) store.put('events',event(i));});
    const legacy=eventHistoryPage(store,{}); assert.equal(legacy.events.length,1000); assert.ok(legacy.nextCursor);
    let page=eventHistoryPage(store,{limit:'20'}); const ids=page.events.map(e=>e.id);
    store.put('events',event(2000)); // new head must not shift the older page boundaries
    while(page.nextCursor){ page=eventHistoryPage(store,{limit:'20',cursor:page.nextCursor}); ids.push(...page.events.map(e=>e.id)); }
    assert.equal(ids.length,1031); assert.equal(new Set(ids).size,1031);
    assert.deepEqual(ids,Array.from({length:1031},(_,i)=>event(1030-i).id));
    assert.equal(eventHistoryPage(store,{limit:'20'}).events[0].id,event(2000).id);
  } finally { store.close(); }
});

test('filters apply before pagination and old issue cards have all channel statuses without message payloads', () => {
  const store = new Store();
  try {
    for(let i=0;i<250;i++){store.put('events',event(i,i%2?'report':'rule'));putDelivery(store,event(i).id,'accepted');}
    putDelivery(store,event(0).id,'failed'); putDelivery(store,event(0).id,'unknown','backup');
    putDelivery(store,event(0).id,'accepted','second'); putDelivery(store,event(1).id,'failed');
    assert.equal(deliveryIssueCount(store),3);
    const page=eventHistoryPage(store,{limit:'1',delivery:'issues'});
    assert.equal(page.events[0].id,event(1).id); assert.ok(page.nextCursor);
    const older=eventHistoryPage(store,{limit:'1',delivery:'issues',cursor:page.nextCursor});
    assert.equal(older.events[0].id,event(0).id); assert.equal(older.nextCursor,null); assert.equal(older.deliveries.length,3);
    assert.deepEqual(older.deliveries.map(d=>d.status).sort(),['accepted','failed','unknown']);
    assert.ok(older.deliveries.every(d=>d.eventId===event(0).id));
    assert.ok(older.deliveries.every(d=>Object.keys(d).sort().join(',')==='channelId,eventId,id,status'));
    assert.equal(eventHistoryPage(store,{limit:'20',delivery:'issues',kind:'rule'}).events.length,1);
    const mail=eventHistoryPage(store,{limit:'1',delivery:'issues',channelId:'mail'});
    assert.ok(mail.nextCursor);
    assert.deepEqual(mail.events.map(e=>e.id),[event(1).id]);
    assert.deepEqual(eventHistoryPage(store,{delivery:'issues',channelId:'mail',cursor:mail.nextCursor}).events.map(e=>e.id),[event(0).id]);
    assert.equal(eventHistoryPage(store,{delivery:'issues',channelId:'second'}).events.length,0,'accepted channel must not match another channel failure');
    assert.deepEqual(eventHistoryPage(store,{delivery:'issues',channelId:'backup'}).events.map(e=>e.id),[event(0).id]);
    assert.throws(()=>eventHistoryPage(store,{delivery:'issues',channelId:'backup',cursor:mail.nextCursor}),/翻页位置无效/);
    assert.throws(()=>eventHistoryPage(store,{channelId:['mail']}),/渠道筛选无效/);
    assert.throws(()=>eventHistoryPage(store,{limit:'20',delivery:'issues',kind:'rule',cursor:page.nextCursor}),/翻页位置无效/);
    assert.throws(()=>eventHistoryPage(store,{limit:'20',cursor:page.nextCursor}),/翻页位置无效/);
    assert.deepEqual(eventHistoryPage(store,{kind:'test'}),{events:[],deliveries:[],nextCursor:null,views:[]});
  } finally {store.close();}
});

test('issue summaries expose the recorded latest attempt and only the HTTP code from a failure', () => {
  const store = new Store();
  try {
    const record = event(1, 'external');
    store.put('events', record);
    const delivery = {id:`${record.id}:mail`,eventId:record.id,channelId:'mail',status:'failed' as const,attempts:2,
      nextAttemptAt:record.occurredAt,lastError:'EmailJS 返回 HTTP 403，private diagnostic',preview:'private mail body'};
    store.put('deliveries',delivery);
    const at = '2026-11-18T01:00:00.000Z';
    store.put('deliveryAttempts',{...delivery,id:`${delivery.id}:attempt:1`,deliveryId:delivery.id,attempts:1,at:record.occurredAt});
    const expected = {id:delivery.id,eventId:record.id,channelId:'mail',status:'failed',failureHttpStatus:'403'};
    assert.deepEqual(eventHistoryPage(store,{delivery:'issues'}).deliveries,[expected]);
    store.put('deliveryAttempts',{...delivery,id:`${delivery.id}:attempt:2`,deliveryId:delivery.id,at});
    assert.deepEqual(eventHistoryPage(store,{delivery:'issues'}).deliveries,[{...expected,lastAttemptAt:at}]);
    store.put('deliveries',{...delivery,status:'unknown'});
    const {failureHttpStatus: _http, ...unknown} = expected;
    assert.deepEqual(eventHistoryPage(store,{delivery:'issues'}).deliveries,[{...unknown,status:'unknown',lastAttemptAt:at}]);
  } finally { store.close(); }
});

test('history API validates queries, requires authentication and counts issues outside dashboard windows', async () => {
  const store=new Store(), token='isolated-events-test-token'; let outbound=0;
  for(let i=0;i<250;i++){store.put('events',event(i));putDelivery(store,event(i).id,i===0?'failed':i===1?'unknown':'accepted');}
  const {app}=createApplication({store,token,fetchImpl:(async()=>{outbound++;throw new Error('No upstream in history tests');}) as typeof fetch});
  const server=app.listen(0,'127.0.0.1'); await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function request(path:string,authenticated=true){const response=await fetch(origin+path,{headers:authenticated?{Authorization:`Bearer ${token}`}:{}});return {status:response.status,body:await response.json() as any};}
  try {
    assert.equal((await request('/events?limit=20',false)).status,401);
    const dashboard=(await request('/dashboard')).body;
    assert.equal(dashboard.events.length,100);assert.equal(dashboard.deliveries.length,200);assert.equal(dashboard.deliveryIssueCount,2);
    assert.equal(dashboard.activeDeliveryIssueCount,2);
    assert.equal(dashboard.deliveries.some((d:Delivery)=>d.status==='failed'||d.status==='unknown'),false);
    const page=await request('/events?limit=20&delivery=issues'); assert.equal(page.status,200); assert.equal(page.body.events.length,2);assert.equal(page.body.deliveries.length,2);
    for(const query of ['limit=0','limit=1001','limit=1.5','limit=wat','limit=1&limit=2','kind=invalid','kind=all&kind=rule','delivery=invalid','cursor=','cursor=not-json','cursor='+Buffer.from('[1,null,false,"invalid","id"]').toString('base64url')]) {
      assert.equal((await request(`/events?${query}`)).status,400,query);
    }
    assert.equal(outbound,0);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('dashboard and inbox separate active reminder failures from test and archived failures', async () => {
  const store = new Store();
  store.put('channels',{id:'mail',name:'邮件',kind:'email',enabled:true,config:{preview:true},version:1});
  for (const [index, kind, status] of [[1,'rule','failed'],[2,'report','unknown'],[3,'external','accepted'],[4,'test','unknown']] as const) {
    const record = event(index,kind);
    store.put('events',record);
    putDelivery(store,record.id,status);
  }
  const archive = (index: number, archived: boolean, version: number) => updateEventView(store,event(index).id,{version,archived},new Date());
  archive(2,true,0);
  const {app} = createApplication({store});
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const read = async (path: string) => (await fetch(root+path)).json() as Promise<any>;
  try {
    const dashboard = await read('/dashboard?history=ids');
    assert.equal(dashboard.deliveryIssueCount,3);
    assert.equal(dashboard.activeDeliveryIssueCount,1);
    assert.equal(dashboard.channels[0].activeDeliveryIssues,1);
    assert.deepEqual((await read('/events?kind=activity&view=inbox&delivery=issues')).events.map((e:EventRecord)=>e.id),[event(1).id]);
    assert.deepEqual((await read('/events?kind=test&view=all')).events.map((e:EventRecord)=>e.id),[event(4).id]);
    assert.deepEqual((await read('/events?kind=activity&view=archived&delivery=issues')).events.map((e:EventRecord)=>e.id),[event(2).id]);
    assert.equal((await read('/events?delivery=issues')).events.length,3,'existing API callers keep full history');
    const page = await read('/events?kind=activity&view=all&limit=1');
    assert.ok(page.nextCursor);
    assert.equal((await fetch(`${root}/events?kind=test&view=all&limit=1&cursor=${page.nextCursor}`)).status,400);
    archive(2,false,1);
    assert.equal((await read('/dashboard')).activeDeliveryIssueCount,2);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

function deferred<T>() {let resolve!:(value:T)=>void,reject!:(error:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const query:EventQuery={kind:'all',issues:false,cursor:null};
const page:EventPage={events:[event(1)],deliveries:[],nextCursor:'next-page'};

test('late page/filter responses are ignored and closing cancels publication', async () => {
  const first=deferred<EventPage>(),second=deferred<EventPage>(),changes:EventHistory[]=[],signals:AbortSignal[]=[];let call=0;
  const reader=new EventHistoryReader(state=>changes.push(state),(_path,options)=>{signals.push(options.signal as AbortSignal);return ++call===1?first.promise:second.promise;});
  const old=reader.load(query),latest=reader.load({...query,kind:'report'});
  assert.equal(signals[0].aborted,true);second.resolve(page);await latest;first.reject(new Error('stale failure'));await old;
  assert.equal(changes.at(-1)!.error,null);assert.match(changes.at(-1)!.key,/report/);
  const pending=deferred<EventPage>(),closedChanges:EventHistory[]=[];
  const closed=new EventHistoryReader(state=>closedChanges.push(state),()=>pending.promise),work=closed.load(query);
  closed.cancel();const count=closedChanges.length;pending.resolve(page);await work;assert.equal(closedChanges.length,count);
});

test('history errors preserve known same-page results but never show a different page as empty or current', async () => {
  let call=0;const changes:EventHistory[]=[],paths:string[]=[];
  const reader=new EventHistoryReader(state=>changes.push(state),async path=>{paths.push(path);if(++call===2||call===3)throw new Error('Temporarily unavailable');return page;});
  await reader.load(query);await reader.load(query);
  assert.equal(changes.at(-1)!.loaded,true);assert.equal(changes.at(-1)!.events.length,1);assert.ok(changes.at(-1)!.error);
  await reader.load({...query,cursor:'next-page'});
  assert.equal(changes.at(-1)!.loaded,false);assert.equal(changes.at(-1)!.events.length,0);assert.ok(changes.at(-1)!.error);
  await reader.load({...query,issues:true});assert.equal(changes.at(-1)!.error,null);
  assert.match(paths[0],/limit=20/);assert.match(paths[2],/cursor=next-page/);assert.match(paths[3],/delivery=issues/);
});
