import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { checkSmtpConnection, createDeliveryService, enqueueEvent, redactChannel, validateChannel, verifyWebhookUrl } from './notifications.ts';
import type { Channel, Delivery, EventRecord } from '../shared/contracts.ts';

const event: EventRecord = {id: 'e', kind: 'rule', title: 'ETF 目标价提醒', body: '当前价格 3.19 CNY；浮盈 190 CNY。', occurredAt: '2026-11-15T00:00:00.000Z', channelIds: ['mail'], evidence: {price: '3.19'}};
const channel: Channel = {id: 'mail', name: '邮件', kind: 'email', enabled: true, version: 1, config: {preview: true, from: 'test@localhost', to: 'user@localhost'}};
test('事件与待发送记录幂等，演示邮件只生成预览', async () => {
  const store = new Store(); store.put('channels', channel); enqueueEvent(store, event); enqueueEvent(store, event);
  assert.equal(store.list('events').length, 1); assert.equal(store.list('deliveries').length, 1);
  const service = createDeliveryService({store, isDemo: () => true}); await Promise.all([service.drain(), service.drain()]);
  const d = store.list<Delivery>('deliveries')[0]; assert.equal(d.status, 'preview'); assert.equal(d.attempts, 1); assert.match(d.preview!, /3.19/); store.close();
});
test('EmailJS 拒绝后切换 SMTP，通过真实本地传输重试同一条提醒', async () => {
  let received = ''; const commands: string[] = []; const sockets = new Set<import('node:net').Socket>();
  const smtp = createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.write('220 localhost test SMTP\r\n');
    let buffer = '', data = false;
    socket.on('data', chunk => {
      buffer += chunk.toString(); let index: number;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (data) { if (line === '.') { data = false; socket.write('250 queued\r\n'); } else received += line + '\n'; continue; }
        commands.push(line);
        if (/^(EHLO|HELO)/.test(line)) socket.write('250-localhost\r\n250 8BITMIME\r\n');
        else if (/^DATA/.test(line)) { data = true; socket.write('354 end with dot\r\n'); }
        else if (/^QUIT/.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>(resolve => smtp.listen(0, '127.0.0.1', resolve));
  const store = new Store();
  let providerCalls = 0;
  const fetchImpl: typeof fetch = async () => {
    providerCalls++;
    return new Response('API calls are disabled for non-browser applications', { status: 403 });
  };
  const { app } = createApplication({ store, fetchImpl, serverAiKey: '' });
  const http = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => http.once('listening', resolve));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/v1`;
  try {
    store.put('channels', { ...channel, config: {
      transport: 'emailjs', preview: false, to: 'user@example.com',
      publicKey: 'fixture-public', serviceId: 'fixture-service', templateId: 'fixture-template',
    } });
    enqueueEvent(store, event);
    const queued = store.list<Delivery>('deliveries')[0];
    const retryUrl = base + '/deliveries/' + encodeURIComponent(queued.id) + '/retry';
    const earlyRetry = await fetch(retryUrl, { method: 'POST' });
    assert.equal(earlyRetry.status, 409);
    await earlyRetry.body?.cancel();
    assert.deepEqual(store.get('deliveries', queued.id), queued);
    assert.equal(providerCalls, 0);
    const service = createDeliveryService({ store, fetchImpl, isDemo: () => false });
    await service.drain();
    const failed = store.list<Delivery>('deliveries')[0];
    assert.equal(failed.status, 'failed');
    assert.match(failed.lastError ?? '', /服务器调用/);
    await service.drain();
    assert.equal(providerCalls, 1);
    const configured = store.get<Channel>('channels', 'mail')!;
    store.put('channels', { ...configured, enabled: false });
    const disabledRetry = await fetch(retryUrl, { method: 'POST' });
    assert.equal(disabledRetry.status, 409);
    assert.equal((await disabledRetry.json()).code, 'CHANNEL_UNAVAILABLE');
    assert.deepEqual(store.get('deliveries', failed.id), failed);
    assert.equal(store.list('deliveryAttempts').length, 1);
    store.put('channels', configured);
    const smtpConfig = {
      transport: 'smtp', preview: false, from: 'test@example.com', to: 'user@example.com',
      host: '127.0.0.1', port: (smtp.address() as AddressInfo).port, secure: false,
    };
    const checkUrl = base + '/channels/smtp-check';
    const preflight = (version: number) => fetch(checkUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: 'mail', version, config: smtpConfig }),
    });
    const stale = await preflight(2);
    assert.equal(stale.status, 409); await stale.body?.cancel();
    assert.equal(commands.length, 0);
    const check = await preflight(1);
    assert.equal(check.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await check.json(), { status: 'verified' });
    assert.ok(commands.some(line => line.startsWith('EHLO')));
    assert.ok(commands.every(line => /^(EHLO|QUIT)/.test(line)), 'check does not submit MAIL, RCPT or DATA');
    assert.deepEqual(store.get('channels', 'mail'), configured);
    assert.deepEqual(store.get('deliveries', failed.id), failed);
    const limited = await preflight(1);
    assert.equal(limited.status, 429); await limited.body?.cancel();
    const updated = await fetch(base + '/channels/mail', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, config: smtpConfig }),
    });
    assert.equal(updated.status, 200, await updated.text());
    const review = {channelVersion:2,status:failed.status,attempts:failed.attempts};
    const submitRetry = (expected:unknown) => fetch(retryUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected})});
    const smtpCommands = commands.length;
    for (const expected of [{...review,channelVersion:1},{...review,attempts:0},{...review,status:'unknown' as const}]) {
      const stale = await submitRetry(expected);
      assert.equal(stale.status,409);
      assert.equal((await stale.json()).code,'DELIVERY_CHANGED');
      assert.deepEqual(store.get('deliveries',failed.id),failed);
    }
    assert.equal(commands.length,smtpCommands);
    const retry = await submitRetry(review);
    assert.equal(retry.status, 200);
    const sent = await retry.json() as Delivery;
    assert.equal(sent.status, 'accepted');
    assert.equal(sent.id, failed.id);
    assert.equal(sent.eventId, event.id);
    assert.equal(sent.retryChannelVersion,2);
    assert.equal(store.list('events').length, 1);
    assert.equal(store.list('deliveryAttempts').length, 2);
    assert.equal(providerCalls, 1);
    const duplicate = await fetch(retryUrl, { method: 'POST' });
    assert.equal(duplicate.status, 409);
    await duplicate.body?.cancel();
    const wireBody = received.split('\n\n').slice(1).join('\n\n');
    const decoded = /Content-Transfer-Encoding: base64/i.test(received) ? Buffer.from(wireBody.replace(/\s+/g, ''), 'base64').toString('utf8') : wireBody;
    assert.match(decoded, /3.19 CNY/); assert.match(decoded, /190 CNY/); assert.match(received, /Message-ID:/i);
  } finally { await new Promise<void>(resolve => http.close(() => resolve())); store.close(); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => smtp.close(() => resolve())); }
});

test('queued retry stays bound to the confirmed channel even when the worker starts later', async () => {
  const store = new Store();
  try {
    store.put('channels',{...channel,version:2});
    enqueueEvent(store,event);
    const old = store.list<Delivery>('deliveries')[0];
    store.put('deliveries',{...old,retryChannelVersion:1,attempts:1});
    await createDeliveryService({store,isDemo:()=>false}).drain();
    const result = store.get<Delivery>('deliveries',old.id)!;
    assert.equal(result.status,'failed');
    assert.equal(result.attempts,1);
    assert.match(result.lastError!,/确认重试后渠道已修改/);
    assert.equal(store.list('deliveryAttempts').length,0);
  } finally {store.close();}
});

test('SMTP 预检查要求凭据连接升级为 TLS，并将错误转换为固定结果', async () => {
  const commands: string[] = [];
  const server = createServer(socket => {
    socket.write('220 localhost SMTP\r\n');
    socket.on('data', buffer => {
      const command = buffer.toString().trim();
      commands.push(command);
      if (command.startsWith('EHLO')) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
      else socket.write('454 TLS unavailable\r\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const config = {host:'127.0.0.1',port:(server.address() as AddressInfo).port,user:'test',password:'local-test-secret',secure:false};
    assert.deepEqual(await checkSmtpConnection(config), {status:'tls_failed'});
    assert.ok(commands.includes('STARTTLS'));
    assert.ok(commands.every(line => !line.startsWith('AUTH')));
    const saved = validateChannel({kind:'email',config:{...config,preview:false,from:'test@example.com',to:'user@example.com'}});
    assert.throws(() => validateChannel({config:{host:'smtp.other.example',password:''}}, saved), /重新填写授权码/);
    assert.throws(() => validateChannel({config:{host:'smtp.other.example',preview:true}}, saved), /重新填写授权码/);
    assert.equal(validateChannel({config:{password:''}}, saved).config.password, config.password);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
test('SMTP 已接收正文后断开且无回执，记录结果未知并停止自动重发', async () => {
  let acceptedBodies = 0;
  let explicitReply = false;
  const smtp = createServer(socket => {
    let buffer = '';
    let receivingBody = false;
    socket.write('220 localhost test SMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (receivingBody) {
          if (line === '.') {
            acceptedBodies++;
            if (explicitReply) socket.end('451 try again later\r\n');
            else socket.end();
          }
        } else if (/^EHLO /.test(line)) {
          socket.write('250 localhost\r\n');
        } else if (line === 'DATA') {
          receivingBody = true;
          socket.write('354 end with dot\r\n');
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });
  await new Promise<void>(resolve => smtp.listen(0, '127.0.0.1', resolve));
  const store = new Store();
  let time = new Date(event.occurredAt);
  try {
    store.put('channels', { ...channel, config: {
      ...channel.config, transport: 'smtp', preview: false, host: '127.0.0.1', port: (smtp.address() as AddressInfo).port,
    } });
    enqueueEvent(store, event);
    const service = createDeliveryService({ store, isDemo: () => false, now: () => time });
    await service.drain();
    time = new Date(time.getTime() + 60_000);
    await service.drain();
    assert.equal(acceptedBodies, 1);
    const delivery = store.list<Delivery>('deliveries')[0];
    assert.equal(delivery.status, 'unknown');
    assert.match(delivery.lastError!, /未收到投递回执/);
    assert.equal(store.list('deliveryAttempts').length, 1);

    explicitReply = true;
    const rejectedEvent = { ...event, id: 'temporary-smtp-rejection' };
    enqueueEvent(store, rejectedEvent);
    await service.drain();
    assert.equal(acceptedBodies, 2);
    const rejected = store.get<Delivery>('deliveries', `${rejectedEvent.id}:${channel.id}`)!;
    assert.equal(rejected.status, 'pending');
    assert.equal(rejected.attempts, 1);
    assert.ok(Date.parse(rejected.nextAttemptAt) > time.getTime());
  } finally {
    store.close();
    await new Promise<void>(resolve => smtp.close(() => resolve()));
  }
});
test('HTTP临时错误退避重试，保留同一事件；签名与事件ID可验证', async () => {
  const store = new Store(); let calls = 0, time = new Date(event.occurredAt); let headers: HeadersInit | undefined;
  store.put<Channel>('channels', {...channel, kind: 'webhook', config: {url: 'http://localhost:4000/hook', secret: 'test'}}); enqueueEvent(store, event);
  const service = createDeliveryService({store, isDemo: () => false, now: () => time, allowPrivateWebhooks: true, fetchImpl: (async (_url, init) => { calls++; headers = init?.headers; return new Response('', {status: calls === 1 ? 503 : 200}); }) as typeof fetch});
  await service.drain(); assert.equal(store.list<Delivery>('deliveries')[0].status, 'pending'); assert.equal(store.list('events').length, 1);
  await service.drain(); assert.equal(calls, 1); time = new Date(time.getTime() + 31000); await service.drain();
  assert.equal(store.list<Delivery>('deliveries')[0].status, 'accepted'); assert.equal(new Headers(headers).get('X-Observer-Event-Id'), 'e'); assert.ok(new Headers(headers).get('X-Observer-Signature')); assert.equal(store.list('deliveryAttempts').length, 2); store.close();
});
test('外部超时或投递中进程崩溃标记结果未知，不盲目重复', async () => {
  const store = new Store(); store.put<Channel>('channels', {...channel, kind: 'webhook', config: {url: 'http://localhost/hook'}}); enqueueEvent(store, event);
  const service = createDeliveryService({store, isDemo: () => false, allowPrivateWebhooks: true, fetchImpl: (async () => { throw new DOMException('timeout', 'TimeoutError'); }) as typeof fetch});
  await service.drain(); assert.equal(store.list<Delivery>('deliveries')[0].status, 'unknown');
  const d = store.list<Delivery>('deliveries')[0];
  store.put('deliveries', {...d, status: 'sending', attempts: 2, leaseUntil: '2000-01-01T00:00:00Z'});
  let restartedCalls = 0;
  const restarted = createDeliveryService({store, isDemo: () => false, fetchImpl: async () => {
    restartedCalls++;
    throw new Error('should not resend after restart');
  }});
  await restarted.drain();
  await restarted.drain();
  const recovered = store.get<Delivery>('deliveries', d.id)!;
  assert.equal(recovered.status, 'unknown');
  assert.equal(recovered.leaseUntil, undefined);
  const attempts = store.list<Delivery>('deliveryAttempts');
  assert.deepEqual(attempts.map(({attempts, status}) => [attempts, status]), [[1, 'unknown'], [2, 'unknown']]);
  assert.match(attempts[1].lastError!, /投递期间中断/);
  assert.equal(restartedCalls, 0);
  store.close();
});
test('配置校验与秘密脱敏，空白秘密保留，停用渠道不发送', async () => {
  const old = validateChannel({name: 'real', kind: 'email', config: {preview: false, host: 'smtp.example.com', port: 587, from: 'a@example.com', to: 'b@example.com', password: 'secret'}});
  assert.equal(validateChannel({config: {password: ''}}, old).config.password, 'secret'); assert.equal(redactChannel(old).config.password, '');
  assert.throws(() => validateChannel({config: {from: 'a@b\r\nBcc: x@y', to: 'a@b'}}));
  const store = new Store(); store.put('channels', {...channel, enabled: false}); enqueueEvent(store, event); await createDeliveryService({store, isDemo: () => false}).drain(); assert.equal(store.list<Delivery>('deliveries')[0].status, 'failed'); store.close();
});
test('历史记录超过2000条仍领取最早待发送消息，单轮有界', async () => {
  const store = new Store();
  const now = new Date('2026-11-15T00:01:00.000Z');
  const later = '2026-11-15T00:02:00.000Z';
  try {
    store.put('channels', channel);
    store.transaction(() => {
      for (let i = 0; i < 2100; i++) store.put<Delivery>('deliveries', {
        id: `old:${i}`, eventId: 'other', channelId: channel.id, status: 'accepted', attempts: 1, nextAttemptAt: event.occurredAt,
      });
      for (const id of ['active', 'expired', 'future']) enqueueEvent(store, { ...event, id });
      for (const id of ['active', 'expired']) {
        const delivery = store.get<Delivery>('deliveries', `${id}:mail`)!;
        store.put('deliveries', { ...delivery, status: 'sending', attempts: 1, leaseUntil: id === 'active' ? later : event.occurredAt });
      }
      const future = store.get<Delivery>('deliveries', 'future:mail')!;
      store.put('deliveries', { ...future, nextAttemptAt: later });
      // Reverse insertion order to exercise ordering by due time.
      for (let i = 24; i >= 0; i--) enqueueEvent(store, {
        ...event, id: `ready:${i}`, occurredAt: new Date(Date.parse(event.occurredAt) + i * 1000).toISOString(),
      });
    });
    const worker = createDeliveryService({store, isDemo: () => true, now: () => now});
    await worker.drain();
    assert.equal(store.get<Delivery>('deliveries', 'active:mail')?.status, 'sending');
    assert.equal(store.get<Delivery>('deliveries', 'expired:mail')?.status, 'unknown');
    assert.equal(store.get<Delivery>('deliveries', 'future:mail')?.status, 'pending');
    for (let i = 0; i < 25; i++) {
      assert.equal(store.get<Delivery>('deliveries', `ready:${i}:mail`)?.status, i < 19 ? 'preview' : 'pending');
    }
    await worker.drain();
    assert.equal(store.list<Delivery>('deliveries', {statuses: ['pending']}).length, 1);
    assert.equal(store.list<Delivery>('deliveries', {statuses: ['preview']}).length, 25);
    assert.equal(store.list('deliveryAttempts').length, 26);
  } finally { store.close(); }
});
test('Webhook默认拒绝回环和IPv4映射的IPv6内网地址', async () => {
  for (const url of ['http://127.0.0.1/hook', 'http://[::1]/hook', 'http://[::ffff:127.0.0.1]/hook', 'http://[::ffff:10.0.0.1]/hook', 'http://[fe80::1]/hook']) await assert.rejects(verifyWebhookUrl(url), /内网|本机/);
  await verifyWebhookUrl('http://127.0.0.1/hook', true);
});
test('飞书空回执不能被误报为成功或自动重复投递', async () => {
  const store = new Store(); store.put<Channel>('channels', {...channel, kind: 'feishu', config: {url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test'}}); enqueueEvent(store, event);
  let calls = 0;
  const service = createDeliveryService({store, isDemo: () => false, allowPrivateWebhooks: true, fetchImpl: (async () => {calls++; return Response.json({});}) as typeof fetch});
  await service.drain(); await service.drain(); assert.equal(store.list<Delivery>('deliveries')[0].status, 'unknown'); assert.equal(calls, 1); store.close();
});

test('one worker pass clears local previews while keeping the five-request outbound limit', async () => {
  const store = new Store();
  let outbound = 0;
  try {
    store.put('channels', channel);
    store.put<Channel>('channels', { ...channel, id: 'webhook', kind: 'webhook', config: { url: 'http://localhost/hooks' } });
    for (let index = 0; index < 10; index++) {
      enqueueEvent(store, { ...event, id: `preview:${index}` });
      enqueueEvent(store, { ...event, id: `webhook:${index}`, channelIds: ['webhook'] });
    }
    const worker = createDeliveryService({
      store,
      isDemo: () => false,
      allowPrivateWebhooks: true,
      fetchImpl: async () => { outbound++; return new Response('OK'); },
    });
    await worker.drain();
    const delivered = store.list<Delivery>('deliveries');
    assert.equal(delivered.filter(item => item.status === 'preview').length, 10);
    assert.equal(delivered.filter(item => item.status === 'accepted').length, 5);
    assert.equal(delivered.filter(item => item.status === 'pending' && item.attempts === 0).length, 5);
    assert.equal(outbound, 5);
    await worker.drain();
    assert.equal(outbound, 10);
    assert.equal(store.list<Delivery>('deliveries').filter(item => item.status === 'pending').length, 0);
  } finally { store.close(); }
});

test('reminders can reuse an EmailJS sender for a separate recipient and deliver to the selected address', async () => {
  const store = new Store();
  const captured: Array<{accessToken?:string;template_params:{to_email:string;subject:string}}> = [];
  const at = new Date('2026-11-15T00:00:00Z');
  const fetchImpl: typeof fetch = async (url, request) => {
    assert.equal(url,'https://api.emailjs.com/api/v1.0/email/send');
    captured.push(JSON.parse(String(request?.body)));
    return new Response('OK');
  };
  const token = 'isolated-recipient-fixture-token';
  const { app } = createApplication({store, token, fetchImpl, now:()=>at});
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const sender = validateChannel({kind:'email',config:{transport:'emailjs',preview:false,to:'old@example.com',
    serviceId:'fixture-service',templateId:'fixture-template',publicKey:'fixture-public',privateKey:'fixture-private'}});
  store.put('channels',sender);
  const add = (to:string,version=sender.version, authorized=true) => fetch(`${base}/channels/${sender.id}/recipients`, {
    method:'POST',headers:{'Content-Type':'application/json',...(authorized&&{Authorization:`Bearer ${token}`})},
    body:JSON.stringify({to,version}),
  });
  try {
    assert.equal((await add('new@example.com',sender.version,false)).status,401);
    assert.equal((await add('new@example.com',2)).status,409);
    assert.equal((await add('other@example.com,second@example.com')).status,400);
    const result=await add('new@example.com');
    assert.equal(result.status,201);
    const recipient = await result.json() as Channel;
    assert.equal(recipient.config.to,'new@example.com');
    assert.equal(recipient.config.privateKey,'');
    assert.equal(recipient.config.publicKey,'');
    assert.equal(store.get<Channel>('channels',sender.id)?.config.to,'old@example.com');
    assert.equal((await (await add('new@example.com')).json()).id,recipient.id);
    assert.equal(captured.length,0,'saving an address does not send a message');
    enqueueEvent(store,{...event,channelIds:[recipient.id]});
    await createDeliveryService({store,fetchImpl,now:()=>at,isDemo:()=>false}).drain();
    assert.equal(store.list<Delivery>('deliveries')[0].status,'accepted');
    assert.equal(captured[0]?.template_params.to_email,'new@example.com');
    assert.match(captured[0]?.template_params.subject ?? '',/ETF 目标价提醒/);
    assert.equal(captured[0]?.accessToken,'fixture-private');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
