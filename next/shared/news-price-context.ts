import type { ChartCandle } from './chart-wire.ts';
import type { Instrument } from './contracts.ts';

export function supportsNewsPriceContext(instrument: Instrument) {
  return (instrument.market === 'crypto' && instrument.priceSource === 'okx') ||
    (instrument.market === 'cn' && instrument.priceSource === 'sina');
}

type ContextClose = { session: string; time: string; close: string };
export type CloseComparison = {
  currency: string;
  closeAtOrBefore: ContextClose;
  closeAfter: ContextClose | null;
};
export type PublicationPriceComparison = CloseComparison & { publishedAt: string };

export type NewsPriceContext =
  | { status: 'missing-publication' }
  | { status: 'no-history' }
  | { status: 'before-history'; earliest: string }
  | { status: 'available'; source: string; candles: ChartCandle[]; comparison: PublicationPriceComparison };
