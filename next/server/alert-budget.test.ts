import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { dailyRuleEvents } from './alert-budget.ts';
import { createEngine, DEMO_ETF } from './engine.ts';
import { createPosition, validateRule } from './domain.ts';
import type { RuleState } from '../shared/contracts.ts';

test('daily budget shares all asset rules, survives engine recreation and resumes after local midnight',()=>{
 const store=new Store();let now=new Date('2026-11-16T15:59:00Z');
 try{
 const p={...createPosition({holdingEnabled:false,dailyAlertLimit:1},DEMO_ETF.id),id:'p'};
 store.put('instruments',DEMO_ETF);store.put('positions',p);
 const quote=()=>store.put('quotes',{id:DEMO_ETF.id,instrumentId:DEMO_ETF.id,price:'3',currency:'CNY',quality:'demo',asOf:now.toISOString(),receivedAt:now.toISOString(),source:'test'});
 for(const id of ['a','b'])store.put('rules',{...validateRule({positionId:p.id,threshold:'4',initialTrigger:true,mode:'once',cooldownMinutes:0}),id});
 quote();assert.equal(createEngine(store,{now:()=>now}).evaluateAll(),1);
 assert.equal(store.list('events').length,1);assert.equal(store.get<RuleState>('ruleStates','b'),undefined);
 assert.equal(createEngine(store,{now:()=>now}).evaluateAll(),0);
 now=new Date('2026-11-16T16:01:00Z');quote();assert.equal(createEngine(store,{now:()=>now}).evaluateAll(),1);
 assert.equal(store.list('events').length,2);
 assert.equal(dailyRuleEvents(store,'p',now,'Asia/Shanghai'),1);
 assert.equal(dailyRuleEvents(store,'p',now,'UTC'),2);
 }finally{store.close();}
});
test('daily count includes all rule outcomes once, ignores external events and handles 25-hour DST day',()=>{
 const store=new Store();try{
 for(const [id,at,kind,positionId] of [['a','2026-11-01T04:30:00Z','rule','p'],['b','2026-11-02T04:30:00Z','rule','p'],['c','2026-11-01T03:59:00Z','rule','p'],['d','2026-11-02T04:30:00Z','external','p'],['e','2026-11-02T04:30:00Z','rule','other']])store.put('events',{id,occurredAt:new Date(at).toISOString(),kind,positionId});
 assert.equal(dailyRuleEvents(store,'p',new Date('2026-11-02T04:45:00Z'),'America/New_York'),2);
 assert.equal(dailyRuleEvents(store,'p',new Date('2026-11-02T05:01:00Z'),'America/New_York'),0);
 assert.throws(()=>createPosition({holdingEnabled:false,dailyAlertLimit:-1},'i'));
 assert.throws(()=>createPosition({holdingEnabled:false,dailyAlertLimit:1.5},'i'));
 }finally{store.close();}
});
test('event insertion failure rolls back rule state and budget consumption together',()=>{
 const store=new Store();try{
 const now=new Date('2026-11-16T07:00:00Z');const p={...createPosition({holdingEnabled:false,dailyAlertLimit:1},DEMO_ETF.id),id:'p'};
 store.put('positions',p);store.put('instruments',DEMO_ETF);
 store.put('quotes',{id:DEMO_ETF.id,instrumentId:DEMO_ETF.id,price:'3',currency:'CNY',quality:'demo',asOf:now.toISOString(),receivedAt:now.toISOString(),source:'test'});
 store.put('rules',validateRule({positionId:'p',threshold:'4',initialTrigger:true}));
 store.db.exec("CREATE TRIGGER reject_event BEFORE INSERT ON records WHEN NEW.collection='events' BEGIN SELECT RAISE(ABORT,'test failure'); END");
 assert.throws(()=>createEngine(store,{now:()=>now}).evaluateAll());
 assert.equal(store.list('ruleStates').length,0);assert.equal(dailyRuleEvents(store,'p',now,'Asia/Shanghai'),0);
 store.db.exec('DROP TRIGGER reject_event');assert.equal(createEngine(store,{now:()=>now}).evaluateAll(),1);
 }finally{store.close();}
});

test('dashboard quota agrees with engine and UI without masking paused or completed rules',async()=>{
 const {createApplication}=await import('./app.ts');const {ruleStatus}=await import('../web/rule-status.ts');
 const store=new Store();let now=new Date('2026-11-16T15:59:00Z');
 const p={...createPosition({holdingEnabled:false,dailyAlertLimit:1},DEMO_ETF.id),id:'p'};
 store.put('instruments',DEMO_ETF);store.put('positions',p);
 store.put('events',{id:'one',kind:'rule',positionId:'p',occurredAt:now.toISOString()});
 const {app}=createApplication({store,now:()=>now});const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.on('listening',resolve));
 try{
 const address=server.address() as import('node:net').AddressInfo;
 const get=async()=>{const response=await fetch(`http://127.0.0.1:${address.port}/api/v1/dashboard`);assert.equal(response.status,200);return response.json();};
 const data=await get();const budget=data.alertBudgets.p;
 assert.deepEqual(budget,{used:1,limit:1,exhausted:true,timezone:'Asia/Shanghai'});
 const rule=validateRule({positionId:'p',threshold:'4'});
 assert.equal(ruleStatus(rule,undefined,budget).kind,'limited');
 assert.equal(ruleStatus({...rule,enabled:false},undefined,budget).kind,'paused');
 const {newRuleState}=await import('./domain.ts');const state={...newRuleState(rule,p),fired:true};
 assert.equal(ruleStatus({...rule,mode:'once'},state,budget).kind,'completed');
 now=new Date('2026-11-16T16:01:00Z');const next=await get();assert.equal(next.alertBudgets.p.exhausted,false);assert.equal(ruleStatus(rule,undefined,next.alertBudgets.p).kind,'waiting');
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});
