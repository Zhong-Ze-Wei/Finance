import type { ChartCandle } from './chart-wire.ts';
import type { EventRecord, Position, Quote } from './contracts.ts';
import type { CloseComparison, NewsPriceContext } from './news-price-context.ts';

export type TriggerPriceContext =
  | {status:'missing-quote' | 'instrument-unavailable' | 'unsupported-market'}
  | Extract<NewsPriceContext,{status:'no-history' | 'before-history'}>
  | {status:'available'; source:string; candles:ChartCandle[]; comparison:CloseComparison};

export function historicalTriggerQuote(event: EventRecord) {
  if (event.kind!=='rule') return null;
  const quote = event.evidence.quote as Partial<Quote> | undefined;
  const position = event.evidence.position as Partial<Position> | undefined;
  if (!quote || typeof quote.instrumentId!=='string' || !quote.instrumentId || typeof quote.asOf!=='string'
    || !Number.isFinite(Date.parse(quote.asOf)) || typeof quote.currency!=='string'
    || typeof quote.price!=='string' || !Number.isFinite(Number(quote.price)) || Number(quote.price)<=0
    || quote.quality==='demo' || (position?.instrumentId && position.instrumentId!==quote.instrumentId)) return null;
  return {instrumentId:quote.instrumentId,asOf:quote.asOf,price:quote.price,currency:quote.currency,
    source:typeof quote.source==='string' ? quote.source : undefined};
}
