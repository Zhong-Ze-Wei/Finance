import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { Dashboard, HoldingLedgerView, HoldingTrade, Position, PositionView, Quote, Rule, RuleState } from '../shared/contracts.ts';
import type { ReportDraft } from '../shared/report.ts';
import { holdingLedgerTotals, holdingQuantityFromAmount, parseHoldingTotalCost, valueHolding } from '../shared/holding.ts';
import { createApplication } from './app.ts';
import { createPosition, evaluateRule, newRuleState, validateRule } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { Store } from './store.ts';
import { ruleStatus } from '../web/rule-status.ts';

const at = new Date('2026-11-19T10:00:00.000Z');
const btc = CATALOGUE[3];
const token = 'holding-ledger-test-token-2026';
const trade = (input: string, side: HoldingTrade['side'], price: string, day: number, options: Partial<HoldingTrade> = {}): HoldingTrade => ({
  id:randomUUID(),side,input,price,fee:'0',inputMode:'quantity',executedAt:`2026-11-${day}T09:00:00.000Z`,...options,
});

test('amount entry and short cover account for quantity precision and fees', () => {
  assert.equal(holdingQuantityFromAmount('1200','60000'),'0.02');
  assert.equal(holdingQuantityFromAmount('1','3'),'0.333333333333333333');
  assert.equal(holdingQuantityFromAmount('0.000000000000000001','2'),null);
  assert.equal(holdingQuantityFromAmount('20','0'),null);
  const opening = trade('4','sell','100',16,{fee:'4'});
  const cover = trade('2','buy','90',17,{fee:'2'});
  assert.deepEqual(holdingLedgerTotals({id:'p',opening:null,trades:[cover,opening]},'short'),{
    quantity:'2',averageCost:'99',holdingSummary:{carryingCost:'198',realizedProfit:'16',tradeCount:2},
  });
  const badOpen = {...opening,fee:'401'};
  assert.deepEqual(holdingLedgerTotals({id:'p',opening:null,trades:[badOpen]},'short'),{trade:badOpen,reason:'OPENING_FEE'});
});

test('explicit total cost is exact even where unit cost needs rounding, including a ledger opening', () => {
  const draft = parseHoldingTotalCost('3','10');
  assert.deepEqual(draft,{quantity:'3',averageCost:'3.333333333333333333',manualTotalCost:'10'});
  const position = createPosition({quantity:'3',manualTotalCost:'10'},btc.id,at);
  assert.deepEqual(valueHolding(position,'4'),{costValue:'10',marketValue:'12',profit:'2',profitPercent:'20'});
  assert.deepEqual(valueHolding(position),{costValue:'10',marketValue:null,profit:null,profitPercent:null});
  assert.equal(valueHolding({...position,direction:'short'},'4').profit,'-2');
  const zero = createPosition({quantity:'3',manualTotalCost:'0'},btc.id,at);
  assert.deepEqual(valueHolding(zero,'4'),{costValue:'0',marketValue:'12',profit:'12',profitPercent:null});
  const after = holdingLedgerTotals({id:position.id,
    opening:{quantity:'3',averageCost:position.averageCost,carryingCost:'10'},trades:[trade('1','buy','3',18)]},'long');
  assert.deepEqual(after,{quantity:'4',averageCost:'3.25',holdingSummary:{carryingCost:'13',realizedProfit:'0',tradeCount:1}});
  assert.equal(parseHoldingTotalCost('0.000000000000000001','10000000000000'),null);
});

test('balance-only entry keeps value, waits for cost, then unlocks profit and the trade ledger', async () => {
  const store = new Store();
  const services = createApplication({store,token,now:()=>at});
  const server = services.app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const quote: Quote = {instrumentId:btc.id,price:'62500',currency:'USDT',quality:'fresh',source:'test',asOf:at.toISOString(),receivedAt:at.toISOString()};
  store.put('instruments',btc);
  store.put('quotes',{...quote,id:btc.id});
  async function request<T>(path:string, method='GET', body?:unknown) {
    const response = await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json() as T};
  }
  const first = {instrument:btc,holdingEnabled:true,quantity:holdingQuantityFromAmount('1250',quote.price),averageCostKnown:false};
  try {
    const created = await request<Position>('/positions','POST',first);
    assert.equal(created.status,201);
    assert.equal(created.data.averageCostKnown,false);
    const path='/positions/'+created.data.id;
    const marked = await request<Position>(path,'PATCH',{version:1,thesis:'仅补观察理由'});
    assert.equal(marked.status,200);
    assert.equal(marked.data.averageCostKnown,false);
    assert.equal((await request(path,'PATCH',{version:2,averageCost:'50000'})).status,400);
    const dashboard = (await request<Dashboard>('/dashboard?view=workspace')).data;
    const pending = dashboard.positions[0];
    assert.equal(pending.quantity,'0.02');
    assert.equal(pending.marketValue,'1250');
    assert.equal(pending.costValue,null);
    assert.equal(pending.profit,null);
    assert.equal(pending.profitPercent,null);
    const exported=(await request<{positions:Position[]}>('/export')).data.positions.find(item=>item.id===pending.id);
    assert.equal(exported?.averageCostKnown,false);
    const draft = await request<ReportDraft>('/reports/preview?period=daily');
    assert.equal(draft.status,200);
    assert.match(draft.data.body,/市值 1250.00 USDT，均价待补/);
    assert.equal(draft.data.snapshot?.assets[0].holding?.averageCostKnown,false);

    const rule = validateRule({positionId:pending.id,metric:'profitPercent',operator:'above',threshold:'20',initialTrigger:true});
    store.put('rules',rule);
    const waiting = evaluateRule(rule,pending,quote,undefined,at);
    assert.equal(waiting.reason,'cost_required');
    assert.equal(waiting.event,null);
    store.put('ruleStates',waiting.state);
    assert.equal(ruleStatus(rule,waiting.state,undefined,'fresh',{costPending:true}).label,'等待补均价');
    const priceRule = validateRule({positionId:pending.id,metric:'price',operator:'above',threshold:'61000',initialTrigger:true});
    assert.match(evaluateRule(priceRule,pending,quote,undefined,at).event?.body??'',/均价待补/);

    const tradePath=path+'/trades';
    assert.equal((await request<HoldingLedgerView>(tradePath)).data.ledger.opening,null);
    const entry=trade('0.01','buy','60000',18);
    const blocked=await request<{code:string}>(tradePath,'POST',{...entry,version:2});
    assert.equal(blocked.status,409);
    assert.equal(blocked.data.code,'HOLDING_COST_REQUIRED');
    assert.equal(store.list('holdingLedgers').length,0);

    assert.equal((await request(path,'PATCH',{version:1,manualTotalCost:'900',averageCostKnown:true})).status,409);
    assert.equal((await request(path,'PATCH',{version:2,manualTotalCost:'-30',averageCostKnown:true})).status,400);
    const update=await request<Position>(path,'PATCH',{version:2,manualTotalCost:'1000',averageCostKnown:true});
    assert.equal(update.status,200);
    assert.equal(update.data.averageCostKnown,undefined);
    assert.equal(update.data.averageCost,'50000');
    assert.equal(update.data.manualTotalCost,'1000');
    assert.equal(update.data.quantity,pending.quantity);
    const valued=(await request<{positions:PositionView[]}>('/positions')).data.positions[0];
    assert.equal(valued.costValue,'1000');
    assert.equal(valued.profit,'250');
    assert.equal(valued.profitPercent,'25');
    const ready = store.get<RuleState>('ruleStates',rule.id);
    assert.equal(ready?.previousMatched,null);
    assert.ok(evaluateRule(rule,valued,quote,ready,at).event);
    assert.equal(store.list('holdingLedgers').length,0);
    const metadata = await request<Position>(path,'PATCH',{version:3,thesis:'继续观察'});
    assert.equal(metadata.data.manualTotalCost,'1000');
    const booked=await request<HoldingLedgerView>(tradePath,'POST',{...entry,version:4});
    assert.equal(booked.status,201);
    assert.deepEqual(booked.data.ledger.opening,{quantity:'0.02',averageCost:'50000',carryingCost:'1000'});
    assert.equal(booked.data.position.manualTotalCost,undefined);
    assert.equal(booked.data.position.holdingSummary?.carryingCost,'1600');
    assert.equal((await request(path,'PATCH',{version:5,averageCostKnown:false})).status,409);
    assert.equal((await request(path,'PATCH',{version:5,manualTotalCost:'10'})).status,409);

    const zero = await request<Position>('/positions','POST',{...first,averageCostKnown:true,averageCost:'0'});
    assert.equal(zero.status,201);
    const zeroValue=(await request<{positions:PositionView[]}>('/positions')).data.positions.find(item=>item.id===zero.data.id);
    assert.equal(zeroValue?.costValue,'0');
    assert.equal(zeroValue?.profit,'1250');
    assert.equal(zeroValue?.profitPercent,null);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

test('HTTP ledger preserves opening balances, applies corrections and gates profit alerts while flat', async () => {
  const store = new Store();
  const services = createApplication({store,token,now:()=>at});
  const server = services.app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const manual = createPosition({quantity:'2',averageCost:'100'},btc.id,at);
  store.put('instruments',btc);
  store.put('positions',manual);
  const quote: Quote = {instrumentId:btc.id,price:'200',currency:'USDT',quality:'fresh',source:'test',asOf:at.toISOString(),receivedAt:at.toISOString()};
  store.put('quotes',{...quote,id:btc.id});
  const profit = validateRule({positionId:manual.id,metric:'profit',operator:'above',threshold:'0',mode:'once',initialTrigger:true});
  const price = validateRule({positionId:manual.id,metric:'price',operator:'above',threshold:'10',initialTrigger:true});
  for (const rule of [profit,price]) store.put('rules',rule);
  const priorProfit = {...newRuleState(profit,manual),fired:true,sequence:1,lastObservedAt:'2026-11-18T15:00:00.000Z'};
  const priorPrice = {...newRuleState(price,manual),lastObservedAt:'2026-11-18T15:00:00.000Z',peakPrice:'190',previousMatched:false,previousValue:'190'};
  store.put('ruleStates',priorProfit);
  store.put('ruleStates',priorPrice);

  async function request<T>(path: string, method='GET', body?: unknown, signed = true) {
    const response = await fetch(base+path,{method,headers:{
      ...(signed && {Authorization:`Bearer ${token}`}),...(body===undefined?{}:{'Content-Type':'application/json'}),
    },body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json() as T,headers:response.headers};
  }
  const asset = `/positions/${manual.id}`, path = `${asset}/trades`;
  const entry = trade('300','buy','150',16,{inputMode:'amount',fee:'3'});
  const sale = trade('1','sell','200',17,{fee:'2'});
  const closing = trade('3','sell','200',18,{fee:'3'});
  try {
    const initial = await request<HoldingLedgerView>(path);
    assert.equal(initial.status,200);
    assert.match(initial.headers.get('cache-control')??'',/no-store/);
    assert.deepEqual(initial.data.ledger.opening,{quantity:'2',averageCost:'100'});
    assert.deepEqual(store.list('holdingLedgers'),[]);
    assert.equal((await request(path,'GET',undefined,false)).status,401);

    const bought = await request<HoldingLedgerView>(path,'POST',{...entry,version:1});
    assert.equal(bought.status,201);
    assert.equal(bought.data.position.quantity,'4');
    assert.equal(bought.data.position.averageCost,'125.75');
    assert.equal(bought.data.position.holdingSummary?.carryingCost,'503');
    const repeated = await request<HoldingLedgerView>(path,'POST',{...entry,version:1});
    assert.equal(repeated.status,200);
    assert.deepEqual(repeated.data,bought.data);
    assert.equal((await request(path,'POST',{...sale,version:1})).status,409);
    assert.equal((await request(asset,'PATCH',{version:2,quantity:'10'})).status,409);

    const partiallySold = await request<HoldingLedgerView>(path,'POST',{...sale,version:2});
    assert.equal(partiallySold.status,201);
    assert.deepEqual(partiallySold.data.position.holdingSummary,{carryingCost:'377.25',realizedProfit:'72.25',tradeCount:2});
    const corrected = await request<HoldingLedgerView>(`${path}/${sale.id}`,'PATCH',{...sale,price:'205',version:3});
    assert.equal(corrected.status,200);
    assert.equal(corrected.data.position.holdingSummary?.realizedProfit,'77.25');
    const past = await request<{code:string}>(path,'POST',{...closing,executedAt:'2026-11-15T00:00:00.000Z',version:4});
    assert.equal(past.status,400);
    assert.equal(past.data.code,'INSUFFICIENT_QUANTITY');
    assert.deepEqual((await request<HoldingLedgerView>(path)).data,corrected.data);

    const flat = await request<HoldingLedgerView>(path,'POST',{...closing,version:4});
    assert.equal(flat.status,201);
    assert.equal(flat.data.position.quantity,'0');
    assert.deepEqual(flat.data.position.holdingSummary,{carryingCost:'0',realizedProfit:'297',tradeCount:3});
    const view = (await request<Dashboard>('/dashboard')).data.positions.find(p=>p.id===manual.id)!;
    assert.equal(view.marketValue,'0');
    assert.equal(view.profit,null);
    const priceState = store.get<RuleState>('ruleStates',price.id)!;
    assert.equal(priceState.observationKey,priorPrice.observationKey);
    assert.equal(priceState.previousValue,priorPrice.previousValue);
    assert.ok(evaluateRule(price,view,quote,priceState,at).event);
    assert.equal(evaluateRule(profit,view,quote,store.get<RuleState>('ruleStates',profit.id),at).reason,'holding_required');
    assert.equal(ruleStatus({...profit,mode:'cross'},undefined,undefined,'fresh',{noOpenHolding:true}).label,'等待持仓');
    const report = services.engine.report(false,true,at,'daily');
    assert.match(report.body,/当前未持有/);
    assert.match(report.body,/记账以来已实现 297.00 USDT/);

    const locked = await request(`${path}/${entry.id}?version=5`,'DELETE');
    assert.equal(locked.status,400);
    assert.deepEqual((await request<HoldingLedgerView>(path)).data,flat.data);
    const changed = await request<Position>(asset,'PATCH',{version:5,thesis:'长期价格观察'});
    assert.equal(changed.status,200);
    assert.equal(changed.data.quantity,'0');
    const priceRule = store.get<Rule>('rules',price.id)!;
    assert.equal(priceRule.enabled,true);

    const newBuy = trade('60','buy','60000',19,{inputMode:'amount',fee:'0.5'});
    const reopened = await request<HoldingLedgerView>(path,'POST',{...newBuy,version:6});
    assert.equal(reopened.status,201);
    assert.equal(reopened.data.position.quantity,'0.001');
    assert.equal(reopened.data.position.averageCost,'60500');
    assert.equal(reopened.data.position.holdingSummary?.realizedProfit,'297');
    const state = store.get<RuleState>('ruleStates',profit.id)!;
    assert.equal(state.fired,true);
    assert.equal(state.lastObservedAt,priorProfit.lastObservedAt);
    assert.notEqual(state.observationKey,priorProfit.observationKey);

    const removedTrade = await request<HoldingLedgerView>(`${path}/${newBuy.id}?version=7`,'DELETE');
    assert.equal(removedTrade.status,200);
    assert.equal(removedTrade.data.position.quantity,'0');
    const exported = await request<{holdingLedgers:HoldingLedgerView['ledger'][]}>('/export');
    assert.deepEqual(exported.data.holdingLedgers,[removedTrade.data.ledger]);
    assert.equal((await request(`${asset}?version=8`,'DELETE')).status,409);
    assert.equal((await request(`${asset}?version=8&removeLedger=true`,'DELETE')).status,200);
    assert.equal((await request(path)).status,404);
    assert.deepEqual(store.list('holdingLedgers'),[]);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
