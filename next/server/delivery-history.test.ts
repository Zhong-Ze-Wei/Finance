import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Channel, Dashboard, Delivery, RuleState } from '../shared/contracts.ts';
import { eventDeliveryRevision, EventDeliveryHistory, type DeliveryHistory } from '../web/event-deliveries.ts';
import { createApplication } from './app.ts';
import { Store } from './store.ts';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const delivery = (eventId: string, status: Delivery['status'] = 'pending'): Delivery => ({ id: `${eventId}:mail`, eventId, channelId: 'mail', status, attempts: 0, nextAttemptAt: '2026-11-16T00:00:00Z' });

test('dashboard detects genuinely overdue deliveries without counting scheduled retries or valid leases', async () => {
  const store = new Store();
  const { app } = createApplication({ store, now: () => new Date('2026-11-16T00:02:00.000Z') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/dashboard?history=ids`;
  try {
    store.put('deliveries', { ...delivery('overdue'), nextAttemptAt: '2026-11-16T00:01:00.000Z' });
    store.put('deliveries', { ...delivery('due-recently'), nextAttemptAt: '2026-11-16T00:01:01.000Z' });
    store.put('deliveries', { ...delivery('retry-scheduled'), attempts: 2, nextAttemptAt: '2026-11-16T00:20:00.000Z' });
    store.put('deliveries', { ...delivery('expired', 'sending'), leaseUntil: '2026-11-16T00:02:00.000Z' });
    store.put('deliveries', { ...delivery('leased', 'sending'), leaseUntil: '2026-11-16T00:02:01.000Z' });
    store.put('deliveries', delivery('previous-failure', 'failed'));
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const dashboard = await response.json() as Dashboard;
    assert.equal(dashboard.health.deliveryBacklog, 2);
    assert.equal(dashboard.deliveryIssueCount, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test('event detail reads all its deliveries even after they leave the dashboard recent window', async () => {
  const store = new Store(), token = 'isolated-delivery-history-test-token';
  let outbound = 0;
  const { app } = createApplication({ store, token, fetchImpl: (async () => { outbound++; throw new Error('No external network in history tests'); }) as typeof fetch });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers); headers.set('Authorization', `Bearer ${token}`);
    if (options.body) headers.set('Content-Type', 'application/json');
    const response = await fetch(origin + path, { ...options, headers });
    assert.ok(response.ok, `${path} returned ${response.status}`);
    return response.json() as Promise<T>;
  }
  try {
    const channelIds: string[] = [];
    for (let index = 0; index < 3; index++) {
      const channel = await request<Channel>('/channels', { method: 'POST', body: JSON.stringify({ name: `本地预览 ${index}`, kind: 'email', config: { preview: true } }) });
      channelIds.push(channel.id);
    }
    let firstEventId = '';
    for (let index = 0; index < 80; index++) {
      const event = await request<{ id: string }>('/alerts', { method: 'POST', headers: { 'Idempotency-Key': `history-${index}` }, body: JSON.stringify({ title: `提醒 ${index}`, body: '用于隔离测试的投递记录', channelIds }) });
      if (!index) firstEventId = event.id;
    }
    const recent = store.list<Delivery>('deliveries', { newestFirst: true, limit: 1 })[0];
    const preview = '用于确认投递预览按需读取。'.repeat(100);
    store.put('deliveries', { ...recent, preview, status: 'preview' });
    const ruleState: RuleState = {
      id: 'fixture:rule', ruleVersion: 1, positionVersion: 1, fired: true, sequence: 2,
      observationKey: 'internal observation', conditionKey: 'internal condition',
      stepAnchor: '3.19', previousValue: '3.19', previousMatched: true, lastObservedAt: '2026-11-16T00:00:00Z',
      lastTriggeredAt: '2026-11-16T00:00:00Z', peakPrice: '3.22', peakProfit: null,
    };
    store.put('ruleStates', ruleState);
    const dashboard = await request<Dashboard>('/dashboard');
    assert.equal(dashboard.events.length, 80);
    const compact = await request<Dashboard>('/dashboard?history=ids');
    assert.deepEqual(compact.events, []);
    const { observationKey: _observationKey, conditionKey: _conditionKey, ...visibleRuleState } = ruleState;
    assert.deepEqual(dashboard.ruleStates, [ruleState]);
    assert.deepEqual(compact.ruleStates, [visibleRuleState]);
    assert.deepEqual(store.get('ruleStates', ruleState.id), ruleState);
    assert.deepEqual(compact.recentEventIds, dashboard.events.map(event => event.id));
    assert.equal(dashboard.deliveries.find(item => item.id === recent.id)?.preview, preview);
    assert.deepEqual(compact.deliveries, dashboard.deliveries.map(({ preview: _preview, ...other }) => other));
    const detail = await request<{ deliveries: Delivery[] }>(`/events/${encodeURIComponent(recent.eventId)}/deliveries`);
    assert.equal(detail.deliveries.find(item => item.id === recent.id)?.preview, preview);
    assert.ok(JSON.stringify(compact).length < JSON.stringify(dashboard).length);
    assert.equal(dashboard.deliveries.length, 200);
    assert.ok(dashboard.events.some(event => event.id === firstEventId));
    assert.equal(dashboard.deliveries.filter(record => record.eventId === firstEventId).length, 0);

    const changes: DeliveryHistory[] = [];
    const history = new EventDeliveryHistory(state => changes.push(state), request);
    await history.load(firstEventId);
    const current = changes.at(-1)!;
    assert.equal(current.loading, false); assert.equal(current.error, null);
    assert.equal(current.deliveries?.length, 3);
    assert.deepEqual(current.deliveries!.map(record => record.channelId).sort(), [...channelIds].sort());
    assert.ok(current.deliveries!.every(record => record.eventId === firstEventId));
    assert.equal(outbound, 0);
    history.cancel();
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve())); store.close();
  }
});

test('switching event ignores late history success or failure and cancels the old request', async () => {
  const first = deferred<{ deliveries: Delivery[] }>(), second = deferred<{ deliveries: Delivery[] }>();
  const changes: DeliveryHistory[] = [], signals: AbortSignal[] = [];
  const history = new EventDeliveryHistory(state => changes.push(state), (path, options) => {
    signals.push(options.signal as AbortSignal);
    return path.includes('/first/') ? first.promise : second.promise;
  });
  const older = history.load('first'), newer = history.load('second');
  assert.equal(signals[0].aborted, true);
  second.resolve({ deliveries: [delivery('second', 'accepted')] }); await newer;
  first.reject(new Error('Old event failed after navigation')); await older;
  assert.equal(changes.at(-1)!.eventId, 'second');
  assert.equal(changes.at(-1)!.error, null);
  assert.equal(changes.at(-1)!.deliveries![0].status, 'accepted');

  const late = deferred<{ deliveries: Delivery[] }>();
  const closedChanges: DeliveryHistory[] = [];
  const closed = new EventDeliveryHistory(state => closedChanges.push(state), () => late.promise);
  const pending = closed.load('closed'); closed.cancel();
  const count = closedChanges.length;
  late.resolve({ deliveries: [delivery('closed')] }); await pending;
  assert.equal(closedChanges.length, count, 'closing the detail must not publish a late result');
});

test('failed history reads do not imply no configured channels and successful retry replaces the error', async () => {
  let call = 0;
  const changes: DeliveryHistory[] = [];
  const history = new EventDeliveryHistory(state => changes.push(state), async () => {
    call++;
    if (call === 1 || call === 3) throw new Error('History temporarily unavailable');
    return { deliveries: [delivery('event', call === 2 ? 'failed' : 'accepted')] };
  });
  await history.load('event');
  assert.equal(changes.at(-1)!.deliveries, null);
  assert.match(changes.at(-1)!.error!, /temporarily unavailable/);
  await history.load('event');
  assert.equal(changes.at(-1)!.error, null);
  assert.equal(changes.at(-1)!.deliveries![0].status, 'failed');
  await history.load('event');
  assert.equal(changes.at(-1)!.deliveries![0].status, 'failed', 'refresh failure preserves known history');
  assert.ok(changes.at(-1)!.error);
  await history.load('event');
  assert.equal(changes.at(-1)!.deliveries![0].status, 'accepted');
  assert.equal(changes.at(-1)!.error, null);
});

test('retry response immediately replaces its own record and supersedes an older history request', async () => {
  const older = deferred<{ deliveries: Delivery[] }>();
  let reads = 0;
  const changes: DeliveryHistory[] = [];
  const failed = delivery('event', 'failed');
  const sibling = { ...failed, id: 'event:webhook', channelId: 'webhook' };
  const history = new EventDeliveryHistory(state => changes.push(state), async () => {
    if (++reads > 1) return older.promise;
    return { deliveries: [failed, sibling] };
  });
  await history.load('event');
  const loading = history.load('event');
  history.applyRetryResult(delivery('other', 'accepted'));
  assert.equal(changes.at(-1)!.loading, true);
  const accepted: Delivery = { ...failed, status: 'accepted', attempts: 2 };
  history.applyRetryResult(accepted);
  assert.deepEqual(changes.at(-1)!.deliveries, [accepted, sibling]);
  older.resolve({ deliveries: [failed, sibling] });
  await loading;
  assert.equal(changes.at(-1)!.loading, false);
  assert.deepEqual(changes.at(-1)!.deliveries, [accepted, sibling]);
});

test('delivery attempts are scoped to an event and cleared when viewing another event', async () => {
  const changes: DeliveryHistory[] = [];
  const failed = delivery('failed', 'failed');
  const history = new EventDeliveryHistory(state => changes.push(state), async path => path.includes('/failed/')
    ? { deliveries: [failed], attempts: [{ ...failed, id: 'attempt-1', deliveryId: failed.id, at: '2026-11-16T00:00:00Z', lastError: 'HTTP 403' }] }
    : { deliveries: [] });
  await history.load('failed');
  assert.equal(changes.at(-1)!.attempts[0]?.lastError, 'HTTP 403');
  await history.load('different');
  assert.deepEqual(changes.at(-2)!.attempts, []);
  assert.deepEqual(changes.at(-1)!.attempts, []);
});

test('dashboard updates only change the detail revision for the selected event', () => {
  const selected = delivery('selected', 'pending');
  const unrelated = delivery('other', 'pending');
  const initial = eventDeliveryRevision([selected, unrelated], selected.eventId);
  assert.equal(eventDeliveryRevision([{ ...selected }, { ...unrelated, status: 'accepted' }], selected.eventId), initial);
  assert.notEqual(eventDeliveryRevision([{ ...selected, status: 'accepted' }], selected.eventId), initial);
  assert.notEqual(eventDeliveryRevision([{ ...selected, lastError: 'retrying' }], selected.eventId), initial);
});
