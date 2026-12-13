import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Store } from './store.ts';
import { getBoard, saveBoard } from './board.ts';
import { createApplication } from './app.ts';
import { seedDemo } from './engine.ts';

test('卡片顺序与隐藏在重启后保留，独立于持仓与提醒状态', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-board-'));
  let store = new Store(join(dir, 'state.sqlite'));
  try {
    seedDemo(store);
    const positions = store.list('positions'), rules = store.list('rules');
    const first = getBoard(store);
    const saved = saveBoard(store, { version: first.version, order: [...first.order].reverse(), hiddenIds: [first.order[0]] });
    assert.equal(saved.version, 1);
    assert.deepEqual(store.list('positions'), positions);
    assert.deepEqual(store.list('rules'), rules);
    store.close(); store = new Store(join(dir, 'state.sqlite'));
    assert.deepEqual(getBoard(store), saved);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('两个页面同时排列时拒绝旧版本，不覆盖已保存顺序', () => {
  const store = new Store();
  try {
    seedDemo(store); const first = getBoard(store);
    const winner = saveBoard(store, { ...first, order: [...first.order].reverse() });
    assert.throws(() => saveBoard(store, { ...first, hiddenIds: first.order }), { status: 409, code: 'VERSION_CONFLICT' });
    assert.deepEqual(getBoard(store), winner);
  } finally { store.close(); }
});

test('新增与删除卡片使旧排列草稿失效，读取不会丢失新卡', () => {
  const store = new Store();
  try {
    store.put('positions', { id: 'a' }); store.put('positions', { id: 'b' });
    const saved = saveBoard(store, { version: 0, order: ['b', 'a'], hiddenIds: ['a'] });
    store.put('positions', { id: 'c' });
    assert.deepEqual(getBoard(store).order, ['b', 'a', 'c']);
    assert.throws(() => saveBoard(store, saved), { status: 409, code: 'BOARD_MEMBERSHIP_CHANGED' });
    const fresh = getBoard(store);
    store.remove('positions', 'a');
    assert.throws(() => saveBoard(store, fresh), { status: 409, code: 'BOARD_MEMBERSHIP_CHANGED' });
    assert.deepEqual(getBoard(store), { version: 1, order: ['b', 'c'], hiddenIds: [] });
  } finally { store.close(); }
});

test('无效排列整体拒绝，隐藏全部仍能保留管理入口所需数据', () => {
  const store = new Store();
  try {
    store.put('positions', { id: 'a' }); store.put('positions', { id: 'b' });
    const first = getBoard(store);
    for (const bad of [null, [], { ...first, version: '0' }, { ...first, order: ['a', 'a'] }, { ...first, hiddenIds: ['a', 'a'] }, { ...first, order: ['a'] }, { ...first, hiddenIds: ['missing'] }]) {
      assert.throws(() => saveBoard(store, bad)); assert.deepEqual(getBoard(store), first);
    }
    const allHidden = saveBoard(store, { ...first, hiddenIds: first.order });
    assert.deepEqual(allHidden.hiddenIds, ['a', 'b']);
    assert.deepEqual(store.list<{id:string}>('positions').map(p => p.id), ['a', 'b']);
  } finally { store.close(); }
});

test('真实HTTP接口鉴权、保存与dashboard排列契约一致', async () => {
  const store = new Store(); seedDemo(store);
  const token = 'board-regression-token-long-enough';
  const { app } = createApplication({ store, token });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  try {
    const denied = await fetch(`${url}/board`); assert.equal(denied.status, 401); await denied.body?.cancel();
    const original = await (await fetch(`${url}/board`, { headers })).json() as ReturnType<typeof getBoard>;
    const response = await fetch(`${url}/board`, { method: 'PUT', headers, body: JSON.stringify({ ...original, order: [...original.order].reverse(), hiddenIds: [original.order[0]] }) });
    assert.equal(response.status, 200); const saved = await response.json();
    const dashboard = await (await fetch(`${url}/dashboard`, { headers })).json() as { board: unknown };
    assert.deepEqual(dashboard.board, saved);
    const stale = await fetch(`${url}/board`, { method: 'PUT', headers, body: JSON.stringify(original) });
    assert.equal(stale.status, 409); await stale.body?.cancel();
    const outside = await fetch(`${url}/board`, { method: 'PUT', headers: { ...headers, Origin: 'https://outside.example' }, body: JSON.stringify(saved) });
    assert.equal(outside.status, 403); await outside.body?.cancel();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});
