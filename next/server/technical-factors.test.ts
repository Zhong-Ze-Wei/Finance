import test from 'node:test';
import assert from 'node:assert/strict';
import {technicalFactors} from './technical-factors.ts';
import type {Bar} from '../shared/contracts.ts';
const series=(n:number):Bar[]=>Array.from({length:n},(_,i)=>({time:new Date(Date.UTC(2025,0,i+1)).toISOString(),open:String(i+2),close:String(i+2),high:String(i+3),low:String(i+1)}));
test('EMA SMA seeds preserve analytic linear-series values, Vegas bounds are numerically ordered',()=>{
 const result=technicalFactors(series(200));
 assert.ok(Math.abs(Number(result.ema12)-195.5)<1e-10);
 assert.ok(Math.abs(Number(result.ema144)-129.5)<1e-10);
 assert.ok(Math.abs(Number(result.ema169)-117)<1e-10);
 assert.equal(result.vegas?.upper,result.ema144);assert.equal(result.vegas?.lower,result.ema169);
 assert.equal(technicalFactors(series(168)).vegas,null);assert.equal(technicalFactors(series(11)).ema12,null);
});
test('ATR includes previous-close gaps, warms up with fourteen true ranges, then Wilder smooths',()=>{
 const bars=series(15).map(b=>({...b,open:'10',close:'10',high:'11',low:'9'}));
 assert.equal(technicalFactors(bars.slice(0,14)).atr14,null);
 assert.equal(Number(technicalFactors(bars).atr14),2);
 const next={time:'2025-01-16T00:00:00Z',open:'20',close:'20',high:'21',low:'19'};
 const actual=technicalFactors([...bars,next]);assert.ok(Math.abs(Number(actual.atr14)-37/14)<1e-12);assert.ok(Math.abs(Number(actual.atrPercent)-(37/14)/20*100)<1e-12);
});
test('invalid or reversed history produces unavailable factors, never invented warmup values',()=>{
 for(const bars of [series(200).reverse(),series(200).map((b,i)=>i===5?{...b,close:'NaN'}:b)]){
 const result=technicalFactors(bars);assert.equal(result.ema12,null);assert.equal(result.atr14,null);assert.equal(result.asOf,null);
 }
});

import {createPosition,positionView,validateRule,evaluateRule} from './domain.ts';
import {CATALOGUE} from './market.ts';
import type {Quote} from '../shared/contracts.ts';
test('new indicator rules use closed history, refuse warmup, and ignore future bars/live price changes',()=>{
 const history=series(200),instrument=CATALOGUE[3],at=history.at(-1)!.time;
 const position=createPosition({holdingEnabled:false},instrument.id);
 const quote:Quote={instrumentId:instrument.id,price:'1',currency:instrument.currency,asOf:at,receivedAt:at,source:'test',quality:'fresh'};
 for(const metric of ['ema144Deviation','atrPercent'] as const){
  const rule=validateRule({positionId:position.id,metric,threshold:'0',operator:'above',initialTrigger:true});
  const evaluate=(input:Bar[])=>evaluateRule(rule,positionView(position,instrument,quote),quote,undefined,new Date(at),input);
  assert.equal(evaluate(history.slice(0,10)).reason,'insufficient_data');
  const result=evaluate(history);assert.ok(result.event);
  const future={...history.at(-1)!,time:'2026-01-01T00:00:00Z',open:'1000',close:'1000',high:'1001',low:'999'};
  assert.equal(evaluate([...history,future]).state.previousValue,result.state.previousValue);
  assert.ok(Number(result.state.previousValue)>0);
 }
 assert.throws(()=>validateRule({positionId:position.id,metric:'atrPercent',threshold:'-1'}));
 assert.doesNotThrow(()=>validateRule({positionId:position.id,metric:'ema144Deviation',threshold:'-2'}));
});

import {Store} from './store.ts';
import {createEngine} from './engine.ts';
test('EMA replay warms up, emits the known jump only once, preserves factor evidence and never enqueues delivery',()=>{
 const store=new Store();try{
 const instrument=CATALOGUE[3],position=createPosition({holdingEnabled:false},instrument.id);
 const rule=validateRule({positionId:position.id,metric:'ema144Deviation',threshold:'1',operator:'above',mode:'once',channelIds:['do-not-send']});
 store.put('instruments',instrument);store.put('positions',position);store.put('rules',rule);
 const bars=series(150).map((b,i)=>({...b,open:i===144?'200':'100',close:i===144?'200':'100',high:i===144?'201':'101',low:i===144?'199':'99'}));
 const result=createEngine(store).replay(rule.id,bars);
 assert.equal(result.events.length,1);assert.equal(result.events[0].occurredAt,bars[144].time);
 assert.equal(result.points[142].reason,'insufficient_data');assert.equal(result.points[143].value,'0');
 assert.ok(Math.abs(Number(result.points[144].value)-(200/(100+200/145)-1)*100)<1e-10);
 const evidence=result.events[0].evidence.factor as Record<string,unknown>;
 assert.equal(evidence.version,'closed-technical-v1');assert.equal(evidence.asOf,bars[144].time);assert.equal(evidence.sessions,145);assert.match(String(evidence.inputHash),/^[a-f0-9]{64}$/);
 assert.deepEqual(result.events[0].channelIds,[]);assert.equal(store.list('events').length,0);assert.equal(store.list('deliveries').length,0);assert.equal(store.list('ruleStates').length,0);
 }finally{store.close();}
});
