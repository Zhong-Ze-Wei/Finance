import test from 'node:test';
import assert from 'node:assert/strict';
import {liveVegasDeviation} from './technical-factors.ts';
import {createPosition,positionView,validateRule,evaluateRule} from './domain.ts';
import {CATALOGUE} from './market.ts';
import {Store} from './store.ts';
import {createEngine} from './engine.ts';
import {comparisonSymbol,automaticRuleName} from '../shared/rule-presentation.ts';
import type {Bar,Quote} from '../shared/contracts.ts';
const history:Bar[]=Array.from({length:169},(_,i)=>({time:new Date(Date.UTC(2026,0,1+i,7)).toISOString(),open:'100',high:'101',low:'99',close:'100'}));
const instrument=CATALOGUE[0],position=createPosition({holdingEnabled:false},instrument.id);
const at=new Date(Date.parse(history.at(-1)!.time)+3600000);
const quote=(price:string):Quote=>({instrumentId:instrument.id,price,currency:instrument.currency,asOf:at.toISOString(),receivedAt:at.toISOString(),quality:'fresh',source:'fixture'});

test('live Vegas uses the nearest outer edge and refuses invalid boundaries',()=>{
 const channel={lower:'90',upper:'100'};
 assert.equal(liveVegasDeviation('95',channel),'0');assert.equal(liveVegasDeviation('100',channel),'0');
 assert.equal(liveVegasDeviation('102',channel),'2');assert.equal(liveVegasDeviation('89.1',channel),'-1');
 assert.equal(liveVegasDeviation('NaN',channel),null);assert.equal(liveVegasDeviation('100',null),null);assert.equal(liveVegasDeviation('100',{lower:'100',upper:'90'}),null);
});

test('strict Vegas boundaries, warmup and future exclusion agree with labels and event evidence',()=>{
 assert.throws(()=>validateRule({positionId:position.id,metric:'vegasDeviation',operator:'above',threshold:'-1'}));
 assert.throws(()=>validateRule({positionId:position.id,metric:'vegasDeviation',operator:'below',threshold:'1'}));
 for(const [operator,threshold,boundary,outside] of [['above','2','102','102.01'],['below','-2','98','97.99']] as const){
  const rule=validateRule({positionId:position.id,metric:'vegasDeviation',operator,threshold,initialTrigger:true});
  const run=(price:string,bars=history)=>{const q=quote(price);return evaluateRule(rule,positionView(position,instrument,q),q,undefined,at,bars);};
  assert.equal(run(boundary).event,null);assert.equal(run(outside,history.slice(1)).reason,'insufficient_data');
  const future={...history[0],time:new Date(at.getTime()+86400000).toISOString(),open:'1000',close:'1000',high:'1001',low:'999'};
  const result=run(outside,[...history,future]);assert.ok(result.event);
  const evidence=result.event.evidence.factor as Record<string,unknown>;
  assert.equal(evidence.version,'live-vegas-v1');assert.equal(evidence.lower,'100');assert.equal(evidence.upper,'100');assert.equal(evidence.quotePrice,outside);assert.equal(evidence.sessions,169);
  assert.equal(comparisonSymbol(rule),operator==='above'?'>':'<');assert.ok(automaticRuleName(rule,'ETF','CNY').includes(comparisonSymbol(rule)));
 }
 const zero=validateRule({positionId:position.id,metric:'vegasDeviation',operator:'above',threshold:'0',initialTrigger:true});const q=quote('100');
 assert.equal(evaluateRule(zero,positionView(position,instrument,q),q,undefined,at,history).event,null);
});

test('stale Vegas history suspends observations; fresh history recovers and replay is explicitly close-sampled',()=>{
 const store=new Store();try{
  const rule=validateRule({positionId:position.id,metric:'vegasDeviation',operator:'above',threshold:'0',initialTrigger:true});
  store.put('instruments',instrument);store.put('positions',position);store.put('rules',rule);store.put('quotes',{id:instrument.id,...quote('103')});
  store.put('bars',{id:instrument.id,bars:history,fetchedAt:new Date(at.getTime()-7200000).toISOString()});
  const engine=createEngine(store,{now:()=>at});assert.equal(engine.evaluateAll(),0);assert.equal(store.get('ruleStates',rule.id),undefined);
  store.put('bars',{id:instrument.id,bars:history,fetchedAt:at.toISOString()});assert.equal(engine.evaluateAll(),1);assert.equal(engine.evaluateAll(),0);
  const before=store.list('events').length;
  const result=engine.replay(rule.id,[...history,{time:new Date(at.getTime()+86400000).toISOString(),open:'103',high:'104',low:'102',close:'103'}]);
  assert.equal(result.summary.sampling,'daily_close');assert.match(result.summary.limitation!,/盘中/);assert.equal(result.events.length,1);
  assert.equal(store.list('events').length,before);assert.equal(store.list('deliveries').length,0);
 }finally{store.close();}
});
