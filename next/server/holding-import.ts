import { randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type { Instrument, Position, Rule, StoreLike } from '../shared/contracts.ts';
import type { BalanceInput, ImportPlan, ImportReceipt, PricedFund } from '../shared/holding-import.ts';
import { type FundBalance, type Nav, basisFromProfit, estimatedUnits, sixDigits } from '../shared/fund.ts';
import { canRecordHolding, parseHoldingTotalCost } from '../shared/holding.ts';
import { AppError, createPosition, decimal, textField, validateRuleForPosition } from './domain.ts';
import { validateInstrument } from './market.ts';
import { applyHoldingLedger, readHoldingTrade } from './holding-ledger.ts';
import { saveNav, type fundService } from './fund-nav.ts';

const D=Decimal.clone({precision:80});
function numeric(value:unknown,label:string,positive=false) {
  return decimal(textField(value,label,60),label,{positive});
}
function inputCosts(row:BalanceInput,quantity:string,amount:string|null) {
  if(row.cost===undefined && !row.costType)return {};
  const input=numeric(row.cost,'成本或持有收益');
  if(row.costType==='profit') {
    const cost=amount?basisFromProfit(amount,input):null;
    if(cost===null)throw new AppError('请核对持有收益，它应与同一时点的持有金额一起录入。');
    return {totalCost:decimal(cost,'折算总成本',{nonnegative:true}),reportedProfit:input};
  }
  if(new D(input).isNegative())throw new AppError('成本不能为负数。');
  if(!['total','unit'].includes(row.costType??''))throw new AppError('请确认成本类型。');
  const total=row.costType==='total'?input:new D(quantity).times(input).toDecimalPlaces(18).toFixed();
  return {totalCost:decimal(total,'总成本',{nonnegative:true})};
}

function purchaseFee(row:BalanceInput) {
  return decimal(row.fee??'0','手续费',{nonnegative:true});
}
function funding(row:BalanceInput,units:string,amount:string|null,anchor:Nav) {
  if(row.costType!=='purchase')return inputCosts(row,units,amount);
  const fee=purchaseFee(row);
  const basis=amount?new D(amount):new D(units).mul(anchor.value);
  return {purchaseFee:fee,totalCost:decimal(basis.plus(fee).toDecimalPlaces(18).toFixed(),'买入成本',{nonnegative:true})};
}
function destination<T extends {id:string;version:number}>(row:BalanceInput,matches:T[]) {
  if(matches.length>1)throw new AppError('同一账户存在多笔同标的记录，请逐笔处理。',409,'DUPLICATE');
  const current=matches[0];
  if(current ? row.replace?.id!==current.id || row.replace.version!==current.version : row.replace!==undefined)
    throw new AppError('已有同一标的，或其他页面刚修改了记录。请重新核对后再保存。',409,'VERSION_CONFLICT');
  return current;
}

function recordFund(store:StoreLike,account:string,row:BalanceInput,series:PricedFund,at:Date,historic?:Nav) {
  const {code}=row;
  const anchor=historic??series.rows.find(nav=>nav.day===row.day);
  if(!anchor || anchor.value!==row.nav || anchor.day!==row.day || anchor.day>series.rows[0].day || series.id!==code)throw new AppError('净值日期或数值有变化，请重新核对。',409,'NAV_CHANGED');
  const current=destination(row,store.list<FundBalance>('fundHoldings').filter(item=>item.code===code && item.account===account));
  const value=numeric(row.value,'持仓',true);
  const amount=row.input==='amount'?value:null;
  const units=amount?estimatedUnits(amount,anchor.value):value;
  if(!units)throw new AppError('无法根据金额和单位净值计算份额。');
  const costs=funding(row,units,amount,anchor);
  if(current?.totalCost!==undefined && costs.totalCost===undefined)
    throw new AppError('原记录已有成本，请填写更新后的成本或收益。',409);
  const fund:FundBalance={id:current?.id??randomUUID(),account,code,name:series.name,anchor,units,
    ...(amount && {amount}),...costs,updatedAt:at.toISOString(),version:(current?.version??0)+1};
  store.put('fundHoldings',fund);
  saveNav(store,series,fund.id);
  return fund;
}

type Reconcile=(previous:Rule,priorPosition:Position,rule:Rule,position:Position)=>void;
function recordSecurity(store:StoreLike,account:string,row:BalanceInput,at:Date,reconcile:Reconcile) {
  if(row.input!=='units')throw new AppError('场内标的请填写实际数量。');
  const supplied=validateInstrument(row.instrument);
  const prior=store.get<Instrument>('instruments',supplied.id);
  const instrument=prior??supplied;
  if(instrument.id!==row.code || !canRecordHolding(instrument) || instrument.priceSource==='demo')
    throw new AppError('标的或报价类型不能用于持仓。');
  const current=destination(row,store.list<Position>('positions').filter(item=>item.instrumentId===instrument.id && item.account===account));
  if(current && (current.holdingSummary || store.get('holdingLedgers',current.id) || current.direction==='short'))throw new AppError('记账或空头持仓请逐笔维护。',409);
  const quantity=numeric(row.value,'持有数量',true);
  const trade=row.costType==='purchase';
  if(trade && current && current.holdingEnabled!==false)throw new AppError('已持有此资产，请在成交记录里追加买入。',409);
  const reference=row.costType==='profit'?numeric(row.referenceAmount,'当前市值',true):null;
  const {totalCost}=trade?{totalCost:undefined}:inputCosts(row,quantity,reference);
  const amount=trade?{quantity,averageCost:'0'}:
    totalCost===undefined?{quantity,averageCostKnown:false}:parseHoldingTotalCost(quantity,totalCost);
  if(!amount)throw new AppError('请核对数量和成本。');
  if(current && current.holdingEnabled!==false && current.averageCostKnown!==false && totalCost===undefined)
    throw new AppError('原持仓已有成本，请填写新的成本。',409);
  let next=createPosition({account,...amount,thesis:current?.thesis,dailyAlertLimit:current?.dailyAlertLimit},instrument.id,at);
  if(current) {
    next.createdAt=current.createdAt;
    next.id=current.id;
    next.version=current.version+1;
  }
  if(trade) {
    const purchase=readHoldingTrade(randomUUID(),{side:'buy',executedAt:row.executedAt,
      inputMode:'quantity',input:quantity,price:row.cost,fee:purchaseFee(row)},at);
    const ledger={id:next.id,opening:null,trades:[purchase]};
    next=applyHoldingLedger(ledger,{...next,version:next.version-1},at);
    store.put('holdingLedgers',ledger);
  }
  if(current) {
    for(const rule of store.list<Rule>('rules').filter(rule=>rule.positionId===current.id)) {
      validateRuleForPosition(rule,next);
      reconcile(rule,current,rule,next);
    }
  }
  if(!prior) {
    const {id,name,symbol,market,type,currency,priceSource,priceId,ohlcId,newsKeywords}=instrument;
    store.put('instruments',{id,name,symbol,market,type,currency,priceSource,priceId,ohlcId,newsKeywords});
  }
  if(!store.get('quotes',instrument.id))store.put('firstQuotes',{id:instrument.id});
  return store.put('positions',next);
}

// Lookups finish before the transaction. Recheck membership and versions inside
// the synchronous write so a second tab can never silently replace a balance.
export async function importBalances(store:StoreLike,service:ReturnType<typeof fundService>,
  plan:ImportPlan,now:()=>Date,reconcile:Reconcile,active=()=>true,capture?:()=>void):Promise<ImportReceipt> {
  const account=textField(plan?.account,'账户',80);
  if(!Array.isArray(plan?.rows)||!plan.rows.length||plan.rows.length>40)throw new AppError('一次可确认 1 至 40 条记录。');
  const seen=new Set<string>();
  const funds:string[]=[];
  for(const row of plan.rows) {
    if(!row || (row.kind!=='fund' && row.kind!=='security') || typeof row.code!=='string' ||
      row.code.length>80 || !['units','amount'].includes(row.input))throw new AppError('请核对每一行的类型、代码和数量。');
    if(seen.has(row.code))throw new AppError('同一批中有重复标的，请先合并或取消勾选。',409,'DUPLICATE');
    seen.add(row.code);
    if(row.kind==='fund') {
      if(!sixDigits.test(row.code))throw new AppError('基金代码格式不正确。');
      funds.push(row.code);
    }
  }
  const prices=new Map((await service.preview(funds)).map(s=>[s.id,s]));
  const anchors=new Map<string,Nav>();
  await Promise.all(plan.rows.map(async row=>{
    if(row.kind!=='fund')return;
    const quotes=prices.get(row.code)!;
    if(row.day && row.day<quotes.rows.at(-1)!.day) {
      anchors.set(row.code,await service.onDay(row.code,row.day));
    }
  }));
  if(!active())throw new AppError('工作区已停用。',403);
  return store.transaction(()=>{
    const at=now();
    capture?.();
    const result:ImportReceipt={added:0,changed:0,ids:[]};
    for(const row of plan.rows) {
      const balance=row.kind==='fund' ? recordFund(store,account,row,prices.get(row.code)!,at,anchors.get(row.code))
        : recordSecurity(store,account,row,at,reconcile);
      result.ids.push(balance.id);
      if(row.replace)result.changed++;else result.added++;
    }
    if(store.list('positions').length>100 || store.list('fundHoldings').length>100)throw new AppError('持仓数量超出限额，本次均未保存。');
    capture?.();
    return result;
  });
}
