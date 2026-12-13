import type { PositionView, Quote } from '../shared/contracts.ts';
import { dayMs, mainlandClosure, mainlandTime } from '../shared/mainland-session.ts';

export interface QuoteHealth {
  id: string;
  error?: string | null;
  status?: string;
  asOf?: string;
  checkedAt?: string;
}

export function cardQuoteStatus(quality: Quote['quality'] | undefined, health: QuoteHealth | undefined, pause: string | null, pendingFirstQuote = false) {
  if (quality === 'demo') return {label:'模拟报价', tone:'muted'} as const;
  if (health?.error && health.status !== 'history_error') return {label:quality ? '行情更新失败' : '行情读取失败', tone:'warning'} as const;
  if (health?.status === 'older_quote') return {label:'数据源返回旧报价', tone:'warning'} as const;
  if (health?.status === 'no_trade') return {label:'暂无新成交', tone:'muted'} as const;
  if (!quality && pendingFirstQuote) return {label:'读取首笔报价', tone:'muted'} as const;
  if (!quality) return {label:'暂无报价', tone:'muted'} as const;
  if (quality === 'stale') return pause ? {label:pause, tone:'muted'} as const : {label:'报价待更新', tone:'warning'} as const;
  return null;
}

const clock = (timeZone: string) => new Intl.DateTimeFormat('en-US', {
  timeZone, weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const newYork = clock('America/New_York');

function localTime(timestamp: number, format: Intl.DateTimeFormat) {
  const parts = Object.fromEntries(format.formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return {
    minute: Number(parts.hour) * 60 + Number(parts.minute),
    weekend: ['Sat', 'Sun'].includes(parts.weekday),
  };
}

function mainlandPause(observedAt: number, quoteAt: number) {
  const current = mainlandTime(observedAt);
  const previous = mainlandTime(quoteAt);
  const closure = mainlandClosure(current.day);
  if (!closure && current.day === previous.day && current.minute >= 11*60+30 && current.minute < 13*60 && previous.minute >= 11*60+25 && previous.minute <= 11*60+36) return '午间休市';
  // A Sina quote near the closing auction or final post-close publication is evidence
  // for that trading date. The stored timestamp is still shown as received.
  if (previous.minute < 14*60+57 || previous.minute >= 16*60) return null;
  if (closure || current.minute < 9*60+15) {
    let session = current.day - dayMs;
    while (mainlandClosure(session)) session -= dayMs;
    return previous.day === session ? closure ?? '开盘前' : null;
  }
  // Shanghai A shares and ETFs may still trade at a fixed price through 15:30.
  return current.day === previous.day && current.minute >= 15*60+30 ? '已收盘' : null;
}

export function scheduledQuotePause(position: PositionView, health: QuoteHealth | undefined, observedAt: number, pollSeconds: number) {
  const { instrument, quote } = position;
  if (!quote || quote.quality !== 'stale' || !health || health.asOf !== quote.asOf) return null;
  if (health.status !== 'history_error' && health.status !== 'history_pending' && (health.error || health.status)) return null;
  const checkedAt = Date.parse(health.checkedAt ?? '');
  const checkedAge = observedAt - checkedAt;
  const quoteAt = Date.parse(quote.asOf);
  if (!(checkedAge >= -60_000 && checkedAge <= 2 * pollSeconds * 1000) || !(quoteAt <= observedAt && quoteAt <= checkedAt)) return null;

  if (instrument.market === 'cn' && instrument.priceSource === 'sina' && /^(SSE|SZSE):/.test(instrument.symbol) && ['stock','etf','index'].includes(instrument.type)) return mainlandPause(observedAt,quoteAt);
  if (instrument.market === 'us' && ['stock', 'etf'].includes(instrument.type) && observedAt - quoteAt < 86_400_000) {
    const now = localTime(observedAt, newYork);
    if (now.weekend || now.minute < 570 || now.minute >= 960) return '常规交易时段外';
  }
  return null;
}
