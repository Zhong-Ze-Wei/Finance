import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { api, formatNumber, getToken, json, setToken, signed } from '../web/api.ts';

// Pure client contract tests: no browser, DOM renderer, local server, or network.
// The API helper only needs storage, events, and fetch; all three are isolated here.
function clientEnvironment(t: TestContext) {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    clear() { values.clear(); },
    getItem(key) { return values.get(key) ?? null; },
    key(index) { return [...values.keys()][index] ?? null; },
    removeItem(key) { values.delete(key); },
    setItem(key, value) { values.set(key, String(value)); },
  };
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: events, configurable: true });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return { events, storage };
}

test('client: sends bearer identity and cookies without discarding caller headers', async t => {
  clientEnvironment(t);
  setToken('test-only-observer-token');
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.equal(url, '/api/v1/positions');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.method, 'POST');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer test-only-observer-token');
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(headers.get('X-Request-ID'), 'test-request');
    assert.deepEqual(JSON.parse(String(init?.body)), { quantity: '12.5' });
    return Response.json({ id: 'position-1', quantity: '12.5' }, { status: 201 });
  });
  const result = await api<{ id: string }>('/positions', { ...json({ quantity: '12.5' }), headers: { 'X-Request-ID': 'test-request' } });
  assert.equal(result.id, 'position-1');
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('client: clearing session token removes the bearer header but retains cookie auth', async t => {
  clientEnvironment(t);
  setToken('old-token');
  setToken('');
  assert.equal(getToken(), '');
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ positions: [] });
  });
  assert.deepEqual(await api('/positions'), { positions: [] });
});

test('client: HTTP 401 dispatches unauthorized once and rejects the request', async t => {
  const { events } = clientEnvironment(t);
  let unauthorized = 0;
  events.addEventListener('observer:unauthorized', () => { unauthorized++; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '访问令牌已失效' }, { status: 401 }));
  await assert.rejects(api('/dashboard'), /访问令牌已失效/);
  assert.equal(unauthorized, 1);
});

test('client: malformed 401 still invalidates the authenticated session', async t => {
  const { events } = clientEnvironment(t);
  let unauthorized = 0;
  events.addEventListener('observer:unauthorized', () => { unauthorized++; });
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>expired session</html>', { status: 401 }));
  await assert.rejects(api('/dashboard'), /无法读取的内容（401）/);
  assert.equal(unauthorized, 1);
});

test('client: HTTP 503 rejects rather than replacing a previously loaded list with an empty result', async t => {
  const { events } = clientEnvironment(t);
  let unauthorized = 0;
  events.addEventListener('observer:unauthorized', () => { unauthorized++; });
  const previous = [{ id: 'position-existing', quantity: '1000' }];
  let displayedPositions = previous;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '数据服务暂时不可用' }, { status: 503 }));
  await assert.rejects(async () => {
    // Model the caller's success-only assignment, without rendering a component.
    displayedPositions = await api<typeof previous>('/positions');
  }, /数据服务暂时不可用/);
  assert.strictEqual(displayedPositions, previous);
  assert.equal(unauthorized, 0);
});

for (const status of [200, 503]) {
  test(`client: malformed JSON at HTTP ${status} is an error, never an empty successful payload`, async t => {
    clientEnvironment(t);
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>proxy error</html>', { status, headers: { 'Content-Type': 'text/html' } }));
    await assert.rejects(api('/dashboard'), new RegExp(`无法读取的内容（${status}）`));
  });
}

test('client: network rejection is propagated and does not produce an empty list', async t => {
  clientEnvironment(t);
  const failure = new TypeError('Network request failed');
  t.mock.method(globalThis, 'fetch', async () => { throw failure; });
  await assert.rejects(api('/positions'), error => error === failure);
});

test('client: structured conflict errors retain their explanatory message', async t => {
  clientEnvironment(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: '持仓已被修改，请刷新后重试' } }, { status: 409 }));
  await assert.rejects(api('/positions/position-1', json({ version: 1 }, 'PATCH')), /持仓已被修改，请刷新后重试/);
});

test('client: legitimate successful empty collection remains distinguishable from failure', async t => {
  clientEnvironment(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  assert.deepEqual(await api('/positions'), []);
});

test('client: missing or invalid financial values stay unknown rather than displaying zero', () => {
  for (const value of [null, undefined, '', 'not-a-number', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatNumber(value), '—');
    assert.equal(signed(value), '—');
  }
  assert.equal(formatNumber('0'), '0.00');
  assert.equal(signed('0'), '0.00');
  assert.equal(signed('12.5'), '+12.50');
  assert.equal(signed('-12.5'), '-12.50');
});
