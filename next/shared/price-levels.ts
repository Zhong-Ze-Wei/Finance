import type { Instrument } from './contracts.ts';

export type PriceLevelOrigin = {
  kind: 'high' | 'low';
  weeks: 13 | 26 | 52;
  from: string;
  to: string;
  observedDay: string;
  price: string;
  source: 'sina' | 'okx';
  basis: 'split-adjusted' | 'quoted';
  comparison?: PriceLevelComparison;
};
export type PriceLevelCandidate = PriceLevelOrigin & { operator: 'above' | 'below'; token: string };
export type PriceLevelComparison = { price: string; observedAt: string; kind: 'quote' | 'close' };
export type PriceLevelResult = { candidates: PriceLevelCandidate[]; through: string; comparison?: PriceLevelComparison;
  windows?: Array<{weeks: PriceLevelOrigin['weeks']; candidates: PriceLevelCandidate[]}>;
  reason?: 'history' | 'fund-data' | 'calendar' };

export function priceLevelLabel(origin: Pick<PriceLevelOrigin, 'kind' | 'weeks'>) {
  return `近 ${origin.weeks} 周${origin.kind === 'high' ? '高点' : '低点'}`;
}
export function hasPriceLevels(instrument: Pick<Instrument, 'type' | 'market' | 'priceSource'>) {
  return (instrument.type === 'crypto' && instrument.market === 'crypto' && instrument.priceSource === 'okx')
    || (instrument.type === 'etf' && instrument.market === 'cn' && instrument.priceSource === 'sina');
}
