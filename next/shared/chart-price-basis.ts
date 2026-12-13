import type { Instrument } from './contracts.ts';
import type { PriceLevelComparison } from './price-levels.ts';

export type ChartPriceBasis = (
  | {status:'same'}
  | {status:'adjusted'; ratio:string; splits:Array<{day:string;ratio:string}>; sourceUrl:string|null}
  ) & {comparison?:PriceLevelComparison}
  | {status:'unavailable'};

export function usesFundShareBasis(instrument: Pick<Instrument,'type'|'market'|'priceSource'|'priceId'>) {
  return instrument.type==='etf' && instrument.market==='cn' && instrument.priceSource==='sina' &&
    /^(sh|sz)\d{6}$/.test(instrument.priceId);
}
