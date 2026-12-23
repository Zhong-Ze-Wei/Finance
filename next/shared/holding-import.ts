import type { Instrument } from './contracts.ts';
import type { NavSeries } from './fund.ts';

export type PricedFund = NavSeries & {name:string};
export type ImportTarget = {id:string;version:number};
export type BalanceInput = {
  kind:'fund'|'security';
  code:string;
  input:'units'|'amount';
  value:string;
  day?:string;
  nav?:string;
  costType?:'profit'|'total'|'unit'|'purchase';
  executedAt?:string;
  referenceAmount?:string;
  fee?:string;
  cost?:string;
  instrument?:Instrument;
  replace?:ImportTarget;
};
export interface ImportPlan { account:string; rows:BalanceInput[] }
export interface ImportReceipt { added:number; changed:number; ids:string[] }
