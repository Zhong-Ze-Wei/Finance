import { Decimal } from 'decimal.js';
import type { Dashboard } from '../shared/contracts.ts';
import { basisFromProfit, estimatedUnits, type FundView, type Nav } from '../shared/fund.ts';
import type { BalanceInput, PricedFund } from '../shared/holding-import.ts';
import { parseHoldingDraft } from '../shared/holding.ts';
import { amountText, type Capture, type Picked } from './parse-holdings.ts';

export interface Draft extends Capture {
  pick?:Picked;
  checked:boolean;
  update?:boolean;
  referenceAmount?:string;
  tradeTime?:string;
  fee?:string;
  requiredCost?:boolean;
}
export function editingFund(row:FundView):Draft {
  const byAmount=!!row.amount || row.estimatedTrade===true;
  return {
    query:row.code,pick:{kind:'fund',name:row.name,code:row.code},category:'fund',
    value:byAmount?row.value:row.units,input:byAmount?'amount':'units',
    day:byAmount?row.nav.day:undefined,costType:row.totalCost!==undefined?'total':undefined,cost:row.totalCost,
    checked:true,update:true,requiredCost:row.totalCost!==undefined,
  };
}

export const historyKey=(code:string,day:string)=>code+'/'+day;
export function prepareReview(rows:Draft[],prices:Map<string,PricedFund>,dashboard:Dashboard,account:string,
  history=new Map<string,Nav>()) {
  const seen=new Set<string>();
  const result=rows.map(row=>{
    const {pick}=row;
    const matches=!pick ? [] : pick.kind==='fund'
      ? (dashboard.fundHoldings??[]).filter(item=>item.code===pick.code && item.account===account.trim())
      : dashboard.positions.filter(item=>item.instrumentId===pick.code && item.account===account.trim());
    const existing=matches[0];
    const price=pick?.kind==='fund'?prices.get(pick.code):undefined;
    const options=price?.rows??[];
    const byAmount=row.input==='amount';
    const costType=row.costType??(byAmount?'profit':'unit');
    const purchase=costType==='purchase';
    const anchor=row.day ? options.find(n=>n.day===row.day)??(price && history.get(historyKey(price.id,row.day)))
      :purchase?undefined:options[0];
    const value=amountText(row.value);
    const positive=!!parseHoldingDraft(value,'0');
    const estimated=byAmount && anchor && positive?estimatedUnits(value,anchor.value):null;
    const cost=amountText(row.cost??'');
    const fee=amountText(row.fee??'')||'0';
    const referenceAmount=byAmount?value:amountText(row.referenceAmount??'');
    const tradeTime=Date.parse(row.tradeTime??'');
    const target=pick?.code;
    let problem='';
    if(!pick)problem='请选择资产';
    else if(matches.length>1)problem='存在多条记录，请逐笔更新';
    else if(existing && 'instrument' in existing && (existing.holdingSummary || existing.direction==='short'))problem='请从原持仓逐笔维护';
    else if(existing && 'instrument' in existing && purchase && existing.holdingEnabled!==false)problem='请从原持仓的成交记录追加买入';
    else if(existing && !row.update)problem='已有记录，默认跳过';
    else if(!positive)problem=byAmount?'请填写有效金额':'请填写实际数量';
    else if(byAmount && pick.kind==='security')problem='场内标的请改填实际数量';
    else if(pick.kind==='fund' && !price)problem='正在核对净值';
    else if(pick.kind==='fund' && (!anchor || anchor.day>options[0].day))problem='请核对份额确认日';
    else if(byAmount && !estimated)problem='请核对金额和净值';
    else if(purchase && !parseHoldingDraft('1',fee))problem='手续费应为零或正数';
    else if(purchase && pick.kind==='security' && (!Number.isFinite(tradeTime) || tradeTime>Date.now()+60000))problem='请选择有效的成交时间';
    else if(purchase && pick.kind==='security' && !parseHoldingDraft(cost,'0'))problem='请填写成交单价';
    else if(!purchase && !cost && row.requiredCost)problem=costType==='profit'?'请填写持有盈亏':'请填写成本';
    else if(cost && !parseHoldingDraft('1',costType==='profit'?cost.replace(/^-/,''):cost))problem='请核对成本或持有收益';
    else if(cost && costType==='profit' && ((!byAmount && pick.kind==='fund') ||
      !parseHoldingDraft(referenceAmount,'0') || basisFromProfit(referenceAmount,cost)===null))problem='请核对当前市值和持有盈亏';
    else if(!purchase && !cost && existing && ('units' in existing?existing.totalCost!==undefined:
      existing.holdingEnabled!==false && existing.averageCostKnown!==false))problem='请保留或更新原成本';
    else if(row.checked && target && seen.has(target))problem='本批重复，请只选一行';
    if(row.checked && target && !problem)seen.add(target);
    const balance:BalanceInput|undefined=problem || !pick ? undefined : {
      kind:pick.kind,code:pick.code,input:row.input,value,
      ...(anchor?{day:anchor.day,nav:anchor.value}:{}),
      ...(pick.kind==='security'?{instrument:pick.instrument}:{}),
      ...(purchase?{costType,fee,...(pick.kind==='security'?{cost,executedAt:new Date(tradeTime).toISOString()}:{})}:
        cost?{costType,cost,...(costType==='profit' && !byAmount?{referenceAmount}:{})}:{}),
      ...(existing?{replace:{id:existing.id,version:existing.version}}:{}),
    };
    const units=estimated??value;
    const basis=!balance?null:purchase?new Decimal(byAmount?value:new Decimal(units).mul(anchor?.value??cost)).plus(fee).toFixed():
      !cost?null:costType==='profit'?basisFromProfit(referenceAmount,cost):
      costType==='unit'?new Decimal(units).mul(cost).toFixed():cost;
    return {row,problem,existing,anchor,options,estimated,balance,basis};
  });
  const selected=result.filter(r=>r.row.checked);
  const balances=selected.flatMap(r=>r.balance?[r.balance]:[]);
  const total=balances.filter(b=>b.input==='amount').reduce((n,r)=>n.plus(r.value),new Decimal(0));
  return {result,selected,balances,total:total.toFixed(),invalid:selected.length-balances.length};
}
