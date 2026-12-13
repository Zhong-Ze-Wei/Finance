import type { Bar, Instrument } from '../shared/contracts.ts';
import { packChartCandles } from '../shared/chart-wire.ts';
import type { NewsPriceContext, PublicationPriceComparison } from '../shared/news-price-context.ts';

export const dailySessionDate = (bar: Bar) => bar.sessionDate ?? bar.time.slice(0, 10);
export const dailyPriceSource = (instrument: Instrument) =>
  ({ okx: 'OKX', sina: '新浪行情', yahoo: 'Yahoo Finance', demo: '演示行情' })[instrument.priceSource];

export function newsPriceWindow(bars: Bar[], publishedAt: string | null, observedAt: Date) {
  if (!publishedAt) return { status: 'missing-publication' } as const;
  const published = Date.parse(publishedAt);
  const observed = observedAt.getTime();
  if (!Number.isFinite(published) || published > observed) return { status: 'missing-publication' } as const;

  // Provider time is the actual closing instant. sessionDate is only a label.
  const closed = bars.filter(bar => {
    const time = Date.parse(bar.time);
    return Number.isFinite(time) && time <= observed;
  });
  if (!closed.length) return { status: 'no-history' } as const;
  const next = closed.findIndex(bar => Date.parse(bar.time) > published);
  if (next === 0) return { status: 'before-history', earliest: dailySessionDate(closed[0]) } as const;
  const boundary = next === -1 ? closed.length : next;
  const count = 5;
  return {
    status: 'available',
    publishedAt,
    bars: closed.slice(Math.max(0, boundary - count), boundary + count),
    before: closed[boundary - 1],
    after: closed[boundary],
  } as const;
}

const closeEvidence = (bar: Bar) => ({ session: dailySessionDate(bar), time: bar.time, close: bar.close });
export function publicationPriceComparison(window: Extract<ReturnType<typeof newsPriceWindow>, {status:'available'}>, currency: string): PublicationPriceComparison {
  return { publishedAt: window.publishedAt, currency, closeAtOrBefore: closeEvidence(window.before),
    closeAfter: window.after ? closeEvidence(window.after) : null };
}

export function savedNewsPriceContext(instrument: Instrument, bars: Bar[], publishedAt: string | null, observedAt: Date): NewsPriceContext {
  const window = newsPriceWindow(bars, publishedAt, observedAt);
  if (window.status !== 'available') return window;
  return {
    status: 'available', source: dailyPriceSource(instrument),
    candles: packChartCandles(window.bars), comparison:publicationPriceComparison(window,instrument.currency),
  };
}
