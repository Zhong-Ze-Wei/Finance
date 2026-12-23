import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(source, 'dashboard startup script is in the entry HTML');
const startup = source.replaceAll('%BASE_URL%', '/finance/');

function visit({ hash = '#asset-board', blockedStorage = false, memberRange = '180' } = {}) {
  const calls: Array<{ url: string; options: RequestInit }> = [];
  const session = new Map([['finance-expected-workspace','member'],['holdings-observer-token','fixture-token']]);
  const local = new Map([['observer-selected-asset','owner-position'],['observer-selected-asset:member','member:id'],
    ['finance-chart-daily-range','30'],['finance-chart-daily-range:member',memberRange]]);
  const window: Window = {} as Window;
  const response = new Response('{}');
  runInNewContext(startup, {
    location: { hash }, URLSearchParams, Headers, AbortSignal, window,
    sessionStorage: { getItem(key: string) {
      if (blockedStorage) throw new Error('Storage disabled');
      return session.get(key);
    } },
    localStorage: { getItem: (key: string) => local.get(key) },
    fetch(url: string, options: RequestInit) {
      calls.push({ url, options });
      return Promise.resolve(response);
    },
  });
  return { calls, window, response };
}

test('early dashboard request keeps the base path and binds reuse to the selected workspace and credentials', async () => {
  const path = '/dashboard?view=workspace&initialChart=member%3Aid&technical=defer&chartDays=180';
  const { calls, window, response } = visit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/finance/api/v1' + path);
  assert.equal(new Headers(calls[0].options.headers).get('X-Finance-Workspace'), 'member');
  assert.equal(new Headers(calls[0].options.headers).get('Authorization'), 'Bearer fixture-token');
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.priority, 'high');
  assert.equal(await window.takeFinanceDashboard?.(path,'member','fixture-token'), response);
  assert.equal(window.takeFinanceDashboard, undefined);
  assert.equal(visit().window.takeFinanceDashboard?.(path,'owner','fixture-token'), undefined);
  assert.equal(visit().window.takeFinanceDashboard?.(path,'member','new-token'), undefined);
});

test('startup uses the current workspace chart range, with a bounded default for invalid preferences', () => {
  assert.match(visit({memberRange:'0'}).calls[0].url, /&chartDays=0$/);
  assert.match(visit({memberRange:'360'}).calls[0].url, /&chartDays=90$/);
  for (const memberRange of ['365','1096','1826','3652']) assert.match(visit({memberRange}).calls[0].url, /&chartDays=0$/);
});

test('portfolio requests only the workspace, including a cold start from the phone icon',()=>{
  for(const hash of ['', '#holdings'])assert.deepEqual(visit({hash}).calls.map(c=>c.url),['/finance/api/v1/dashboard?view=workspace']);
});

test('direct ETF discovery bootstraps a single chart-free workspace request without crossing identities', async () => {
  const {calls,window,response}=visit({hash:'#discover'});
  const path='/dashboard?view=workspace';
  assert.deepEqual(calls.map(c=>c.url),['/finance/api/v1'+path]);
  assert.equal(await window.takeFinanceDashboard?.(path,'member','fixture-token'),response);
  assert.equal(window.takeFinanceDashboard,undefined);
  assert.equal(visit({hash:'#discover'}).window.takeFinanceDashboard?.(path,'owner','fixture-token'),undefined);
});

test('dashboard startup leaves activation and unavailable storage to the normal application flow', () => {
  for (const scenario of [{ hash: '#invite=example' }, { blockedStorage: true }]) {
    const { calls, window } = visit(scenario);
    assert.equal(calls.length, 0);
    assert.equal(window.takeFinanceDashboard, undefined);
  }
});
