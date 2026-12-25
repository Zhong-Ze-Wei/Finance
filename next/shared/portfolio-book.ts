import { Decimal } from 'decimal.js';
import type { FundBalance, Nav } from './fund.ts';
import { holdingTradeAmounts } from './holding.ts';

export interface FundOrder {
  id:string;
  version:number;
  day:string;
  price:string;
  side:'buy'|'sell';
  inputMode:'amount'|'quantity';
  input:string;
  fee:string;
}
export interface FundFill extends FundOrder {
  fundId:string;
  account:string;
  code:string;
  name:string;
  recordedAt:string;
  quantity:string;
  cash:string;
  realized:string|null;
  balance:string;
  remainingCost:string;
  reversedAt?:string;
}
export interface BookPoint {
  opening?:boolean;
  day:string;
  at:string;
  value:string|null;
  net:string;
  fees:string;
  comparable:boolean;
  signature:string;
}
export interface PortfolioHistory {
  revision?:string;
  points:BookPoint[];
  trades:(FundFill & {undoable:boolean})[];
}

const D=Decimal.clone({precision:96});
export function fillFund(order:FundOrder,balance:FundBalance,nav:Nav) {
  if(balance.totalCost===undefined)return {error:'请先补全原有持仓成本。'} as const;
  if(order.day!==nav.day || order.price!==nav.value || order.day<(balance.lastTradeDay??balance.anchor.day))
    return {error:'请按先后顺序选择已公布的净值日。'} as const;
  if(!/^\d{1,30}(\.\d{1,18})?$/.test(order.input)||!new D(order.input).gt(0)||
    !/^\d{1,16}(\.\d{1,2})?$/.test(order.fee))return {error:'请核对成交数量及费用，费用最多两位小数。'} as const;
  if(order.inputMode==='amount' && order.side!=='buy')return {error:'卖出请按实际份额登记。'} as const;
  if(order.inputMode==='amount' && !/^\d{1,16}(\.\d{1,2})?$/.test(order.input))
    return {error:'买入金额最多保留两位小数。'} as const;
  const amounts=holdingTradeAmounts(order);
  if(!amounts)return {error:'请核对成交金额。'} as const;
  const gross=new D(amounts.gross).toDecimalPlaces(2);
  const fee=new D(order.fee);
  if(gross.lte(0) || (order.side==='sell' && fee.gt(gross)))return {error:'请核对成交金额及费用。'} as const;
  const units=new D(balance.units);
  const cost=new D(balance.totalCost);
  const quantity=new D(amounts.quantity);
  if(order.side==='sell' && quantity.gt(units))return {error:'卖出份额超过持有数量。'} as const;
  const buying=order.side==='buy';
  const remaining=buying?units.plus(quantity):units.minus(quantity);
  const cash=fee.plus(buying?gross:gross.negated());
  const remainingCost=buying?cost.plus(cash):cost.times(remaining).div(units).toDecimalPlaces(18);
  if(remaining.gt('1e30') || remainingCost.gt('1e30'))return {error:'成交后金额或数量超出范围。'} as const;
  return {quantity:quantity.toFixed(),balance:remaining.toFixed(),remainingCost:remainingCost.toFixed(),
    cash:cash.toFixed(),realized:buying?null:cash.negated().minus(cost.minus(remainingCost)).toDecimalPlaces(2).toFixed()};
}

export function bookPeriod(points:BookPoint[],days:number) {
  const last=points.at(-1);
  if(!last)return null;
  const cutoff=Date.parse(last.day)-days*86400000;
  const offset=points.findIndex(p=>(!days || Date.parse(p.day)>=cutoff) && p.value!==null);
  if(offset<0)return null;
  const period=points.slice(offset);
  const start=period[0];
  if(!start || period.length<2 || start.value===null || last.value===null)return null;
  const change=new D(last.value).minus(start.value);
  // Cash totals are cumulative. Only the endpoints need prices. A balance
  // correction anywhere between them still prevents a return calculation.
  const consistent=start.comparable && last.comparable && period.every(p=>p.signature===start.signature);
  const net=new D(last.net).minus(start.net);
  const fees=new D(last.fees).minus(start.fees);
  return {start,last,period,change:change.toFixed(),net:consistent?net.toFixed():null,
    result:consistent?change.minus(net).toFixed():null,fees:consistent?fees.toFixed():null};
}
