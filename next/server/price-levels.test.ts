import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { dayMs } from '../shared/mainland-session.ts';
import type { PriceLevelResult } from '../shared/price-levels.ts';
import type { Bar, EventRecord, Quote, Rule, RuleState } from '../shared/contracts.ts';
import { createApplication } from './app.ts';
import { CATALOGUE } from './market.ts';
import { createPriceLevelTokens, historicalPriceLevels, priceLevelWindow } from './price-levels.ts';
import { Store } from './store.ts';
import { matchesReferencePrice } from '../web/price-target.ts';

const btc = CATALOGUE[3];
const observed = new Date('2026-11-18T12:00:00Z');
const start = Date.UTC(2025,10,16);
const days = Array.from({length:368}, (_,i)=>{
  const sessionDate=new Date(start+i*dayMs).toISOString().slice(0,10);
  const time=new Date(start+(i+1)*dayMs).toISOString();
  return {sessionDate,time,open:'100',close:'100',high:String(200+i),low:String(20+i/10)} satisfies Bar;
});

test('reference prices use fully closed weeks, deduplicate extremes, and reject gaps in each affected window', () => {
  assert.deepEqual(priceLevelWindow(btc,observed),{today:'2026-11-18',from:'2025-11-17',to:'2026-11-15'});
  const {levels,windows}=historicalPriceLevels(btc,[...days].reverse(),observed);
  assert.equal(levels.length,3);
  assert.ok(levels.every(level=>level.observedDay<=level.to));
  assert.equal(levels.find(level=>level.kind==='high')?.observedDay,'2026-11-15');
  assert.equal(levels.find(level=>level.kind==='high')?.weeks,52);
  assert.equal(new Set(levels.map(level=>level.price)).size,3);
  assert.deepEqual(windows.map(window=>window.weeks),[52,26,13]);
  for (const window of windows) {
    assert.deepEqual(window.levels.map(level=>level.kind),['high','low']);
    assert.ok(window.levels.every(level=>level.weeks===window.weeks));
    assert.equal(window.levels[0].price,levels.find(level=>level.kind==='high')?.price);
  }
  const missingYear=days.filter(bar=>bar.sessionDate!=='2025-12-01');
  const {levels:shorter,windows:shorterWindows}=historicalPriceLevels(btc,missingYear,observed);
  assert.ok(shorter.length>0 && shorter.every(level=>level.weeks<52));
  assert.deepEqual(shorterWindows.map(window=>window.weeks),[26,13]);
  const missingLast=days.filter(bar=>bar.sessionDate!=='2026-11-15');
  assert.deepEqual(historicalPriceLevels(btc,missingLast,observed).levels,[]);
});

test('a stale quote cannot determine either the direction or the displayed baseline', () => {
  const quote:Quote={instrumentId:btc.id,price:'900',currency:'USDT',quality:'stale',source:'fixture',asOf:observed.toISOString(),receivedAt:observed.toISOString()};
  const {levels,comparison}=historicalPriceLevels(btc,days,observed,quote);
  assert.equal(comparison?.kind,'close');
  assert.equal(comparison?.price,'100');
  assert.ok(levels.some(level=>level.operator==='above'));
  const fresh=historicalPriceLevels(btc,days,observed,{...quote,quality:'fresh'});
  assert.equal(fresh.comparison?.price,'900');
  assert.ok(fresh.levels.every(level=>level.operator==='below'));
  for (const invalid of [{currency:'CNY'},{asOf:new Date(observed.getTime()+1000).toISOString()},{instrumentId:'unknown'}]) {
    assert.equal(historicalPriceLevels(btc,days,observed,{...quote,quality:'fresh',...invalid}).comparison?.kind,'close');
  }
});

test('verified ETF splits put historical extremes in latest units and exclude future split notices', () => {
  const etf=CATALOGUE[0], now=new Date('2026-11-17T13:00:00Z');
  const period=Date.UTC(2026,7,10);
  const closed=days.slice(0,98).flatMap((_,index)=>{
    const date=new Date(period+index*dayMs), week=date.getUTCDay();
    const sessionDate=date.toISOString().slice(0,10);
    const holiday=['2026-09-25','2026-10-01','2026-10-02','2026-10-05','2026-10-06','2026-10-07'].includes(sessionDate);
    if (week===0||week===6||holiday) return [];
    const split=sessionDate>='2026-09-14';
    return [{sessionDate,time:sessionDate+'T07:00:00.000Z',open:split?'5':'10',close:split?'5':'10',high:split?'6':'13',low:split?'4':'7'}];
  });
  const {levels}=historicalPriceLevels(etf,closed,now,undefined,[
    {kind:'split',day:'2026-09-14',ratio:'2',source:'issuer'},
    {kind:'split',day:'2026-12-01',ratio:'2',source:'issuer'},
  ]);
  assert.equal(levels.find(level=>level.kind==='high')?.price,'6.5');
  assert.equal(levels.find(level=>level.kind==='low')?.price,'3.5');
});

test('candidate provenance expires and is bound to the selected position, asset and exact threshold', () => {
  let time=observed;
  const tokens=createPriceLevelTokens(()=>time);
  const {operator:_,...origin}=historicalPriceLevels(btc,days,observed).levels[0];
  const rule={positionId:'position',metric:'price',threshold:origin.price} as const;
  const token=tokens.issue(rule.positionId,btc.id,origin);
  assert.deepEqual(tokens.verify(token,rule,btc.id),origin);
  assert.throws(()=>tokens.verify(token,{...rule,threshold:'999'},btc.id),/不匹配/);
  assert.throws(()=>tokens.verify(token,rule,'other'),/不匹配/);
  assert.throws(()=>tokens.verify('A'+token.slice(1),rule,btc.id),/失效/);
  time=new Date(observed.getTime()+3600_000);
  assert.throws(()=>tokens.verify(token,rule,btc.id),/失效/);
});

test('a numerically equivalent threshold keeps reference evidence without rounding crypto precision', () => {
  assert.equal(matchesReferencePrice('0.670','0.67'),true);
  assert.equal(matchesReferencePrice('0.123456789012345679','0.123456789012345678'),false);
  assert.equal(matchesReferencePrice('','0.67'),false);
  assert.equal(matchesReferencePrice('invalid','0.67'),false);
});

test('HTTP persists draft provenance through polling, one-shot triggering and the email receipt', async ()=>{
  const store=new Store();
  const token='price-level-api-fixture-123456789';
  let now=observed, price='100', quoteAt=observed;
  const delivered:string[]=[];
  store.put('instruments',btc);
  store.put('positions',{id:'test-pos',instrumentId:btc.id,holdingEnabled:false,quantity:'0',averageCost:'0',direction:'long',thesis:'',account:'test',version:1});
  const {app}=createApplication({store,token,now:()=>now,engineOptions:{barFetcher:async()=>days,
    quoteFetcher:async()=>({instrumentId:btc.id,price,currency:'USDT',quality:'fresh',source:'okx-fixture',asOf:quoteAt.toISOString(),receivedAt:now.toISOString()}),
  },fetchImpl:async (target,init)=>{
    assert.equal(target,'https://api.emailjs.com/api/v1.0/email/send');
    delivered.push(JSON.parse(String(init?.body)).template_params.message);
    return new Response('OK');
  }});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const root=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function request(path:string, method='GET', body?:unknown) {
    return fetch(root+path,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  }
  try {
    const response=await request('/positions/test-pos/price-levels');
    assert.equal(response.status,200);
    const {windows,comparison}=await response.json() as PriceLevelResult;
    assert.equal(store.list('rules').length,0);
    const candidate=windows?.find(window=>window.weeks===13)?.candidates.find(level=>level.operator==='below')!;
    assert.ok(candidate);
    assert.equal(comparison?.kind,'close');
    const created=await request('/channels','POST',{name:'Fixture Email',kind:'email',config:{transport:'emailjs',preview:false,to:'fixture@example.com',serviceId:'fixture',templateId:'fixture',publicKey:'fixture'}});
    assert.equal(created.status,201);
    const channel=await created.json();
    const draft={positionId:'test-pos',metric:'price',operator:'below',threshold:candidate.price,mode:'once',levelToken:candidate.token,channelIds:[]};
    assert.equal((await request('/rules','POST',{...draft,threshold:'1'})).status,400);
    const saved=await request('/rules','POST',draft);
    assert.equal(saved.status,201);
    const recording=await saved.json() as Rule;
    assert.equal(recording.priceLevel?.observedDay,candidate.observedDay);
    assert.equal(recording.priceLevel?.weeks,13);
    assert.deepEqual(recording.priceLevel?.comparison,comparison);
    assert.equal(Object.hasOwn(recording,'levelToken'),false);
    const poll=async()=>{
      const response=await request('/poll','POST');
      assert.equal(response.status,200);
      return response.json();
    };
    assert.equal((await poll()).events,0);
    const priorEvent={id:'existing-record',kind:'external',title:'已有记录',body:'保留原结果',occurredAt:observed.toISOString(),evidence:{},channelIds:[]} satisfies EventRecord;
    store.put('events',priorEvent);
    const previous=store.get<RuleState>('ruleStates',recording.id)!;
    assert.equal(previous.previousMatched,false);
    assert.equal((await request('/rules/'+recording.id,'PATCH',{version:0,channelIds:[channel.id]})).status,409);
    const linked=await request('/rules/'+recording.id,'PATCH',{version:recording.version,channelIds:[channel.id]});
    assert.equal(linked.status,200);
    const rule=await linked.json() as Rule;
    assert.deepEqual(rule,{...recording,version:recording.version+1,channelIds:[channel.id]});
    assert.deepEqual(store.get('ruleStates',recording.id),{...previous,ruleVersion:rule.version});
    assert.deepEqual(store.list('events'),[priorEvent]);
    assert.equal(delivered.length,0);
    price=candidate.price;
    now=new Date(observed.getTime()+1000);
    quoteAt=new Date(observed.getTime()-1000);
    assert.equal((await poll()).events,0);
    quoteAt=now;
    assert.equal((await poll()).events,1);
    const event=store.list<EventRecord>('events').find(item=>item.ruleId===rule.id)!;
    assert.match(event.body,/参考依据：近/);
    assert.ok(event.body.includes(`观察区间：${candidate.from} 至 ${candidate.to}`));
    assert.ok(event.body.includes(`比较收盘价：${comparison?.price} USDT（${comparison?.observedAt}）`));
    assert.deepEqual((event.evidence.rule as Rule).priceLevel,rule.priceLevel);
    assert.equal(delivered.length,1);
    assert.match(delivered[0],/参考依据：近/);
    assert.match(delivered[0],/比较收盘价/);
    const deliveryResponse=await request(`/events/${encodeURIComponent(event.id)}/deliveries`);
    assert.equal(deliveryResponse.status,200);
    assert.equal((await deliveryResponse.json()).deliveries[0].status,'accepted');
    now=quoteAt=new Date(observed.getTime()+2000);
    assert.equal((await poll()).events,0);
    assert.equal(delivered.length,1);
    const patched=await request('/rules/'+rule.id,'PATCH',{version:rule.version,name:'留着这个价位',channelIds:[]});
    assert.equal(patched.status,200);
    const renamed=await patched.json() as Rule;
    assert.deepEqual(renamed.priceLevel,rule.priceLevel);
    assert.equal(store.get<RuleState>('ruleStates',rule.id)?.fired,true);
    assert.equal(delivered.length,1);
    const reset=await request('/rules/'+rule.id,'PATCH',{version:renamed.version,threshold:'1'});
    assert.equal(reset.status,200);
    assert.equal((await reset.json()).priceLevel,undefined);
    const defaultDraft=await request('/rules','POST',{...draft,channelIds:[]});
    const immediateDraft=await request('/rules','POST',{...draft,channelIds:[],initialTrigger:true});
    assert.equal(defaultDraft.status,201);
    assert.equal(immediateDraft.status,201);
    const defaultRule=await defaultDraft.json() as Rule, immediateRule=await immediateDraft.json() as Rule;
    now=quoteAt=new Date(observed.getTime()+3000);
    assert.equal((await poll()).events,1);
    assert.equal(store.get<{evaluation:{outcome:string}}>('ruleStates',defaultRule.id)?.evaluation.outcome,'initial_inside');
    assert.equal(store.get<{evaluation:{outcome:string}}>('ruleStates',immediateRule.id)?.evaluation.outcome,'triggered');
    assert.equal(delivered.length,1);
    now=new Date(observed.getTime()+3600_000);
    const expired=await request('/rules','POST',draft);
    assert.equal(expired.status,409);
    assert.equal((await expired.json()).code,'PRICE_LEVEL_EXPIRED');
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
