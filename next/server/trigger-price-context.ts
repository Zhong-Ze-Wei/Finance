import type { Bar, EventRecord, Instrument } from '../shared/contracts.ts';
import { supportsNewsPriceContext } from '../shared/news-price-context.ts';
import { historicalTriggerQuote, type TriggerPriceContext } from '../shared/trigger-price-context.ts';
import { dailyBarsAroundTime } from './chart-history.ts';
import { AppError } from './domain.ts';
import { savedNewsPriceContext } from './news-price-context.ts';
import type { Store } from './store.ts';

export function triggerPriceContext(store: Store, eventId: string, now: Date, savedDaily: (instrument: Instrument)=>Bar[]): TriggerPriceContext {
  const event = store.get<EventRecord>('events',eventId);
  if (!event || event.kind!=='rule') throw new AppError('提醒触发记录不存在',404,'EVENT_NOT_FOUND');
  const quote = historicalTriggerQuote(event);
  if (!quote) return {status:'missing-quote'};
  const instrument = store.get<Instrument>('instruments',quote.instrumentId);
  if (!instrument || instrument.currency!==quote.currency) return {status:'instrument-unavailable'};
  if (!supportsNewsPriceContext(instrument)) return {status:'unsupported-market'};
  const bars = dailyBarsAroundTime(store,instrument.id,event.occurredAt,savedDaily(instrument));
  const context = savedNewsPriceContext(instrument,bars,event.occurredAt,now);
  if (context.status==='missing-publication') return {status:'missing-quote'};
  if (context.status!=='available') return context;
  const {currency,closeAtOrBefore,closeAfter} = context.comparison;
  return {...context,comparison:{currency,closeAtOrBefore,closeAfter}};
}
