import test from 'node:test';
import assert from 'node:assert/strict';
import {createPosition,validateRule,evaluateRule,positionView} from './domain.ts';
import {Store} from './store.ts';
import {createEngine,DEMO_ETF} from './engine.ts';
import type {Quote,RuleState} from '../shared/contracts.ts';

test('signed quote change crosses negative boundary; missing/malformed data does not consume the baseline',()=>{
 const position=createPosition({holdingEnabled:false},DEMO_ETF.id);
 const rule=validateRule({positionId:position.id,metric:'changePercent',operator:'below',threshold:'-5',cooldownMinutes:0});
 let state:RuleState|undefined;
 const run=(changePercent:string|undefined,minute:number,quality:Quote['quality']='fresh')=>{
  const time=new Date(Date.UTC(2026,10,17,0,minute));
  const quote:Quote={instrumentId:DEMO_ETF.id,price:'3',currency:'CNY',source:'fixture',asOf:time.toISOString(),receivedAt:time.toISOString(),quality,changePercent};
  const result=evaluateRule(rule,positionView(position,DEMO_ETF,quote),quote,state,time);state=result.state;return result;
 };
 assert.equal(run('-4.99',0).event,null);
 for(const [i,value] of [undefined,'','NaN','Infinity','invalid'].entries()){
  assert.equal(run(value,i+1).reason,'insufficient_data');assert.equal(state?.previousValue,'-4.99');
 }
 assert.equal(run('-6',6,'stale').event,null);
 const crossed=run('-5',7);assert.equal(crossed.event?.evidence.value,'-5');assert.equal(crossed.event?.evidence.changeBasis,'previous_session_close');
 assert.equal(run('-5',7).reason,'duplicate_or_out_of_order');assert.equal(run('-6',8).event,null);
 run('-1',9);assert.ok(run('-5.01',10).event);
});

test('absolute change covers either direction and records rolling24h basis without requiring holdings',()=>{
 const instrument={...DEMO_ETF,market:'crypto' as const,currency:'USDT'};
 const position=createPosition({holdingEnabled:false},instrument.id);
 const rule=validateRule({positionId:position.id,metric:'absoluteChangePercent',operator:'above',threshold:'5',initialTrigger:true,cooldownMinutes:0});
 for(const changePercent of ['-5','5']){
  const time=new Date('2026-11-17T00:00:00Z');const quote:Quote={instrumentId:instrument.id,price:'3',currency:'USDT',source:'okx',asOf:time.toISOString(),receivedAt:time.toISOString(),quality:'fresh',changePercent};
  const event=evaluateRule(rule,positionView(position,instrument,quote),quote,undefined,time).event;
  assert.equal(event?.evidence.value,'5');assert.equal(event?.evidence.changeBasis,'rolling_24h');
 }
 assert.throws(()=>validateRule({...rule,threshold:'-1'}));
 assert.throws(()=>validateRule({...rule,mode:'step',stepSize:'1'}));
});

test('quote-change replay rejects unsupported historical basis without creating events or deliveries',()=>{
 const store=new Store();try{
  const position=createPosition({holdingEnabled:false},DEMO_ETF.id);
  const rule=validateRule({positionId:position.id,metric:'changePercent',operator:'above',threshold:'5'});
  store.put('instruments',DEMO_ETF);store.put('positions',position);store.put('rules',rule);
  assert.throws(()=>createEngine(store).replay(rule.id,[]),{code:'REPLAY_BASIS_UNAVAILABLE'});
  assert.equal(store.list('events').length,0);assert.equal(store.list('deliveries').length,0);
 }finally{store.close();}
});

test('HTTP saved change rule reaches engine and replay rejects before fetching unrelated history',async()=>{
 const {createApplication}=await import('./app.ts');
 const store=new Store();let clock=new Date('2026-11-17T00:00:00Z'),historyCalls=0;
 const instrument={...DEMO_ETF,priceSource:'sina' as const};
 const position=createPosition({holdingEnabled:false},instrument.id);
 store.put('instruments',instrument);store.put('positions',position);
 const service=createApplication({store,now:()=>clock,engineOptions:{barFetcher:async()=>{historyCalls++;throw Error('Unexpected history request');}}});
 const server=service.app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/api/v1`;
 const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  const created=await post('/rules',{positionId:position.id,metric:'changePercent',operator:'below',threshold:'-5',channelIds:[],initialTrigger:false,cooldownMinutes:0});
  assert.equal(created.status,201);const rule=await created.json();
  const observe=(changePercent:string)=>{store.put('quotes',{id:instrument.id,instrumentId:instrument.id,price:'3',currency:instrument.currency,asOf:clock.toISOString(),receivedAt:clock.toISOString(),quality:'fresh',source:'fixture',changePercent});return service.engine.evaluateAll();};
  assert.equal(observe('-4'),0);clock=new Date(clock.getTime()+60000);assert.equal(observe('-5'),1);assert.equal(observe('-5'),0);
  const events=store.list<{evidence:{value:string}}>('events');assert.equal(events.length,1);assert.equal(events[0].evidence.value,'-5');assert.equal(store.list('deliveries').length,0);
  const replay=await post('/replays',{ruleId:rule.id});assert.equal(replay.status,422);assert.equal((await replay.json()).code,'REPLAY_BASIS_UNAVAILABLE');assert.equal(historyCalls,0);
 }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();}
});
