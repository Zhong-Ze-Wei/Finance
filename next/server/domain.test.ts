import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.ts';
import { createPosition, decimal, evaluateRule, factorValues, getSettings, positionView, saveSettings, validateRule } from './domain.ts';
import { createEngine, DEMO_ETF, seedDemo } from './engine.ts';
import { parseHoldingDraft, valueHolding } from '../shared/holding.ts';
import type { EventRecord, Quote, Rule, RuleState } from '../shared/contracts.ts';

const at = new Date('2026-11-13T07:00:00Z');
const position = { ...createPosition({quantity: '1000', averageCost: '3'}, DEMO_ETF.id, at), id: 'p' };
const quote = (price: string, minute: number): Quote => ({instrumentId: DEMO_ETF.id, price, currency: 'CNY', asOf: new Date(at.getTime() + minute * 60000).toISOString(), receivedAt: at.toISOString(), quality: 'fresh', source: 'fixture'});
const rule = (overrides: Partial<Rule> = {}) => ({...validateRule({positionId: 'p', name: '阈值', metric: 'price', threshold: '3.20', operator: 'below', cooldownMinutes: 0}), ...overrides});
const evaluate = (r: Rule, price: string, minute: number, state?: RuleState) => { const q = quote(price, minute); return evaluateRule(r, positionView(position, DEMO_ETF, q), q, state, new Date(q.asOf)); };

test('十进制持仓不会产生二进制浮点误差；零成本收益率未知；空头方向正确', () => {
  assert.equal(decimal('0.100000000000000001', '数量'), '0.100000000000000001');
  const view = positionView({...position, quantity: '0.1', averageCost: '0.2'}, DEMO_ETF, quote('0.3', 0));
  assert.equal(view.profit, '0.01'); assert.equal(view.profitPercent, '50');
  assert.equal(positionView({...position, averageCost: '0'}, DEMO_ETF, quote('3', 0)).profitPercent, null);
  assert.equal(positionView({...position, direction: 'short'}, DEMO_ETF, quote('2.9', 0)).profit, '100');
  assert.throws(() => decimal('-1', '数量', {positive: true}));
});
test('form inputs preserve full quantity precision and share the server valuation for missing and stale prices',()=>{
  assert.deepEqual(parseHoldingDraft('0.000000000000000001','.5'),{quantity:'0.000000000000000001',averageCost:'0.5'});
  for(const amount of ['','0','-1','1e-9','0.0000000000000000001','1000000000000000000000000000001']){
    assert.equal(parseHoldingDraft(amount,'1'),null);
  }
  assert.deepEqual(parseHoldingDraft('0.004','0'),{quantity:'0.004',averageCost:'0'});
  const draft={...position,quantity:'0.004',averageCost:'0',direction:'short' as const};
  const stale={...quote('2.9',0),quality:'stale' as const};
  for(const market of [undefined,stale]){
    const expected=valueHolding(draft,market?.price);
    const saved=positionView(draft,DEMO_ETF,market);
    for(const key of ['costValue','marketValue','profit','profitPercent'] as const) assert.equal(saved[key],expected[key]);
  }
  assert.equal(valueHolding(draft).marketValue,null);
  assert.equal(valueHolding(draft,'2.9').profit,'-0.0116');
  assert.equal(valueHolding(draft,'2.9').profitPercent,null);
});
test('关注项保留真实行情，数量成本未知且价格规则不会生成虚构盈亏', () => {
  const watched = createPosition({holdingEnabled:false, quantity:'999', averageCost:'999'}, DEMO_ETF.id, at);
  assert.equal(watched.quantity,'0'); assert.equal(watched.averageCost,'0');
  const q = quote('3.1',0), view = positionView(watched,DEMO_ETF,q);
  assert.equal(view.quote?.price,'3.1');
  for (const value of [view.costValue,view.marketValue,view.profit,view.profitPercent]) assert.equal(value,null);
  const event = evaluateRule(rule({initialTrigger:true}),view,q,undefined,at).event;
  assert.ok(event); assert.match(event.body,/仅关注/); assert.doesNotMatch(event.body,/持仓 0|浮盈亏 0/);
  for (const metric of ['profit','profitPercent','profitDrawdownPercent'] as const) assert.equal(evaluateRule(rule({metric,initialTrigger:true}),view,q,undefined,at).reason,'holding_required');
  assert.throws(()=>createPosition({holdingEnabled:'false'},DEMO_ETF.id));
});
test('首次只建立状态，等于阈值触发一次；相同与乱序行情不会重复', () => {
  const r = rule(); const a = evaluate(r, '3.22', 0); assert.equal(a.event, null);
  const b = evaluate(r, '3.20', 1, a.state); assert.ok(b.event); assert.equal(Number(b.event.evidence.value), 3.2);
  assert.equal(evaluate(r, '3.19', 1, b.state).event, null);
  assert.equal(evaluate(r, '3.22', 0, b.state).reason, 'duplicate_or_out_of_order');
  const c = evaluate(r, '3.21', 2, b.state);
  assert.ok(evaluate(r, '3.19', 3, c.state).event);
});
test('首次已满足只有显式 initialTrigger 才发；单次状态在冷却后仍保留', () => {
  assert.equal(evaluate(rule(), '3.10', 0).event, null);
  const r = rule({initialTrigger: true, mode: 'once'});
  const a = evaluate(r, '3.1', 0); assert.ok(a.event);
  const b = evaluate(r, '3.3', 1, a.state);
  assert.equal(evaluate(r, '3.1', 1000, b.state).reason, 'once_completed');
});
test('盈利条件比较持仓利润，不误把金额当作价格', () => {
  const r = rule({metric: 'profit', threshold: '200', operator: 'above'});
  const a = evaluate(r, '3.19', 0);
  const b = evaluate(r, '3.21', 1, a.state); assert.equal(b.event?.evidence.value, '210');
});
test('收益率提醒、价格回撤、利润回吐有各自口径；持仓成本变化重建利润基线', () => {
  const r = rule({metric: 'profitPercent', threshold: '10', operator: 'above'});
  assert.ok(evaluate(r, '3.3', 1, evaluate(r, '3.2', 0).state).event);
  const draw = rule({metric: 'profitDrawdownPercent', threshold: '30', operator: 'above'});
  const a = evaluate(draw, '3.3', 0); const b = evaluate(draw, '3.21', 1, a.state);
  assert.equal(b.event?.evidence.value, '30');
  const q = quote('3.21', 2);
  const reset = evaluateRule(draw, positionView({...position, averageCost: '3.1', version: 2}, DEMO_ETF, q), q, b.state, new Date(q.asOf));
  assert.equal(reset.event, null); assert.equal(reset.state.peakProfit, '110');
});
test('冷却抑制事件但保留观测状态；恢复后新的穿越可触发', () => {
  const r = rule({cooldownMinutes: 60});
  let state = evaluate(r, '3.3', 0).state;
  state = evaluate(r, '3.1', 1, state).state;
  state = evaluate(r, '3.3', 2, state).state;
  const blocked = evaluate(r, '3.1', 3, state); assert.equal(blocked.reason, 'cooldown');
  assert.equal(evaluate(r, '3.1', 4, blocked.state).reason, 'not_crossed');
  state = evaluate(r, '3.3', 70, blocked.state).state;
  assert.ok(evaluate(r, '3.1', 71, state).event);
});
test('过期、错误币种、未来行情和不足指标不触发', () => {
  const r = rule({initialTrigger: true}), q = quote('3.1', 0), view = positionView(position, DEMO_ETF, q);
  assert.equal(evaluateRule(r, view, {...q, quality: 'stale'}, undefined, at).event, null);
  assert.equal(evaluateRule(r, view, {...q, currency: 'USD'}, undefined, at).event, null);
  assert.equal(evaluateRule(r, view, quote('3.1', 5), undefined, at).event, null);
  assert.equal(evaluate(rule({metric: 'rsi', initialTrigger: true}), '3.1', 0).reason, 'insufficient_data');
});
test('因子预热与固定向量：RSI上涨=100，横盘=50；未来数据不会污染前缀', () => {
  const bars = (n: number, flat = false) => Array.from({length: n}, (_, i) => ({time: new Date(at.getTime() + i * 86400000).toISOString(), open: '1', high: '100', low: '1', close: String(flat ? 10 : i + 1)}));
  assert.equal(factorValues(bars(14)).rsi, null);
  assert.equal(factorValues(bars(20)).rsi, '100');
  assert.equal(factorValues(bars(20, true)).rsi, '50');
  assert.equal(factorValues(bars(20, true)).maDeviation, '0');
});
test('SQLite事务回滚；重启后规则和事件持久化，重复检查不二次发送', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-state-')); const path = join(dir, 'db.sqlite');
  try {
    let store = new Store(path);
    assert.throws(() => store.transaction(() => { store.put('test', {id: 'a'}); throw new Error('rollback'); })); assert.equal(store.get('test', 'a'), undefined);
    seedDemo(store, at); let engine = createEngine(store, {now: () => new Date(at.getTime() + 60000)});
    engine.advanceDemo(); const count = store.list('events').length; assert.ok(count > 0);
    store.close(); store = new Store(path); engine = createEngine(store, {now: () => new Date(at.getTime() + 120000)});
    assert.equal(engine.evaluateAll(), 0); assert.equal(store.list('events').length, count); store.close();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
test('历史回放确定性、无投递副作用、当前持仓假设明确', () => {
  const store = new Store(); seedDemo(store, at); const engine = createEngine(store, {now: () => at});
  const first = engine.replay('demo:price', undefined), second = engine.replay('demo:price', undefined);
  assert.deepEqual(first, second); assert.equal(store.list<EventRecord>('events').length, 0); assert.equal(store.list('deliveries').length, 0);
  const withSessionDate = engine.replay('demo:price', [
    { time: '2026-10-02T00:00:00Z', sessionDate: '2026-10-01', open: '3', high: '4', low: '2', close: '3' },
    { time: '2026-10-03T00:00:00Z', sessionDate: '2026-10-02', open: '3', high: '4', low: '2', close: '3' },
  ]);
  assert.equal(withSessionDate.summary.fromSession, '2026-10-01');
  assert.equal(withSessionDate.summary.toSession, '2026-10-02');
  assert.equal(withSessionDate.points[0].sessionDate, '2026-10-01');
  assert.match(first.summary.mode, /假设/); assert.equal(first.summary.deliveries, 0); store.close();
});
test('数据库租约防止两进程同时领取任务，过期后可恢复', () => {
  const store = new Store(); assert.equal(store.acquireLease('poll', 'a', 100, 0), true); assert.equal(store.acquireLease('poll', 'b', 100, 1), false); assert.equal(store.acquireLease('poll', 'b', 100, 101), true); store.close();
});
test('未选择报告渠道时仅保存，不自动发送给全部已配置渠道', () => {
  const store = new Store(); seedDemo(store, at); const engine = createEngine(store, {now: () => at});
  const report = engine.report(); assert.deepEqual(report.channelIds, []); assert.equal(store.list('deliveries').length, 0); store.close();
});

test('分步提醒按上次触发价双向比较，低价ETF使用精确步长；重复行情不发送', () => {
 const r=validateRule({positionId:'p',metric:'price',threshold:'1',operator:'below',mode:'step',stepSize:'0.01',initialTrigger:true,cooldownMinutes:0});
 let a=evaluate(r,'0.7',0);assert.ok(a.event);assert.equal(a.state.stepAnchor,'0.7');
 let b=evaluate(r,'0.709',1,a.state);assert.equal(b.event,null);assert.equal(b.state.stepAnchor,'0.7');
 let c=evaluate(r,'0.71',2,b.state);assert.ok(c.event);assert.equal(c.state.stepAnchor,'0.71');
 assert.equal(evaluate(r,'0.69',2,c.state).event,null);
 let d=evaluate(r,'1.1',3,c.state);assert.equal(d.event,null);assert.equal(d.state.stepAnchor,'0.71');
 let e=evaluate(r,'0.70',4,d.state);assert.ok(e.event);assert.equal(e.state.stepAnchor,'0.7');
});
test('分步首次基线、冷却和暂停不消费未发送的价格步长', () => {
 const r=validateRule({positionId:'p',metric:'price',threshold:'3.2',operator:'below',mode:'step',stepSize:'0.1',cooldownMinutes:10});
 let a=evaluate(r,'3',0);assert.equal(a.event,null);assert.equal(a.state.stepAnchor,'3');
 let b=evaluate(r,'2.9',1,a.state);assert.ok(b.event);
 let c=evaluate(r,'2.7',2,b.state);assert.equal(c.reason,'cooldown');assert.equal(c.state.stepAnchor,'2.9');
 let paused=evaluate({...r,enabled:false},'2.5',3,c.state);assert.equal(paused.state.stepAnchor,'2.9');
 let d=evaluate(r,'2.7',11,paused.state);assert.ok(d.event);assert.equal(d.state.stepAnchor,'2.7');
});
test('分步价格变更重建基线，名称修改保留基线；非法或非价格步长拒绝', () => {
 const r=validateRule({positionId:'p',metric:'price',threshold:'3.2',mode:'step',stepSize:'0.1',cooldownMinutes:0,initialTrigger:false});
 let a=evaluate(r,'3',0);
 const renamed=validateRule({name:'重命名'},r);let b=evaluate(renamed,'2.9',1,a.state);assert.ok(b.event);
 const changed=validateRule({stepSize:'0.2'},renamed);let c=evaluate(changed,'2.5',2,b.state);assert.equal(c.event,null);assert.equal(c.state.stepAnchor,'2.5');
 for(const stepSize of ['0','-1','bad',undefined]) assert.throws(()=>validateRule({positionId:'p',threshold:'3',mode:'step',stepSize}));
 assert.throws(()=>validateRule({positionId:'p',metric:'rsi',threshold:'30',mode:'step',stepSize:'1'}));
});


test('report includes only triggered rules in the configured local day up to generation', () => {
  const store = new Store();
  try {
    seedDemo(store, at);
    const fixture = (id: string, kind: EventRecord['kind'], occurredAt: string) =>
      store.put<EventRecord>('events', { id, kind, occurredAt, title: id, body: '', channelIds: [], evidence: {} });
    fixture('上一日', 'rule', '2026-11-15T15:59:59.000Z');
    fixture('午夜触发', 'rule', '2026-11-15T16:00:00.000Z');
    fixture('外部通知', 'external', '2026-11-16T01:00:00.000Z');
    fixture('生成之后', 'rule', '2026-11-16T03:00:01.000Z');
    const engine = createEngine(store, { now: () => new Date('2026-11-16T03:00:00.000Z') });
    const report = engine.report(true);
    assert.match(report.body, /00:00 午夜触发/);
    assert.doesNotMatch(report.body, /上一日|外部通知|生成之后/);
    assert.deepEqual(report.evidence.ruleEventIds, ['午夜触发']);
    assert.equal(report.evidence.ruleEventCount, 1);
    assert.deepEqual(engine.report(true), report);
    assert.equal(store.list('deliveries').length, 0);
  } finally { store.close(); }
});

test('report compares watch quotes across snapshots and identifies unchanged quote timestamps', () => {
  const store = new Store();
  try {
    store.put('instruments', DEMO_ETF);
    store.put('positions', { ...position, holdingEnabled: false });
    let now = at;
    const engine = createEngine(store, { now: () => now });
    store.put('quotes', { ...quote('3.00', 0), id: DEMO_ETF.id });
    assert.doesNotMatch(engine.report().body, /较上次报告报价/);
    now = new Date(quote('3.15', 1).asOf);
    store.put('quotes', { ...quote('3.15', 1), id: DEMO_ETF.id });
    assert.match(engine.report().body, /较上次报告报价 \+5\.00%/);
    const repeated = engine.report();
    assert.match(repeated.body, /沿用上次报告报价/);
    assert.doesNotMatch(repeated.body, /较上次报告报价|浮盈亏/);
    assert.equal(store.list('deliveries').length, 0);
  } finally { store.close(); }
});

test('weekly reporting uses the local Sunday schedule and isolates its comparison baseline', () => {
  const store = new Store();
  try {
    saveSettings(store, { ...getSettings(store), reportEnabled: true, reportHour: 20,
      reportFrequency: 'weekly', timezone: 'Asia/Shanghai' });
    const engine = createEngine(store);
    const fixture = (id: string, occurredAt: string) => store.put<EventRecord>('events', {
      id, occurredAt, kind: 'rule', title: id, body: '', channelIds: [], evidence: {},
    });
    fixture('前一周', '2026-11-15T15:59:59.000Z');
    fixture('周一触发', '2026-11-15T16:00:00.000Z');
    fixture('周日触发', '2026-11-22T11:59:00.000Z');
    const preview = engine.report(false, true, new Date('2026-11-18T12:00:00Z'), 'weekly');
    assert.match(preview.title, /2026-11-16 至 2026-11-18/);
    assert.deepEqual(preview.evidence.ruleEventIds, ['周一触发']);
    assert.equal(store.get('meta', 'last-weekly-report'), undefined);
    assert.equal(engine.reportIfDue(new Date('2026-11-21T12:00:00Z')), undefined);
    assert.equal(engine.reportIfDue(new Date('2026-11-22T11:59:59Z')), undefined);
    const report = engine.reportIfDue(new Date('2026-11-22T12:00:00Z'))!;
    assert.equal(report.id, 'report:weekly:2026-11-16');
    assert.deepEqual(report.evidence.ruleEventIds, ['周日触发', '周一触发']);
    assert.match(report.body, /本周规则触发/);
    assert.doesNotMatch(report.body, /前一周/);
    assert.ok(store.get('meta', 'last-weekly-report'));
    assert.equal(store.get('meta', 'last-report'), undefined);
    assert.deepEqual(engine.reportIfDue(new Date('2026-11-22T13:00:00Z')), report);
    assert.equal(store.list('deliveries').length, 0);
  } finally { store.close(); }
});

test('SQLite storage exhaustion preserves the original error after automatic rollback', () => {
  const store = new Store();
  try {
    const pages = Number(store.db.prepare('PRAGMA page_count').get()!.page_count);
    store.db.exec(`PRAGMA max_page_count = ${pages + 1}`);
    assert.throws(
      () => store.transaction(() => store.put('test', { id: 'oversized', value: 'x'.repeat(500_000) })),
      { errcode: 13 },
    );
    assert.equal(store.db.isTransaction, false);
    assert.equal(store.get('test', 'oversized'), undefined);
    store.transaction(() => store.put('test', { id: 'small' }));
    assert.ok(store.get('test', 'small'));
  } finally {
    store.close();
  }
});
