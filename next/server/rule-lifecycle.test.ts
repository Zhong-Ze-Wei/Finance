import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Position, Quote, Rule, RuleState } from '../shared/contracts.ts';
import { createPosition, evaluateRule, positionView, reconcileRuleState, validateRule } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { cardRuleStatus, ruleStatus } from '../web/rule-status.ts';
import { ruleInventory } from '../web/rule-inventory.ts';
import { ruleObservation } from '../web/rule-observation.ts';
import { nearestMonitoredPriceTarget } from '../web/price-target.ts';

const instrument = CATALOGUE[0], start = Date.parse('2026-11-16T02:00:00Z');
const position = createPosition({ quantity: '100', averageCost: '3' }, instrument.id, new Date(start));
const rule = validateRule({ positionId: position.id, threshold: '3.2', operator: 'below', mode: 'once', initialTrigger: true, cooldownMinutes: 60 });
test('rule inventory includes hidden assets in saved order and searches by asset or rule without exposing orphan rules', () => {
  const another = {...position,id:'hidden'};
  const hiddenInstrument = {...instrument,name:'黄金',symbol:'OANDA:XAUUSD'};
  const views = [positionView(position,instrument),positionView(another,hiddenInstrument)];
  const enabled = {...rule,id:'hidden-rule',positionId:another.id,name:'长期价格',enabled:true};
  const disabled = {...rule,enabled:false};
  const board = {version:3,order:[another.id,position.id],hiddenIds:[another.id]};
  const finished = {...rule,id:'finished'};
  const dashboard = {positions:views,board,rules:[disabled,enabled,finished,{...rule,id:'orphan',positionId:'missing'}],
    ruleStates:[{...evaluate(rule,'3.1',0).state,id:finished.id}]};
  const inventory = (view:Parameters<typeof ruleInventory>[1],search='') => ruleInventory(dashboard,view,search,()=>undefined);
  const all = inventory('all');
  assert.deepEqual(all.counts,{all:3,monitoring:0,waiting:1,stopped:2});
  assert.deepEqual(all.groups.map(group=>[group.position.id,group.hidden]),[[another.id,true],[position.id,false]]);
  assert.deepEqual(inventory('waiting','ＸＡＵＵＳＤ').groups[0].rules,[enabled]);
  assert.deepEqual(inventory('all','长期价格').groups[0].rules,[enabled]);
  assert.deepEqual(inventory('stopped','黄金').groups,[]);
  assert.deepEqual(inventory('stopped').groups[0].rules,[disabled,finished]);
  assert.equal(inventory('all','没有此规则').total,3);
  assert.equal(inventory('all','没有此规则').counts.all,0);
});
function evaluate(r: Rule, price: string, minute: number, state?: RuleState, p = position) {
  const at = new Date(start + minute * 60000), quote: Quote = { instrumentId: instrument.id, price, currency: instrument.currency, asOf: at.toISOString(), receivedAt: at.toISOString(), source: 'isolated fixture', quality: 'fresh' };
  return evaluateRule(r, positionView(p, instrument, quote), quote, state, at);
}

test('price observations distinguish initial match, reset, threshold equality and cooldown with server evidence',()=>{
  const recurring = {...rule,mode:'cross' as const,initialTrigger:false};
  const initial = evaluate(recurring,'3.1',0);
  assert.equal(initial.state.evaluation?.outcome,'initial_inside');
  assert.equal(initial.event,null);
  const inside = evaluate(recurring,'3.0',1,initial.state);
  assert.equal(inside.state.evaluation?.outcome,'waiting_reset');
  const outside = evaluate(recurring,'3.3',2,inside.state);
  assert.equal(outside.state.evaluation?.outcome,'outside');
  const crossed = evaluate(recurring,'3.2',3,outside.state);
  assert.equal(crossed.state.evaluation?.outcome,'triggered');
  assert.equal(crossed.event?.occurredAt,crossed.state.evaluation?.at);
  const reset = evaluate(recurring,'3.3',4,crossed.state);
  const suppressed = evaluate(recurring,'3.2',5,reset.state);
  assert.deepEqual(suppressed.state.evaluation,{at:new Date(start+5*60_000).toISOString(),outcome:'cooldown',
    cooldownUntil:new Date(start+63*60_000).toISOString()});
  assert.equal(suppressed.event,null);
  assert.match(ruleObservation(recurring,suppressed.state)?.text ?? '',/冷却/);
  const changed = validateRule({threshold:'3.05'},recurring);
  const pending = reconcileRuleState(changed,position,suppressed.state);
  assert.equal(ruleObservation(changed,pending),null);
  assert.equal(ruleStatus(changed,pending,undefined,'fresh').label,'等待新行情');
  assert.equal(evaluate(changed,'3.0',5,pending).reason,'duplicate_or_out_of_order');
  const {evaluation,...legacy} = outside.state;
  assert.equal(ruleObservation(recurring,legacy)?.evaluatedAt,null);
  assert.equal(ruleObservation(changed,outside.state),null);
});

test('rule watermark compares instants and only applies to quotes from the same instrument',()=>{
  const recurring = {...rule,mode:'cross' as const,initialTrigger:false};
  const old = evaluate(recurring,'3.3',10).state;
  const asOf = new Date(start+10*60_000).toISOString().replace('.000Z','Z');
  const quote:Quote={instrumentId:instrument.id,price:'3.1',currency:instrument.currency,asOf,receivedAt:asOf,source:'fixture',quality:'fresh'};
  const now=new Date(start+11*60_000);
  const duplicate=evaluateRule(recurring,positionView(position,instrument,quote),quote,old,now);
  assert.equal(duplicate.reason,'duplicate_or_out_of_order');
  assert.deepEqual(duplicate.state.evaluation,old.evaluation);
  const other={...instrument,id:'other-instrument'};
  const updated={...position,instrumentId:other.id,version:2};
  const earlier=new Date(start+9*60_000).toISOString();
  const next={...quote,instrumentId:other.id,asOf:earlier,receivedAt:earlier};
  const observation=evaluateRule(recurring,positionView(updated,other,next),next,old,now);
  assert.equal(observation.state.lastObservedAt,earlier);
  assert.equal(observation.state.evaluation?.outcome,'initial_inside');
  assert.equal(observation.event,null);
});
test('renaming, notification channels, pause/resume and thesis edits preserve once latch and all observation history', () => {
  const fired = evaluate(rule, '3.1', 0).state;
  let updated = validateRule({ name: '新名称', channelIds: ['mail'], enabled: false }, rule);
  const p = { ...position, thesis: '新理由', account: '新账户', version: 2 };
  const paused = evaluate(updated, '3.3', 1, fired, p);
  assert.equal(paused.event, null); assert.equal(paused.state.fired, true);
  assert.equal(paused.state.previousValue, fired.previousValue); assert.equal(paused.state.peakPrice, fired.peakPrice);
  assert.equal(paused.state.lastTriggeredAt, fired.lastTriggeredAt);
  updated = validateRule({ enabled: true }, updated);
  const unmatched = evaluate(updated, '3.3', 2, paused.state, p);
  assert.equal(evaluate(updated, '3.1', 120, unmatched.state, p).event, null);
  assert.equal(unmatched.state.sequence, 1);
});
test('metadata edits preserve recurring cooldown and threshold changes do not erase price high watermarks', () => {
  const recurring = { ...rule, mode: 'cross' as const };
  const fired = evaluate(recurring, '3.1', 0).state;
  const changed = validateRule({ name: '仍然冷却中' }, recurring);
  const above = evaluate(changed, '3.5', 1, fired).state;
  assert.equal(evaluate(changed, '3.1', 2, above).reason, 'cooldown');
  const threshold = reconcileRuleState(validateRule({ threshold: '3.0' }, changed), position, above);
  assert.equal(threshold.previousMatched, null); assert.equal(threshold.peakPrice, '3.5');
  assert.equal(threshold.lastObservedAt, above.lastObservedAt); assert.equal(threshold.lastTriggeredAt, fired.lastTriggeredAt);
  assert.equal(threshold.fired, true); assert.equal(threshold.sequence, 1);
});
test('holding edits reset profit baseline only and cannot silently re-arm completed reminders', () => {
  const price = evaluate(rule, '3.1', 0).state;
  const changedPosition = { ...position, quantity: '200', averageCost: '3.05', version: 2 };
  assert.equal(reconcileRuleState(rule, changedPosition, price).peakPrice, price.peakPrice);
  const profitRule = validateRule({ metric: 'profit', operator: 'above', threshold: '5' }, rule);
  const fired = evaluate(profitRule, '3.1', 0).state;
  const reset = reconcileRuleState(profitRule, changedPosition, fired);
  assert.equal(reset.previousValue, null); assert.equal(reset.peakProfit, null);
  assert.equal(reset.fired, true); assert.equal(reset.lastTriggeredAt, fired.lastTriggeredAt);
  assert.equal(evaluate(profitRule, '3.5', 120, reset, changedPosition).event, null);
});
test('legacy states upgrade conservatively without losing completed or cooldown history', () => {
  const { observationKey, conditionKey, ...legacy } = evaluate(rule, '3.1', 0).state;
  const same = reconcileRuleState(rule, position, legacy);
  assert.equal(same.previousValue, '3.1'); assert.ok(same.observationKey);
  const unknown = reconcileRuleState(validateRule({ threshold: '3.3' }, rule), position, legacy);
  assert.equal(unknown.previousValue, null); assert.equal(unknown.fired, true);
  assert.equal(unknown.lastTriggeredAt, legacy.lastTriggeredAt); assert.equal(unknown.sequence, legacy.sequence);
});
test('visible rule status never describes a completed once rule as monitoring', () => {
  const state = evaluate(rule, '3.1', 0).state;
  assert.equal(ruleStatus(rule, state).kind, 'completed');
  assert.equal(ruleStatus({ ...rule, enabled: false }, state).kind, 'completed');
  assert.equal(ruleStatus({ ...rule, mode: 'cross' }, state).kind, 'monitoring');
  assert.equal(ruleStatus({ ...rule, enabled: false }).kind, 'paused');
  assert.equal(ruleStatus({ mode: 'cross', enabled: false }, state).kind, 'paused');
  assert.equal(ruleStatus(rule).kind, 'waiting');
  assert.equal(ruleStatus(rule, state).monitoring, false);
});

test('a saved quote leaves enabled alerts waiting even after a prior observation', () => {
  const state = evaluate(rule, '3.1', 0).state;
  const recurring = { ...rule, mode: 'cross' as const };
  assert.equal(ruleStatus(recurring, state, undefined, 'stale').label, '等待新行情');
  assert.equal(ruleStatus(recurring, state, undefined, null).kind, 'waiting');
  assert.equal(ruleStatus(recurring, state, undefined, 'fresh').kind, 'monitoring');
  assert.equal(ruleStatus(rule, state, undefined, 'stale').kind, 'completed');
  assert.equal(ruleStatus({ ...recurring, enabled: false }, state, undefined, 'stale').kind, 'paused');
  assert.equal(ruleStatus(recurring, state, {used:1,limit:1,exhausted:true,timezone:'Asia/Shanghai'}, 'stale').kind, 'limited');
});

test('watch cards distinguish monitored, waiting and paused rules without burying completed rules', () => {
  const crossed = evaluate(rule, '3.1', 0).state;
  const recurring = {...rule, id:'recurring', mode:'cross' as const};
  const paused = {...recurring, id:'paused', enabled:false};
  const states = new Map([[rule.id,crossed],[recurring.id,{...crossed,id:recurring.id}]]);
  assert.deepEqual(cardRuleStatus([rule,recurring,paused],states,undefined,'fresh'),{
    kind:'monitoring',label:'1 条监控中',description:'1 条监控中，1 条已暂停，1 条已触发',scheduled:false,
  });
  assert.equal(cardRuleStatus([rule,recurring,paused],states,undefined,'stale')?.kind,'waiting');
  assert.equal(cardRuleStatus([rule,recurring,paused],states,{exhausted:true,limit:1,used:1,timezone:'Asia/Shanghai'},'fresh')?.kind,'limited');
  assert.equal(cardRuleStatus([paused],states,undefined,'fresh')?.kind,'paused');
  assert.equal(cardRuleStatus([rule],states,undefined,'fresh')?.kind,'completed');
  assert.equal(cardRuleStatus([],states,undefined,'fresh'),null);
  assert.equal(cardRuleStatus([recurring],states,undefined,'fresh',{status:'quote_error',error:'down'})?.kind,'waiting');
  assert.equal(ruleStatus(recurring,crossed,undefined,'fresh',{status:'older_quote'}).label,'等待有效行情');
  assert.equal(ruleStatus(recurring,crossed,undefined,'fresh',{status:'history_error',error:'down'}).kind,'monitoring');
  assert.equal(ruleStatus({...recurring,metric:'rsi'},crossed,undefined,'fresh',{status:'history_error',error:'down'}).label,'等待日线更新');
  const technical = {...recurring,id:'rsi',metric:'rsi' as const};
  assert.deepEqual(cardRuleStatus([recurring,technical],states,undefined,'fresh',{status:'history_error',error:'down'}),{
    kind:'waiting',label:'1 监控 · 1 等待',description:'1 条等待日线更新，1 条监控中',scheduled:false,
  });
  assert.deepEqual(cardRuleStatus([recurring],states,undefined,'stale',{quotePause:'开盘前'}),{
    kind:'waiting',label:'1 条等待开盘',description:'1 条等待开盘',scheduled:true,
  });
  assert.equal(cardRuleStatus([recurring],states,undefined,'stale',{quotePause:'开盘前',status:'quote_error'})?.scheduled,false);
});

test('watch cards prefer the nearest unreached monitored price boundary and preserve truthful unavailable states', () => {
  const base = {...rule,mode:'cross' as const,initialTrigger:false};
  const up:Rule = {...base,id:'up',operator:'above',threshold:'110'};
  const down:Rule = {...base,id:'down',operator:'below',threshold:'97'};
  const already:Rule = {...base,id:'already',operator:'above',threshold:'99'};
  const paused:Rule = {...up,id:'paused',threshold:'100.01',enabled:false};
  const completed:Rule = {...up,id:'completed',mode:'once',threshold:'100.01'};
  const technical:Rule = {...up,id:'rsi',metric:'rsi',threshold:'100.01'};
  const states = new Map([up,down,already,paused,completed,technical].map(candidate=>[
    candidate.id,{...evaluate(up,'100',0).state,id:candidate.id,fired:candidate===completed},
  ]));
  const iso = new Date(start).toISOString();
  const quote:Quote = {instrumentId:instrument.id,price:'100',currency:instrument.currency,asOf:iso,receivedAt:iso,source:'fixture',quality:'fresh'};
  const rules = [already,up,down,paused,completed,technical];
  assert.deepEqual(nearestMonitoredPriceTarget(rules,states,quote),{rule:down,matched:false,distance:'3.00%'});
  assert.deepEqual(nearestMonitoredPriceTarget([up,down],states,{...quote,price:'109'}),{rule:up,matched:false,distance:'0.92%'});
  assert.deepEqual(nearestMonitoredPriceTarget([down],states,{...quote,price:'97'}),{rule:down,matched:true,distance:'0.00%'});
  const close = {...up,threshold:'100.000000001'};
  assert.deepEqual(nearestMonitoredPriceTarget([close],states,quote),{rule:close,matched:false,distance:'<0.01%'});
  assert.equal(nearestMonitoredPriceTarget([paused,completed,technical],states,quote),null);
  for (const quality of ['stale','demo'] as const) assert.equal(nearestMonitoredPriceTarget(rules,states,{...quote,quality}),null);
  assert.equal(nearestMonitoredPriceTarget(rules,states,null),null);
  assert.equal(nearestMonitoredPriceTarget(rules,states,{...quote,price:'0'}),null);
  assert.equal(nearestMonitoredPriceTarget(rules,new Map(),quote),null);
  for (const market of [{quotePause:'午间休市'},{status:'quote_error'},{status:'older_quote'},{status:'no_trade'},{monitoringUnverified:true}]) {
    assert.equal(nearestMonitoredPriceTarget(rules,states,quote,undefined,market),null);
  }
  assert.equal(nearestMonitoredPriceTarget(rules,states,quote,{exhausted:true,used:1,limit:1,timezone:'Asia/Shanghai'}),null);
  assert.equal(nearestMonitoredPriceTarget(rules,states,quote,undefined,{status:'history_error'})?.rule.id,down.id);
});

test('API persists rule lifecycle, protects re-arm versions and never reuses an already consumed quote', async () => {
  const store = new Store(), token = 'isolated-rule-lifecycle-test-token'; let clock = start;
  store.put('instruments', instrument); store.put('positions', position);
  const services = createApplication({ store, token, now: () => new Date(clock), fetchImpl: (async () => { throw new Error('No upstream in lifecycle tests'); }) as typeof fetch });
  const server = services.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(origin + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as any };
  }
  function observe(price: string, minute: number) {
    clock = start + minute * 60000;
    store.put('quotes', { id: instrument.id, instrumentId: instrument.id, price, currency: instrument.currency, asOf: new Date(clock).toISOString(), receivedAt: new Date(clock).toISOString(), quality: 'fresh', source: 'isolated fixture' });
    return services.engine.evaluateAll();
  }
  try {
    let current = (await request('/rules', 'POST', rule)).body as Rule;
    assert.equal((await request(`/rules/${current.id}/rearm`, 'POST', { version: current.version })).status, 409);
    assert.equal(observe('3.1', 0), 1);
    const original = store.get<RuleState>('ruleStates', current.id)!;
    // Simulate a database from the previous release before the first metadata edit.
    const { observationKey, conditionKey, ...legacy } = original; store.put('ruleStates', legacy);
    current = (await request(`/rules/${current.id}`, 'PATCH', { version: current.version, name: '只改名称', enabled: false })).body;
    assert.equal(store.get<RuleState>('ruleStates', current.id)!.previousValue, original.previousValue);
    const editedPosition = await request(`/positions/${position.id}`, 'PATCH', { version: 1, thesis: '仅修改理由' }); assert.equal(editedPosition.status, 200);
    current = (await request(`/rules/${current.id}`, 'PATCH', { version: current.version, enabled: true, threshold: '3.3' })).body;
    assert.equal(observe('3.5', 61), 0); assert.equal(observe('3.1', 62), 0);
    const dashboard = (await request('/dashboard')).body;
    assert.equal(dashboard.ruleStates.find((state: RuleState) => state.id === current.id).fired, true);
    assert.equal(store.list('events').length, 1); assert.equal(store.list('deliveries').length, 0);

    const savedPut = store.put.bind(store);
    store.put = function(collection, item) { if (collection === 'ruleStates') throw new Error('re-arm persistence failure'); return savedPut(collection, item); };
    assert.equal((await request(`/rules/${current.id}/rearm`, 'POST', { version: current.version })).status, 500);
    store.put = savedPut;
    assert.equal(store.get<Rule>('rules', current.id)!.version, current.version);
    assert.equal(store.get<RuleState>('ruleStates', current.id)!.fired, true);

    const attempts = await Promise.all([request(`/rules/${current.id}/rearm`, 'POST', { version: current.version }), request(`/rules/${current.id}/rearm`, 'POST', { version: current.version })]);
    assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
    const rearmed = attempts.find(result => result.status === 200)!.body;
    assert.equal(rearmed.state.fired, false); assert.equal(rearmed.rule.enabled, true);
    assert.equal(rearmed.state.sequence, 1); assert.equal(services.engine.evaluateAll(), 0, 'same quote must not trigger after re-arm');
    assert.equal(observe('3.1', 63), 1, 'explicit re-arm may trigger on next valid quote when initialTrigger is selected');
    assert.equal(services.engine.evaluateAll(), 0);
    assert.equal(store.list('events').length, 2); assert.equal(new Set(store.list<{ id: string }>('events').map(event => event.id)).size, 2);
    const denied = await fetch(`${origin}/rules/${current.id}/rearm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(denied.status, 401); await denied.body?.cancel();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});
