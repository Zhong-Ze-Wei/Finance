import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { seedDemo } from './engine.ts';
import { createPosition, getSettings, saveSettings } from './domain.ts';
import { CATALOGUE } from './market.ts';
import type { Channel, Delivery, EventRecord, Position, Quote } from '../shared/contracts.ts';

const TOKEN = 'local-test-token-more-than-24-characters';
test('静态资源丢失时返回 404，页面导航仍使用首页', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-static-test-'));
  const store = new Store();
  try {
    await mkdir(join(directory, 'assets'));
    await mkdir(join(directory, '.brotli', 'assets'), { recursive: true });
    await writeFile(join(directory, 'index.html'), '<title>Finance fixture</title>');
    await writeFile(join(directory, 'assets/current.js'), 'export const ready = true;');
    const code = 'export const immutable = true;';
    const assetPath = '/assets/index-A1b2C3d4.js';
    await writeFile(join(directory, assetPath), code);
    await writeFile(join(directory, '.brotli', assetPath), brotliCompressSync(code));
    const { app } = createApplication({ store, staticDir: directory });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const asset = await fetch(origin + '/assets/current.js');
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('content-type') ?? '', /javascript/);
      assert.doesNotMatch(asset.headers.get('cache-control') ?? '', /immutable/);
      await asset.body?.cancel();
      const fingerprinted = await fetch(origin + assetPath, {headers:{'Accept-Encoding':'br;q=0, identity'}});
      assert.match(fingerprinted.headers.get('cache-control') ?? '', /immutable/);
      assert.match(fingerprinted.headers.get('vary') ?? '', /Accept-Encoding/i);
      assert.equal(fingerprinted.headers.get('content-encoding'), null);
      assert.equal(await fingerprinted.text(), code);
      const compressed = await fetch(origin + assetPath, {headers:{'Accept-Encoding':'br'}});
      assert.equal(compressed.headers.get('content-encoding'), 'br');
      assert.match(compressed.headers.get('content-type') ?? '', /javascript/);
      assert.match(compressed.headers.get('cache-control') ?? '', /immutable/);
      assert.match(compressed.headers.get('vary') ?? '', /Accept-Encoding/i);
      assert.equal(await compressed.text(), code);
      const head = await fetch(origin + assetPath, {method:'HEAD',headers:{'Accept-Encoding':'br'}});
      assert.equal(head.headers.get('content-encoding'), 'br');
      const range = await fetch(origin + assetPath, {headers:{'Accept-Encoding':'br',Range:'bytes=0-5'}});
      assert.equal(range.status, 206);
      assert.equal(range.headers.get('content-encoding'), null);
      assert.equal(await range.text(), 'export');
      const missing = await fetch(origin + '/assets/previous-report.js');
      assert.equal(missing.status, 404);
      assert.doesNotMatch(await missing.text(), /Finance fixture/);
      const route = await fetch(origin + '/some-client-route');
      assert.equal(route.status, 200);
      assert.equal(route.headers.get('cache-control'), 'no-store');
      assert.match(await route.text(), /Finance fixture/);
      const missingWorker = await fetch(origin + '/finance-shell.js');
      assert.equal(missingWorker.status, 404);
      await missingWorker.body?.cancel();
      await writeFile(join(directory, 'finance-shell.js'), 'self.addEventListener("fetch", () => {});');
      const worker = await fetch(origin + '/finance-shell.js');
      assert.equal(worker.status, 200);
      assert.match(worker.headers.get('content-type') ?? '', /javascript/);
      assert.equal(worker.headers.get('cache-control'), 'no-store');
      await worker.body?.cancel();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
async function fixture(loginPasswordHash?: string, alertApiToken?: string) {
  const store = new Store(); seedDemo(store);
  const services = createApplication({store, token: TOKEN, loginPasswordHash, alertApiToken, fetchImpl: (async () => { throw new Error('External network forbidden in API tests'); }) as typeof fetch});
  const server = services.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const request = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(url + path, {method, headers: {Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    return {status: response.status, data: await response.json() as any, headers: response.headers};
  };
  return {store, services, url, request, async close() { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }};
}

test('dashboard startup piggybacks only one visible saved chart for an authenticated client', async () => {
  const f=await fixture();
  try {
    const standard = (await f.request('/dashboard?history=ids')).data;
    assert.equal(standard.authenticationRequired,true);
    assert.equal(standard.initialChart,undefined);
    const selected=standard.positions[0];
    const bars=[{time:'2026-11-17T07:00:00.000Z',open:'1',high:'2',low:'1',close:'2'}];
    f.store.put('bars',{id:selected.instrumentId,bars,fetchedAt:new Date(Date.now()-7_200_000).toISOString()});
    const startup=await f.request('/dashboard?history=ids&initialChart='+encodeURIComponent(selected.id));
    assert.equal(startup.status,200);
    assert.equal(startup.data.initialChart.positionId,selected.id);
    assert.deepEqual(startup.data.initialChart.data.bars,bars);
    assert.match(startup.headers.get('cache-control')??'',/no-store/);
    assert.equal(startup.data.initialChart.current,false);
    assert.equal(startup.headers.get('content-encoding'),'gzip');
    assert.match(startup.headers.get('vary')??'',/Accept-Encoding/i);
    f.store.put('bars',{id:selected.instrumentId,bars,fetchedAt:new Date().toISOString()});
    const current=await f.request('/dashboard?history=ids&initialChart='+encodeURIComponent(selected.id), 'GET', undefined, {'Accept-Encoding':'gzip;q=0, identity'});
    assert.equal(current.data.initialChart.current,true);
    assert.equal(current.headers.get('content-encoding'),null);
    assert.deepEqual(current.data.initialChart.data.bars,bars);
    const anonymous=await fetch(f.url+'/dashboard?initialChart=');
    assert.equal(anonymous.status,401);
    assert.equal(anonymous.headers.get('content-encoding'),null);
    await anonymous.body?.cancel();
  } finally {await f.close();}
});

test('rule receipt lookup finds the latest persisted trigger including archived history', async () => {
  const f = await fixture(undefined, 'fixture-alert-receipts-only-0000');
  try {
    const [position, secondPosition] = (await f.request('/dashboard')).data.positions;
    const create = async (positionId:string) => {
      const response = await f.request('/rules','POST',{positionId,metric:'price',operator:'below',threshold:'100'});
      assert.equal(response.status,201);
      return response.data;
    };
    const rule = await create(position.id), other = await create(secondPosition.id);
    const path = '/rules/'+encodeURIComponent(rule.id)+'/latest-trigger';
    assert.deepEqual((await f.request(path)).data,{event:null});
    const occurredAt = '2026-11-17T03:00:00.000Z';
    const input:EventRecord = {id:'trigger:9',kind:'rule',ruleId:rule.id,positionId:position.id,title:'价格提醒',
      body:'历史触发条件',occurredAt,channelIds:[],evidence:{rule,value:'99',threshold:'100'}};
    const latest = {...input,id:'trigger:10',evidence:{...input.evidence,value:'98'}};
    const records:EventRecord[] = [input,latest,
      {...input,id:'trigger:other',ruleId:other.id,positionId:secondPosition.id,occurredAt:'2026-11-17T04:00:00.000Z'},
      {...input,id:'trigger:test',kind:'test',occurredAt:'2026-11-17T05:00:00.000Z'},
    ];
    for (const record of records) f.store.put('events',record);
    f.store.put('eventViews',{id:latest.id,read:true,archived:true,version:1,updatedAt:occurredAt});
    assert.equal((await f.request('/rules/'+rule.id,'PATCH',{threshold:'80',version:rule.version})).status,200);
    const lookup=await f.request(path);
    assert.equal(lookup.status,200);
    assert.match(lookup.headers.get('cache-control')??'',/no-store/);
    assert.deepEqual(lookup.data.event,latest);
    assert.equal((await f.request('/events/'+encodeURIComponent(latest.id)+'/view')).data.archived,true);
    assert.equal((await f.request('/rules/missing/latest-trigger')).status,404);
    const anonymous = await fetch(f.url+path);
    assert.equal(anonymous.status,401);
    await anonymous.body?.cancel();
    assert.equal((await f.request(path,'GET',undefined,{Authorization:'Bearer fixture-alert-receipts-only-0000'})).status,403);
    assert.equal(f.store.list('deliveries').length,0);
  } finally {await f.close();}
});

test('workspace startup sends compact real candles and previews while delivery history stays on demand', async () => {
  const f = await fixture();
  try {
    const standard = (await f.request('/dashboard?history=ids')).data;
    const [first, second] = standard.positions;
    assert.ok(first && second);
    const bars = Array.from({length:40}, (_, index) => {
      const time = new Date(Date.UTC(2026, 8, index + 1, 7)).toISOString();
      return {time, sessionDate:time.slice(0,10), open:'1.00001', high:'2.0500', low:'1', close:'1.00002', volume:'190000'};
    });
    const candles = bars.map(bar=>[bar.time,bar.open,bar.high,bar.low,bar.close,bar.sessionDate]);
    const fetchedAt = new Date().toISOString();
    for (const position of [first,second]) f.store.put('bars',{id:position.instrumentId,bars,fetchedAt});
    f.store.put('meta',{id:'board',version:1,order:[first.id,second.id],hiddenIds:[]});
    const event = {id:'workspace-preview-test',kind:'external',title:'测试',body:'仅在事件接口显示',occurredAt:fetchedAt,channelIds:[],evidence:{}};
    const delivery = {id:'workspace-preview-delivery',eventId:event.id,channelId:'demo:email',status:'pending',attempts:0,nextAttemptAt:fetchedAt};
    f.store.put('events',event);
    f.store.put('deliveries',delivery);
    const path = '/dashboard?view=workspace';
    const startup = (await f.request(path+'&initialChart='+encodeURIComponent(first.id))).data;
    assert.equal(startup.initialChart.positionId,first.id);
    assert.deepEqual(startup.initialChart.data.candles,candles);
    assert.equal(startup.initialChart.data.bars,undefined);
    assert.deepEqual(startup.dailyPreviews,{[second.id]:{candles:candles.slice(-32),cachedAt:fetchedAt}});
    assert.match(startup.recordsRevision,/^[a-f0-9]{64}$/);
    assert.deepEqual(startup.events,[]);
    assert.deepEqual(startup.deliveries,[]);
    assert.equal(startup.recentEventIds,undefined);
    assert.ok(startup.initialChart.data.technical.ema12);
    const deferred = (await f.request(path+'&initialChart='+encodeURIComponent(first.id)+'&technical=defer')).data;
    assert.equal(deferred.initialChart.data.technical,undefined);
    assert.deepEqual(deferred.initialChart.data.candles,candles);
    const positionPath = '/positions/'+encodeURIComponent(first.id);
    const slimChart = (await f.request(positionPath+'/bars?view=chart&technical=defer')).data;
    assert.equal(slimChart.technical,undefined);
    assert.deepEqual(slimChart.candles,candles);
    const chosen = path+'&initialChart='+encodeURIComponent(first.id)+'&technical=defer&chartDays=';
    const recent = (await f.request(chosen+'30')).data.initialChart;
    assert.equal(recent.partial,true);
    assert.match(recent.tailRevision,/^[a-f0-9]{64}$/);
    assert.deepEqual(recent.data.candles,candles.slice(-31));
    assert.equal((await f.request(chosen+'0')).data.initialChart.partial,undefined);
    assert.deepEqual((await f.request(chosen+'90')).data.initialChart.data.candles,candles);
    const continuation = positionPath+'/bars?view=chart&technical=defer&prefixBefore='+encodeURIComponent(bars[9].time)+'&tailRevision='+recent.tailRevision;
    const prefix = (await f.request(continuation)).data;
    assert.equal(prefix.prefix,true);
    assert.deepEqual([...prefix.candles,...recent.data.candles],candles);
    const corrected = bars.map((bar,index)=>index===9?{...bar,close:'1.00003'}:bar);
    f.store.put('bars',{id:first.instrumentId,bars:corrected,fetchedAt});
    const changed = (await f.request(continuation)).data;
    assert.equal(changed.prefix,undefined);
    assert.deepEqual(changed.candles[9],[corrected[9].time,corrected[9].open,corrected[9].high,corrected[9].low,corrected[9].close,corrected[9].sessionDate]);
    f.store.put('bars',{id:first.instrumentId,bars,fetchedAt});
    const indicators = await f.request(positionPath+'/daily-indicators');
    assert.equal(indicators.headers.get('cache-control'),'no-store');
    assert.deepEqual(indicators.data,{technical:startup.initialChart.data.technical,sessionDate:bars.at(-1)!.sessionDate});
    const unauthenticated = await fetch(f.url+positionPath+'/daily-indicators');
    assert.equal(unauthenticated.status,401);
    await unauthenticated.body?.cancel();
    const refresh = (await f.request(path)).data;
    assert.equal(refresh.recordsRevision,startup.recordsRevision);
    assert.equal(refresh.initialChart,undefined);
    assert.equal(refresh.dailyPreviews,undefined);
    f.store.put('deliveries',{...delivery,status:'failed',attempts:1});
    const failed = (await f.request(path)).data;
    assert.notEqual(failed.recordsRevision,refresh.recordsRevision);
    assert.equal(failed.activeDeliveryIssueCount,1);
    assert.equal((await f.request('/events?kind=external')).data.events[0].body,event.body);
    assert.equal((await f.request('/dashboard?history=ids')).data.deliveries[0].status,'failed');
    f.store.put('eventViews',{id:event.id,read:true,archived:true,version:1,updatedAt:fetchedAt});
    assert.notEqual((await f.request(path)).data.recordsRevision,failed.recordsRevision);
    f.store.put('meta',{id:'board',version:2,order:[first.id,second.id],hiddenIds:[second.id]});
    const hidden = (await f.request(path+'&initialChart='+encodeURIComponent(second.id))).data;
    assert.equal(hidden.initialChart.positionId,first.id);
    assert.equal(hidden.dailyPreviews[second.id],undefined);
    assert.deepEqual((await f.request('/positions/'+first.id+'/bars?view=chart')).data.candles,candles);
    assert.deepEqual((await f.request('/positions/'+first.id+'/bars')).data.bars,bars);
    assert.equal((await fetch(f.url+path+'&initialChart=')).status,401);
  } finally {await f.close();}
});

test('draft replay validates the draft, uses server daily bars, and never writes a rule or delivery',async()=>{
  const f=await fixture();
  try {
    const d=(await f.request('/dashboard')).data;
    const id=d.positions[0].id;
    const before=f.store.list('rules');
    const state=f.store.list('ruleStates');
    const events=f.store.list('events');
    const deliveries=f.store.list('deliveries');
    const draft={positionId:id,metric:'price',operator:'above',threshold:'0',mode:'once',initialTrigger:true,channelIds:['demo:email'],bars:[]};
    const result=await f.request('/replays/draft','POST',draft);
    assert.equal(result.status,200);
    assert.ok(result.data.summary.bars>2);
    assert.equal(result.data.summary.deliveries,0);
    assert.equal(result.data.events.length,1);
    assert.deepEqual(result.data.events[0].channelIds,[]);
    assert.equal((await f.request('/replays/draft','POST',{...draft,metric:'changePercent'})).status,422);
    assert.equal((await f.request('/replays/draft','POST',{...draft,threshold:'-1'})).status,400);
    assert.deepEqual(f.store.list('rules'),before);
    assert.deepEqual(f.store.list('ruleStates'),state);
    assert.deepEqual(f.store.list('events'),events);
    assert.deepEqual(f.store.list('deliveries'),deliveries);
  } finally {await f.close();}
});

test('新增关注立即入队；报价按标的去重，独立于全量检查和提醒', async () => {
  const store = new Store();
  const instrument = CATALOGUE[0], at = new Date('2026-11-18T04:30:00.000Z');
  let calls = 0;
  const services = createApplication({store, token:TOKEN, now:()=>at,engineOptions:{quoteFetcher:async item=>{
    assert.equal(item.id,instrument.id); calls++;
    return {instrumentId:item.id,currency:item.currency,price:'3.2',quality:'fresh',source:'fixture',asOf:at.toISOString(),receivedAt:at.toISOString()};
  }}});
  const server = services.app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const headers = {Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'};
  const dashboard = async()=> (await fetch(root+'/dashboard',{headers})).json();
  try {
    store.put('meta',{id:'poll',at:'2026-11-18T04:29:00.000Z',events:0,errors:[]});
    for (let i=0;i<2;i++) assert.equal((await fetch(root+'/positions',{method:'POST',headers,body:JSON.stringify({instrument,holdingEnabled:false})})).status,201);
    const before = await dashboard();
    assert.equal(before.positions.length,2);
    assert.deepEqual(before.health.pendingFirstQuotes,[instrument.id]);
    assert.equal(calls,0);
    await Promise.all([services.engine.pollFirstQuotes(),services.engine.pollFirstQuotes()]);
    const after = await dashboard();
    assert.deepEqual(after.health.pendingFirstQuotes,[]);
    assert.deepEqual(after.positions.map((p:{quote:{price:string}})=>p.quote.price),['3.2','3.2']);
    assert.equal(after.health.lastPoll.at,before.health.lastPoll.at);
    assert.equal(calls,1);
    assert.equal(store.list('events').length,0);
    assert.equal(store.list('deliveries').length,0);
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); store.close(); }
});

test('通知渠道恢复最近一次测试，并拒绝测试配置已变化的渠道', async () => {
  const f = await fixture();
  try {
    const channel = f.store.get<Channel>('channels', 'demo:email')!;
    const event = (id: string, kind: EventRecord['kind'], occurredAt: string): EventRecord => ({
      id, kind, occurredAt, title: 'fixture', body: 'fixture', channelIds: [channel.id], evidence: {},
    });
    const historic = event('test:historic', 'test', '2000-01-01T00:00:00.000Z');
    f.store.put('events', historic);
    const delivery: Delivery = {id: 'delivery:historic', channelId: channel.id, eventId: historic.id, status: 'failed', attempts: 1, nextAttemptAt: historic.occurredAt, lastError: 'test rejected', preview: 'internal content'};
    f.store.put('deliveries', delivery);
    f.store.put('events', event('rule:future', 'rule', '2100-01-01T00:00:00.000Z'));
    const before = await f.request('/dashboard?history=ids');
    assert.equal(before.data.channelTests[channel.id].event.id, historic.id);
    assert.deepEqual(before.data.channelTests[channel.id].delivery, {id: delivery.id, status: 'failed', attempts: 1, lastError: 'test rejected'});
    assert.equal((await f.request(`/channels/${channel.id}/test`, 'POST', {version: channel.version + 1})).status, 409);
    assert.equal(f.store.list('events', {kind: 'test'}).length, 1);
    const tested = await f.request(`/channels/${channel.id}/test`, 'POST', {version: channel.version});
    assert.equal(tested.status, 200);
    assert.equal(tested.data.event.evidence.channelVersion, channel.version);
    const after = await f.request('/dashboard?history=ids');
    assert.equal(after.data.channelTests[channel.id].event.id, tested.data.event.id);
    assert.equal(after.data.channelTests[channel.id].delivery.status, 'preview');
    const edit = await f.request(`/channels/${channel.id}`, 'PATCH', {version: channel.version, name: '改名后仍保留历史'});
    assert.equal(edit.status, 200);
    const edited = await f.request('/dashboard?history=ids');
    assert.equal(edited.data.channels.find((item: Channel) => item.id === channel.id).version, channel.version + 1);
    assert.equal(edited.data.channelTests[channel.id].event.evidence.channelVersion, channel.version);
  } finally { await f.close(); }
});
test('API鉴权、登录会话和跨站修改边界', async () => {
  const f = await fixture(); try {
    const denied = await fetch(f.url + '/dashboard'); assert.equal(denied.status, 401); await denied.body?.cancel();
    assert.equal((await f.request('/auth/login', 'POST', {token: 'bad'}, {Authorization: ''})).status, 401);
    const login = await f.request('/auth/login', 'POST', {token: TOKEN}, {Authorization: ''}); assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]; assert.match(login.headers.get('set-cookie')!, /HttpOnly/i);
    assert.equal((await f.request('/dashboard', 'GET', undefined, {Authorization: '', Cookie: cookie})).status, 200);
    assert.equal((await f.request('/demo/advance', 'POST', {}, {Origin: 'https://evil.example'})).status, 403);
    await f.request('/auth/logout', 'POST', {}, {Cookie: cookie});
    assert.equal((await f.request('/dashboard', 'GET', undefined, {Authorization: '', Cookie: cookie})).status, 401);
  } finally { await f.close(); }
});
test('停止监听后仍等待已断开客户端的行情写入完成', { timeout: 5000 }, async () => {
  const store = new Store();
  let markStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const bars = [{ time: '2026-11-16T07:00:00.000Z', open: '3', high: '3.3', low: '2.9', close: '3.2', volume: '1000' }];
  const services = createApplication({ store, token: TOKEN, engineOptions: { barFetcher: async () => {
    markStarted();
    await released;
    return bars;
  } } });
  const server = services.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const controller = new AbortController();
  let closed: Promise<void> | undefined;
  try {
    const instrument = CATALOGUE[0];
    const added = await fetch(origin + '/positions', { method: 'POST', headers, body: JSON.stringify({instrument, holdingEnabled: false}) });
    assert.equal(added.status, 201);
    const position = await added.json() as Position;
    const request = fetch(`${origin}/positions/${position.id}/bars`, { headers, signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
    closed = new Promise<void>(resolve => server.close(() => resolve()));
    await closed;
    let drained = false;
    const settled = services.waitForRequests().then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false);
    release();
    await settled;
    assert.deepEqual(store.get<{bars: typeof bars}>('bars', position.instrumentId)?.bars, bars);
  } finally {
    controller.abort();
    release();
    await (closed ?? new Promise<void>(resolve => server.close(() => resolve())));
    await services.waitForRequests();
    store.close();
  }
});
test('网页登录密码使用独立会话，不能直接作为 API 令牌', async () => {
  const password = 'test-login-password', salt = Buffer.alloc(16, 7);
  const hash = `scrypt:${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
  const f = await fixture(hash);
  try {
    assert.equal((await f.request('/auth/login', 'POST', {password: 'incorrect'}, {Authorization: ''})).status, 401);
    const login = await f.request('/auth/login', 'POST', {password}, {Authorization: ''});
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await f.request('/dashboard', 'GET', undefined, {Authorization: '', Cookie: cookie})).status, 200);
    assert.equal((await f.request('/dashboard', 'GET', undefined, {Authorization: `Bearer ${password}`})).status, 401);
    assert.equal((await f.request('/dashboard')).status, 200);
    assert.doesNotMatch(JSON.stringify((await f.request('/settings')).data), /scrypt:|test-login-password/);
    await f.request('/auth/logout', 'POST', {}, {Authorization: '', Cookie: cookie});
    assert.equal((await f.request('/dashboard', 'GET', undefined, {Authorization: '', Cookie: cookie})).status, 401);
  } finally { await f.close(); }
});
test('并发错误密码不能绕过登录尝试次数限制', async () => {
  const salt = Buffer.alloc(16, 9);
  const hash = `scrypt:${salt.toString('hex')}:${scryptSync('test-correct-password', salt, 64).toString('hex')}`;
  const f = await fixture(hash);
  try {
    const responses = await Promise.all(Array.from({length: 12}, () => f.request('/auth/login', 'POST', {password: 'incorrect'}, {Authorization: ''})));
    assert.equal(responses.filter(r => r.status === 401).length, 10);
    assert.equal(responses.filter(r => r.status === 429).length, 2);
    assert.equal(f.store.list('sessions').length, 0);
  } finally { await f.close(); }
});
test('持仓创建、版本冲突、失败不覆盖和删除有真实数据库约束', async () => {
  const f = await fixture(); try {
    const response = await f.request('/positions', 'POST', {instrument: CATALOGUE[0], quantity: '100', averageCost: '3', thesis: '长期', account: 'a'}); assert.equal(response.status, 201);
    const p = response.data;
    assert.equal((await f.request(`/positions/${p.id}`, 'PATCH', {version: 1, quantity: '120'})).status, 200);
    assert.equal((await f.request(`/positions/${p.id}`, 'PATCH', {version: 1, quantity: '0'})).status, 409);
    assert.equal(f.store.get<Position>('positions', p.id)?.quantity, '120');
    assert.equal((await f.request(`/positions/${p.id}`, 'PATCH', {version: 2, quantity: '-1'})).status, 400);
    assert.equal((await f.request(`/positions/${p.id}?version=1`, 'DELETE')).status, 409);
    assert.equal((await f.request(`/positions/${p.id}?version=2`, 'DELETE')).status, 200);
  } finally { await f.close(); }
});
test('关注项价格提醒可用，盈亏规则须先补全持仓，状态转换不遗留无效规则', async () => {
  const f = await fixture(); try {
    const created = await f.request('/positions','POST',{instrument:CATALOGUE[0],holdingEnabled:false});
    assert.equal(created.status,201); const p = created.data;
    const dashboard = (await f.request('/dashboard')).data;
    const view = dashboard.positions.find((v:Position)=>v.id===p.id);
    assert.equal(view.holdingEnabled,false); assert.equal(view.costValue,null); assert.equal(view.profit,null);
    const price = await f.request('/rules','POST',{positionId:p.id,metric:'price',threshold:'3'}); assert.equal(price.status,201);
    for(const metric of ['profit','profitPercent','profitDrawdownPercent']) {
      const denied = await f.request('/rules','POST',{positionId:p.id,metric,threshold:'1'});
      assert.equal(denied.status,400); assert.equal(denied.data.code,'HOLDING_REQUIRED');
    }
    assert.equal((await f.request(`/rules/${price.data.id}`,'PATCH',{version:1,metric:'profit'})).status,400);
    assert.equal((await f.request(`/positions/${p.id}`,'PATCH',{version:1,holdingEnabled:true})).status,400);
    assert.equal((await f.request(`/positions/${p.id}`,'PATCH',{version:1,holdingEnabled:true,quantity:'100',averageCost:'3'})).status,200);
    assert.equal((await f.request(`/rules/${price.data.id}`,'PATCH',{version:1,metric:'profit'})).status,200);
    assert.equal((await f.request(`/positions/${p.id}`,'PATCH',{version:2,holdingEnabled:false})).status,400);
    assert.equal(f.store.get<Position>('positions',p.id)?.holdingEnabled,true);
  } finally { await f.close(); }
});
test('saving a holding preserves asset metadata and enables a currency-correct isolated profit alert',async()=>{
  const f=await fixture();
  try {
    const instrument=CATALOGUE[0];
    const watched=await f.request('/positions','POST',{instrument,holdingEnabled:false,thesis:'长期观察',account:'账户 A',dailyAlertLimit:3});
    assert.equal(watched.status,201);
    const id=watched.data.id;
    const patch={version:1,holdingEnabled:true,quantity:'100',averageCost:'3',direction:'long'};
    const saved=await f.request(`/positions/${id}`,'PATCH',patch);
    assert.equal(saved.status,200);
    assert.equal(saved.data.thesis,'长期观察');assert.equal(saved.data.account,'账户 A');assert.equal(saved.data.dailyAlertLimit,3);
    assert.equal((await f.request(`/positions/${id}`,'PATCH',{...patch,averageCost:'5'})).status,409);
    const now=new Date().toISOString();
    const liveQuote:Quote={instrumentId:instrument.id,price:'3.14',currency:instrument.currency,asOf:now,receivedAt:now,source:'isolated fixture',quality:'fresh'};
    f.store.put('quotes',{...liveQuote,id:instrument.id});
    const view=(await f.request('/positions')).data.positions.find((p:Position)=>p.id===id);
    assert.equal(view.costValue,'300');assert.equal(view.marketValue,'314');assert.equal(view.profit,'14');
    const rule=await f.request('/rules','POST',{positionId:id,metric:'profit',operator:'above',threshold:'10',initialTrigger:true,channelIds:[]});
    assert.equal(rule.status,201);
    assert.equal(f.services.engine.evaluateAll(),1);
    const [event]=f.store.list<EventRecord>('events');
    assert.match(event.body,new RegExp(`14${instrument.currency}`));
    assert.equal(event.evidence.value,'14');
    assert.equal(f.store.list('deliveries').length,0);
  }finally{await f.close();}
});
test('提醒API幂等、不同内容冲突、投递可查询且没有真实外发', async () => {
  const f = await fixture(); try {
    const payload = {title: '外部信号', body: '价格观察', channelIds: ['demo:email']};
    assert.equal((await f.request('/alerts', 'POST', payload)).status, 400);
    const headers = {'Idempotency-Key': 'same-key'};
    const [a, b] = await Promise.all([f.request('/alerts', 'POST', payload, headers), f.request('/alerts', 'POST', payload, headers)]);
    assert.equal(a.status, 202); assert.equal(a.data.id, b.data.id);
    assert.equal((await f.request('/alerts', 'POST', {...payload, body: 'different'}, headers)).status, 409);
    await f.services.deliveries.drain();
    const result = await f.request(`/events/${encodeURIComponent(a.data.id)}/deliveries`); assert.equal(result.data.deliveries.length, 1); assert.equal(result.data.deliveries[0].status, 'preview');
  } finally { await f.close(); }
});
test('新闻关闭零调用，历史仍可看，价格提醒不受影响', async () => {
  const f = await fixture(); try {
    assert.equal((await f.request('/settings', 'PUT', {news: {enabled: false}})).status, 200);
    const archived = await f.request('/news'); assert.equal(archived.data.items.length, 2); assert.equal(archived.data.status.enabled, false);
    assert.equal((await f.request('/news/refresh', 'POST', {})).status, 409);
    assert.equal((await f.request('/news/demo:news-1/deep', 'POST', {})).status, 409);
    assert.equal((await f.request('/demo/advance', 'POST', {})).status, 200);
    const dashboard = await f.request('/dashboard'); assert.ok(dashboard.data.events.length); assert.equal(dashboard.data.deliveries[0].status, 'preview');
  } finally { await f.close(); }
});
test('秘密不出现在设置、渠道或导出中；编辑空白保留旧凭据', async () => {
  const f = await fixture(); try {
    const settings = getSettings(f.store); settings.ai.apiKey = 'super-secret-ai'; saveSettings(f.store, settings);
    const response = await f.request('/channels', 'POST', {name: 'real', kind: 'email', config: {preview: false, host: 'smtp.example.com', port: 587, from: 'a@example.com', to: 'b@example.com', password: 'super-secret-mail'}});
    assert.equal(response.status, 201); const c = response.data;
    assert.equal((await f.request(`/channels/${c.id}`, 'PATCH', {version: c.version, config: {password: ''}})).status, 200);
    assert.equal(f.store.get<Channel>('channels', c.id)?.config.password, 'super-secret-mail');
    for (const path of ['/dashboard', '/settings', '/export']) { const result = await f.request(path); assert.doesNotMatch(JSON.stringify(result.data), /super-secret/); }
  } finally { await f.close(); }
});
test('退出演示删除样例、保留手工添加的真实持仓且不自动启用新闻', async () => {
  const f = await fixture(); try {
    const created = await f.request('/positions', 'POST', {instrument: CATALOGUE[0], quantity: '100', averageCost: '3'});
    assert.equal((await f.request('/settings', 'PUT', {demoMode: false})).status, 409);
    await f.request('/demo/advance', 'POST', {}); await f.request('/demo/finish', 'POST', {});
    const dashboard = await f.request('/dashboard'); assert.equal(dashboard.data.positions.length, 1); assert.equal(dashboard.data.positions[0].id, created.data.id); assert.equal(dashboard.data.settings.demoMode, false); assert.equal(dashboard.data.settings.news.enabled, false);
  } finally { await f.close(); }
});
test('API服务器数据库异常返回受控错误，后续请求仍可用且事务回滚', async () => {
  const f = await fixture(); const original = f.store.put.bind(f.store);
  try {
    f.store.put = ((collection: string, item: {id: string}) => { if (collection === 'positions') throw new Error('test database write failure'); return original(collection, item); }) as typeof f.store.put;
    const result = await f.request('/positions', 'POST', {instrument: CATALOGUE[0], quantity: '100', averageCost: '3'}); assert.equal(result.status, 500);
    assert.equal(f.store.list('positions').length, 2); assert.equal(f.store.get('instruments', CATALOGUE[0].id), undefined);
    assert.equal((await f.request('/dashboard')).status, 200);
  } finally { f.store.put = original; await f.close(); }
});
test('退出演示不能使真实持仓规则丢失通知目标', async () => {
  const f = await fixture(); try {
    const p = (await f.request('/positions', 'POST', {instrument: CATALOGUE[0], quantity: '100', averageCost: '3'})).data;
    const r = await f.request('/rules', 'POST', {positionId: p.id, threshold: '3.2', channelIds: ['demo:email']}); assert.equal(r.status, 201);
    assert.equal((await f.request('/demo/finish', 'POST', {})).status, 409); assert.ok(f.store.get('channels', 'demo:email'));
    await f.request(`/rules/${r.data.id}`, 'PATCH', {version: 1, channelIds: []});
    assert.equal((await f.request('/demo/finish', 'POST', {})).status, 200); assert.ok(f.store.get('rules', r.data.id));
  } finally { await f.close(); }
});

test('report preview with a configured channel leaves events, deliveries and comparison baseline untouched', async () => {
  const f = await fixture();
  try {
    saveSettings(f.store, { ...getSettings(f.store), reportChannelIds: ['demo:email'] });
    const denied = await f.request('/reports/preview', 'GET', undefined, { Authorization: '' });
    assert.equal(denied.status, 401);
    const preview = await f.request('/reports/preview');
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('cache-control'), 'no-store');
    assert.match(preview.data.body, /今日规则触发/);
    assert.equal(preview.data.snapshot.period,'daily');
    assert.deepEqual(preview.data.channelIds, ['demo:email']);
    assert.equal((await f.request('/reports/preview?period=invalid')).status, 400);
    const weekly = await f.request('/reports/preview?period=weekly');
    assert.equal(weekly.status, 200);
    assert.match(weekly.data.body, /本周规则触发/);
    assert.match(weekly.data.title, /周报/);
    assert.equal(weekly.data.snapshot.period,'weekly');
    assert.equal((await f.request('/reports/generate', 'POST', { period: 'invalid' })).status, 400);
    assert.equal(f.store.get('meta', 'last-weekly-report'), undefined);
    assert.equal(f.store.list('events').length, 0);
    assert.equal(f.store.list('deliveries').length, 0);
    assert.equal(f.store.get('meta', 'last-report'), undefined);
    const generated = await f.request('/reports/generate', 'POST', {});
    assert.equal(generated.status, 200);
    assert.equal(generated.data.body, preview.data.body);
    assert.deepEqual(generated.data.evidence.snapshot,preview.data.snapshot);
    assert.equal(f.store.list('events').length, 1);
    assert.equal(f.store.list('deliveries').length, 1);
    assert.ok(f.store.get('meta', 'last-report'));
  } finally { await f.close(); }
});

test('alert integration token can submit and read its results without accessing owner settings or events', async () => {
  const integrationToken = 'separate-integration-fixture-key';
  const f = await fixture(undefined, integrationToken);
  const scoped = { Authorization: `Bearer ${integrationToken}`, 'Idempotency-Key': 'same-event-key' };
  try {
    const payload = { title: 'Test', body: 'Fixture', channelIds: ['demo:email'] };
    const owner = await f.request('/alerts', 'POST', payload, { 'Idempotency-Key': scoped['Idempotency-Key'] });
    const created = await f.request('/alerts', 'POST', payload, scoped);
    assert.equal(created.status, 202);
    assert.notEqual(created.data.id, owner.data.id);
    assert.deepEqual((await f.request('/alerts', 'POST', payload, scoped)).data, created.data);
    assert.equal((await f.request(created.data.deliveriesUrl.replace('/api/v1', ''), 'GET', undefined, scoped)).status, 200);
    const schema = await f.request('/openapi.json', 'GET', undefined, scoped);
    assert.equal(schema.status, 200);
    assert.equal(schema.data.openapi, '3.1.0');
    for (const path of ['/dashboard', '/settings', '/events', owner.data.deliveriesUrl.replace('/api/v1', '')]) {
      assert.equal((await f.request(path, 'GET', undefined, scoped)).status, 403);
    }
    assert.equal((await f.request('/channels/demo:email/test', 'POST', {}, scoped)).status, 403);
    assert.equal(f.store.list('events').length, 2);
  } finally { await f.close(); }
});

test('older chart history validates cursors and supplies the exact daily candle selected for research', async () => {
  const store = new Store();
  const at = new Date('2026-10-03T00:00:00Z');
  const crypto = CATALOGUE.find(item => item.priceId === 'BTC-USDT')!;
  const equity = { ...CATALOGUE[0], id: 'unsupported-fixture', priceSource: 'demo' };
  const etf = CATALOGUE[0];
  store.put('instruments', etf);
  store.put('positions', { ...createPosition({holdingEnabled:false}, etf.id, at), id: 'cn-etf' });
  store.put('instruments', crypto);
  store.put('instruments', equity);
  store.put('positions', { ...createPosition({holdingEnabled:false}, crypto.id, at), id: 'btc' });
  store.put('positions', { ...createPosition({holdingEnabled:false}, equity.id, at), id: 'etf' });
  const cursor = '2026-10-02T00:00:00.000Z';
  let upstreamCalls = 0;
  const contexts: Array<{selectedCandle?:string;chart:{candles:string[][]}}> = [];
  const settings=getSettings(store);
  saveSettings(store,{...settings,ai:{...settings.ai,enabled:true,protocol:'openai',baseUrl:'https://aiping.cn/api/v1',model:'DeepSeek-V4.1-Flash-1017'}});
  const { app } = createApplication({
    store, token: TOKEN, serverAiKey: 'fixture-older-candles', now: () => at,
    fetchImpl: async (url,init) => {
      if (url==='https://aiping.cn/api/v1/chat/completions') {
        contexts.push(JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content));
        return Response.json({choices:[{message:{content:'已选日线收盘价为 3【日线】。'},finish_reason:'stop'}]});
      }
      upstreamCalls++;
      const request = new URL(String(url));
      if (request.hostname === 'quotes.sina.cn') {
        assert.equal(request.searchParams.get('datalen'), '1400');
        return Response.json([{ day: '2025-01-10', open: '3', high: '4', low: '2', close: '3' }]);
      }
      assert.equal(request.hostname, 'www.okx.com');
      assert.equal(request.searchParams.get('instId'), 'BTC-USDT');
      assert.equal(request.searchParams.get('after'), String(Date.parse('2026-10-01T00:00:00Z')));
      assert.equal(request.searchParams.get('limit'),'300');
      return Response.json({ code: '0', data: [[String(Date.parse('2026-09-30T00:00:00Z')), '3', '4', '2', '3', '1', '1', '1', '1']] });
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/positions`;
  const read = (id: string, before: string, authorized = true) => fetch(
    `${url}/${id}/bars/older?before=${encodeURIComponent(before)}`,
    { headers: authorized ? { Authorization: `Bearer ${TOKEN}` } : {} },
  );
  const ask = (id: string, anchor: string) => fetch(`${url}/${id}/research/ask`, {
    method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'},
    body:JSON.stringify({question:'选中这根日线的收盘是什么？',online:false,anchor}),
  });
  try {
    for (const [id, before, authorized, status] of [
      ['btc', cursor, false, 401], ['missing', cursor, true, 404], ['etf', cursor, true, 400],
      ['btc', '2026-09-31T00:00:00.000Z', true, 400], ['btc', '2026-10-04T00:00:00.000Z', true, 400],
    ] as const) {
      const response = await read(id, before, authorized);
      assert.equal(response.status, status);
      await response.body?.cancel();
    }
    assert.equal(upstreamCalls, 0);
    const response = await read('btc', cursor);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { bars: [{
      time: '2026-10-01T00:00:00.000Z', sessionDate: '2026-09-30',
      open: '3', high: '4', low: '2', close: '3', volume: '1',
    }], exhausted: false });
    assert.equal(upstreamCalls, 1);
    const repeat=await read('btc',cursor);
    assert.equal((await repeat.json()).bars.length,1);
    assert.equal(upstreamCalls,1);
    const extendedEtf = await read('cn-etf', '2026-10-02T07:00:00.000Z');
    assert.equal(extendedEtf.status, 200);
    const etfHistory = await extendedEtf.json();
    assert.equal(etfHistory.exhausted, true);
    assert.deepEqual(etfHistory.bars.map((bar: { sessionDate: string }) => bar.sessionDate), ['2025-01-10']);
    assert.equal(upstreamCalls, 2);
    assert.equal(store.list('bars').length, 0);
    assert.equal(store.list('events').length, 0);

    store.put('bars',{id:crypto.id,fetchedAt:at.toISOString(),bars:[{time:cursor,sessionDate:'2026-10-01',open:'3',high:'5',low:'3',close:'4'}]});
    const missing=await ask('btc','2026-10-01T07:00:00.000Z');
    assert.equal(missing.status,409);
    assert.match(await missing.text(),/无法找到选中的已收盘日线/);
    assert.equal(contexts.length,0,'missing evidence never triggers a model call');
    for (const [id,anchor,date] of [
      ['btc','2026-10-01T00:00:00.000Z','2026-09-30'],['cn-etf','2025-01-10T07:00:00.000Z','2025-01-10'],
    ] as const) {
      const checked=await ask(id,anchor);
      assert.equal(checked.status,200,await checked.clone().text());
      const {chart}=await checked.json();
      assert.equal(chart.anchor,anchor);
      assert.equal(chart.candles[0][0],anchor);
      assert.equal(chart.candles[0][4],'3');
      const context=contexts.at(-1)!;
      assert.equal(context.selectedCandle,date);
      assert.deepEqual(context.chart.candles[0],[date,'3','4','2','3']);
      assert.equal(context.chart.candles.length,id==='btc'?2:1,'join only at a matching history boundary');
    }
    assert.equal(upstreamCalls,2,'the research requests reuse pages already returned to the chart');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});
