import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Channel, Metric, PositionView, Rule } from '../shared/contracts.ts';
import { automaticRuleName, legacyRuleName, metricUnit, ruleDisplayName, thresholdLimits } from '../shared/rule-presentation.ts';
import { changeRuleMetric, changeRulePosition, initialRuleDraft, ruleDraftName, rulePresets, selectCreatedChannel } from '../web/rule-draft.ts';
import { createPosition, evaluateRule, positionView, validateRule } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { createEngine } from './engine.ts';
import { Store } from './store.ts';
import { createApplication } from './app.ts';

const draft = { ...initialRuleDraft(undefined,'btc',[]), threshold:'65000', name:'我的长期买入区间', channelIds:['mail'], cooldownMinutes:360 };
const channel:Channel={id:'new-mail',name:'我的邮件',kind:'email',enabled:true,config:{preview:true},version:1};

test('chart entry seeds only a new price alert and changing asset clears its threshold', () => {
  const seed = {operator:'above' as const,threshold:'25.000000002'};
  const seeded = initialRuleDraft(undefined,'etf',[channel],undefined,seed);
  assert.equal(seeded.metric,'price');
  assert.equal(seeded.operator,'above');
  assert.equal(seeded.threshold,seed.threshold);
  assert.equal(seeded.initialTrigger,false);
  assert.equal(changeRulePosition(seeded,{id:'btc',holdingEnabled:false}).threshold,'');
  const existing: Rule = {...seeded,id:'saved',threshold:'12',operator:'below',version:1,createdAt:'2026-11-01T00:00:00.000Z'};
  const editing = initialRuleDraft(existing,'btc',[channel],undefined,seed);
  assert.equal(editing.positionId,'etf');
  assert.equal(editing.threshold,'12');
  assert.equal(editing.operator,'below');
});

test('changing assets clears thresholds, preserves the draft and falls back from profit for watch-only assets',()=>{
  const changed=changeRulePosition(draft,{id:'etf',holdingEnabled:false});
  assert.equal(changed.threshold,''); assert.equal(changed.positionId,'etf');
  assert.equal(changed.name,draft.name); assert.deepEqual(changed.channelIds,draft.channelIds); assert.equal(changed.cooldownMinutes,360);
  assert.strictEqual(changeRulePosition(draft,{id:'btc',holdingEnabled:false}),draft);
  const profit={...draft,metric:'profitPercent' as const,operator:'above' as const,threshold:'20'};
  const watch=changeRulePosition(profit,{id:'watch',holdingEnabled:false});
  assert.equal(watch.metric,'price'); assert.equal(watch.operator,'below'); assert.equal(watch.threshold,'');
  const anotherHolding=changeRulePosition(profit,{id:'another',holdingEnabled:true});
  assert.equal(anotherHolding.metric,'profitPercent'); assert.equal(anotherHolding.threshold,'','even percentages depend on a different holding basis');
});

test('metric changes cannot reuse numbers even when both display percent; direction-only price changes keep valid draft values',()=>{
  for(const metric of ['profit','profitPercent','drawdownPercent','profitDrawdownPercent','rsi','maDeviation'] as Metric[]){
    const changed=changeRuleMetric(draft,metric); assert.equal(changed.threshold,'',metric);assert.equal(changed.name,draft.name);
  }
  const profit=changeRuleMetric(draft,'profitPercent');
  assert.equal(changeRuleMetric({...profit,threshold:'20'},'drawdownPercent').threshold,'');
  const above=changeRuleMetric(draft,'price','above');assert.equal(above.threshold,'65000');assert.equal(above.name,draft.name);
  assert.strictEqual(changeRuleMetric(above,'price','above'),above,'clicking the active preset must not erase user input');
  assert.equal(rulePresets.find(p=>p.metric===above.metric&&p.operator===above.operator)?.label,'价格突破');
  assert.equal(rulePresets.some(p=>p.metric==='profitDrawdownPercent'),false);
});

test('saving a channel selects only enabled channels, deduplicates it and retains all reminder inputs',()=>{
  const selected=selectCreatedChannel(draft,channel);
  assert.deepEqual(selected.channelIds,['mail','new-mail']);
  assert.deepEqual({...selected,channelIds:draft.channelIds},draft);
  assert.deepEqual(selectCreatedChannel(selected,channel),selected);
  assert.strictEqual(selectCreatedChannel(draft,{...channel,enabled:false}),draft);
  const rule=validateRule({...draft,channelIds:['mail']}); const initial=initialRuleDraft(rule,'other',[]);
  initial.channelIds.push('separate');assert.deepEqual(rule.channelIds,['mail'],'draft must not mutate a saved rule');
});

test('legacy generated names are readable without rewriting custom names or adding user-specific naming rules',()=>{
  assert.equal(ruleDisplayName({id:'legacy-rule:1',name:'旧版 · price_above'}),'旧版 · 价格突破');
  assert.equal(ruleDisplayName({id:'legacy-rule:1',name:'旧版 · rsi_oversold'}),'旧版 · RSI 低位');
  assert.equal(ruleDisplayName({id:'custom',name:'旧版 · price_above'}),'旧版 · price_above');
  assert.equal(ruleDisplayName({id:'legacy-rule:1',name:'我的 price_above 策略'}),'我的 price_above 策略');
  assert.equal(ruleDisplayName({id:'legacy-rule:1',name:'旧版 · price_above',nameMode:'custom'}),'旧版 · price_above');
  assert.equal(legacyRuleName('price_below'),'旧版 · 价格跌破');
  const instrument=CATALOGUE[0], at=new Date('2026-11-16T00:00:00.000Z'),position=createPosition({holdingEnabled:false},instrument.id,at);
  const quote={instrumentId:instrument.id,currency:instrument.currency,price:'3',source:'fixture',asOf:at.toISOString(),receivedAt:at.toISOString(),quality:'fresh' as const};
  const rule={...validateRule({positionId:position.id,threshold:'4',initialTrigger:true,name:'旧版 · price_below'}),id:'legacy-rule:one',nameMode:undefined};
  const result=evaluateRule(rule,positionView(position,instrument,quote),quote,undefined,at);
  assert.ok(result.event);assert.match(result.event.title,/旧版 · 价格跌破/);assert.equal(rule.name,'旧版 · price_below');
});

test('automatic names follow new conditions and assets, while explicit custom names stay exact',()=>{
  const instrument=CATALOGUE[0],p=positionView(createPosition({holdingEnabled:false},instrument.id),instrument);
  const rule=validateRule({positionId:p.id,threshold:'4',name:'automatic fixture',nameMode:'auto'});
  rule.name=automaticRuleName(rule,instrument.name,instrument.currency);
  const initial=initialRuleDraft(rule,p.id,[],p); assert.equal(initial.name,'');
  const newInstrument={...instrument,name:'另一个标的',currency:'USDT'},newPosition={...p,id:'different',instrument:newInstrument};
  const moved={...changeRulePosition(initial,newPosition),threshold:'65000'};
  assert.equal(ruleDraftName(moved,newPosition),'另一个标的 · 价格 ≤ 65000 USDT');
  const legacyTemplate={...rule,nameMode:undefined,name:`${instrument.name} · 价格低于 4${instrument.currency}`};
  assert.equal(initialRuleDraft(legacyTemplate,p.id,[],p).name,'');
  const explicit={...rule,nameMode:'custom' as const};
  assert.equal(initialRuleDraft(explicit,p.id,[],p).name,rule.name,'a user explicitly choosing a template-looking name keeps it');
  assert.ok(automaticRuleName({...rule,threshold:'999999999999999999999.123456789'},'标'.repeat(100),'USDT').length<=120);
});

test('threshold units and bounds agree with server validation while loss and profit giveback remain possible',()=>{
  assert.equal(metricUnit('price','USDT'),'USDT');assert.equal(metricUnit('profit','CNY'),'CNY');assert.equal(metricUnit('rsi','USD'),'');assert.equal(metricUnit('profitPercent','USD'),'%');
  for(const metric of ['rsi','drawdownPercent'] as const){
    assert.equal(thresholdLimits(metric).max,100);
    assert.throws(()=>validateRule({...draft,metric,threshold:'100.00000001'}),/不能超过 100/);
    assert.throws(()=>validateRule({...draft,metric,threshold:'-1'}),/不能为负数/);
    assert.equal(validateRule({...draft,metric,threshold:'100'}).threshold,'100');
  }
  assert.equal(validateRule({...draft,metric:'profitDrawdownPercent',threshold:'150'}).threshold,'150');
  assert.equal(validateRule({...draft,metric:'profitPercent',threshold:'-20'}).threshold,'-20');
  assert.equal(validateRule({...draft,metric:'maDeviation',threshold:'-10'}).threshold,'-10');
});

test('creating a preview channel then saving the retained reminder draft persists both without sending or changing formal state',async()=>{
  const store=new Store();let outbound=0;
  const instrument=CATALOGUE[0],position=createPosition({holdingEnabled:false},instrument.id);
  store.put('instruments',instrument);store.put('positions',position);
  const {app}=createApplication({store,fetchImpl:(async()=>{outbound++;throw new Error('No upstream in draft regression');}) as typeof fetch});
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function post<T>(path:string,body:unknown):Promise<T>{const response=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(response.status,201);return response.json() as Promise<T>;}
  try{
    const created=await post<Channel>('/channels',{name:'隔离邮件预览',kind:'email',enabled:true,config:{preview:true,password:'fixture-only'}});
    assert.equal(created.config.password,'');assert.equal(created.config.passwordConfigured,true);
    const editing={...initialRuleDraft(undefined,position.id,[]),threshold:'2.5',name:'我的买入区间',operator:'above' as const,mode:'once' as const};
    const selected=selectCreatedChannel(editing,created),view=positionView(position,instrument);
    const saved=await post<Rule>('/rules',{...selected,name:ruleDraftName(selected,view)});
    assert.equal(saved.threshold,'2.5');assert.equal(saved.name,'我的买入区间');assert.equal(saved.operator,'above');assert.equal(saved.mode,'once');assert.deepEqual(saved.channelIds,[created.id]);
    const automatic=ruleDraftName({...editing,name:'   ',metric:'profitPercent',threshold:'20'},view as PositionView);
    assert.match(automatic,/≥ 20 %$/);
    const auto=await post<Rule>('/rules',{...selected,name:'temporary',nameMode:'auto'});
    assert.equal(auto.name,automaticRuleName(auto,instrument.name,instrument.currency));
    const response=await fetch(`${origin}/rules/${auto.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:auto.version,threshold:'3.5'})});
    assert.equal(response.status,200);const patched=await response.json() as Rule;
    assert.equal(patched.name,automaticRuleName(patched,instrument.name,instrument.currency));assert.equal(patched.nameMode,'auto');
    assert.equal(store.list('channels').length,1);assert.equal(store.list('rules').length,2);assert.equal(store.list('events').length,0);assert.equal(store.list('deliveries').length,0);assert.equal(outbound,0);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('涨跌预设与均线条件均保留邮件投递目标', () => {
  const instrument=CATALOGUE[0];
  const now=new Date('2026-11-16T00:00:00Z');
  const position=createPosition({holdingEnabled:false},instrument.id,now);
  const quote={instrumentId:instrument.id,currency:instrument.currency,price:'120',source:'fixture',asOf:now.toISOString(),receivedAt:now.toISOString(),quality:'fresh' as const};
  const bars=Array.from({length:200},(_,i)=>{
    const price=i===199?'120':'100';
    return {time:new Date(now.getTime()-(199-i)*86400000).toISOString(),open:price,high:price,low:price,close:price};
  });
  const store=new Store();
  try {
    store.put('instruments',instrument);
    store.put('positions',position);
    const replayRule=validateRule({positionId:position.id,metric:'ma200Deviation',operator:'above',threshold:'0',initialTrigger:true});
    const replay=createEngine(store).replay(replayRule,bars);
    assert.equal(replay.events.length,1);
    assert.equal(replay.points[198].reason,'insufficient_data');
    assert.deepEqual(replay.events[0].channelIds,[]);
  } finally { store.close(); }
  const presets=rulePresets.filter(preset=>preset.metric==='changePercent');
  assert.deepEqual(presets.map(preset=>[preset.operator,preset.threshold]),[['above','10'],['below','-10']]);
  for (const condition of [...presets, ...(['ema12Deviation','ma50Deviation','ma200Deviation'] as const).map(metric=>({metric,operator:'above',threshold:'0'}))]) {
    const rule=validateRule({...condition,positionId:position.id,initialTrigger:true,channelIds:['email-recipient']});
    const tick={...quote,changePercent:condition.operator==='below'?'-10':'10'};
    const result=evaluateRule(rule,positionView(position,instrument,tick),tick,undefined,now,bars);
    assert.deepEqual(result.event?.channelIds,['email-recipient'],condition.metric);
    if(condition.metric==='ma200Deviation') assert.equal(evaluateRule(rule,positionView(position,instrument,tick),tick,undefined,now,bars.slice(1)).event,null);
  }
});
