import { Decimal } from 'decimal.js';
import { holdingQuantityFromAmount } from './holding.ts';

export interface Nav {
  day:string;
  value:string;
  change:string|null;
  event?:boolean;
}
export interface NavSeries {
  id:string;
  rows:Nav[];
  checkedAt:string;
  failedAt?:string;
  // Persist evidence of distributions and gaps beyond the rolling NAV window.
  reviewAfter?:string;
  revisedBalances?:string[];
}
export interface FundBalance {
  id:string;
  account:string;
  code:string;
  name:string;
  units:string;
  amount?:string;
  anchor:Nav;
  totalCost?:string;
  reportedProfit?:string;
  purchaseFee?:string;
  lastTradeDay?:string;
  estimatedTrade?:boolean;
  tradeNavs?:Record<string,string>;
  version:number;
  updatedAt:string;
}
export interface FundView extends FundBalance {
  nav: Nav;
  recent: Nav[];
  checkedAt?: string;
  failedAt?: string;
  value:string;
  profit:string|null;
  daily:string|null;
  needsReview:boolean;
}
export type FundListing = [code:string,name:string];

const D = Decimal.clone({precision:64});
export const sixDigits = /^\d{6}$/;
export function estimatedUnits(amount:string,nav:string) {
  return holdingQuantityFromAmount(amount,nav);
}
export function basisFromProfit(value:string,profit:string) {
  const cost = new D(value).minus(profit);
  return cost.isNegative() ? null : cost.toFixed();
}
export function changedTradeNav(balance:FundBalance,rows:Nav[]) {
  return rows.some(row=>{
    const observed=balance.tradeNavs?.[row.day];
    return observed!==undefined && !new D(observed).eq(row.value);
  });
}
export function navMovementPercent(nav: Nav, previous: Nav): string {
  return nav.change ?? new D(nav.value).minus(previous.value).div(previous.value).mul(100).toFixed(2);
}
export function valueFund(balance:FundBalance, series?:NavSeries):FundView {
  const rows=series?.id===balance.code ? series.rows : [];
  const nav=rows.length && rows[0].day>=balance.anchor.day ? rows[0] : balance.anchor;
  const units=new D(balance.units);
  const value=units.mul(nav.value).toDecimalPlaces(2);
  const previous=rows[1];
  const needsReview=(series?.reviewAfter??'')>balance.anchor.day
    || rows.some(row=>row.day>balance.anchor.day && row.event)
    || !!series?.revisedBalances?.includes(balance.id) || changedTradeNav(balance,rows)
    || (!!balance.amount && rows.some(row=>row.day===balance.anchor.day && !new D(row.value).eq(balance.anchor.value)));
  return { ...balance, nav, recent:rows.slice(0,20), checkedAt:series?.checkedAt, failedAt:series?.failedAt,
    value:value.toFixed(), profit:balance.totalCost===undefined?null:value.minus(balance.totalCost).toDecimalPlaces(2).toFixed(),
    daily:!needsReview && previous && nav===rows[0] && !nav.event && previous.day>=(balance.lastTradeDay??balance.anchor.day) ?
      units.times(new D(nav.value).minus(previous.value)).toDecimalPlaces(2).toFixed() : null, needsReview };
}
