import type {Instrument} from './contracts.ts';
export type BarInterval='1d'|'15m'|'1h'|'4h';
export function chartPeriods(instrument:Pick<Instrument,'market'|'priceId'> & Partial<Pick<Instrument,'priceSource'>>):BarInterval[]{
 if(instrument.priceSource==='demo')return ['1d'];
 if(instrument.market==='crypto')return ['1d','4h','1h','15m'];
 if(instrument.market==='cn' && /^(sh|sz)\d{6}$/.test(instrument.priceId))return ['1d','1h','15m'];
 return ['1d'];
}

export function supportsExtendedDailyHistory(instrument: Pick<Instrument, 'market' | 'priceSource' | 'priceId'>): boolean {
  return instrument.priceSource !== 'demo' && (instrument.market === 'crypto'
    || (instrument.market === 'cn' && instrument.priceSource === 'sina' && /^(sh|sz)\d{6}$/.test(instrument.priceId)));
}
