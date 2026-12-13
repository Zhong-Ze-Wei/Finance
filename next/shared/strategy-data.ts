import type { Instrument } from './contracts.ts';
import { dayMs, mainlandCalendarRange, mainlandClosure } from './mainland-session.ts';

export type StrategyCalendar = 'utc-daily' | 'mainland' | 'observed';
export type StrategySignal = { side: 'buy' | 'sell'; signalDay: string };
export type SkippedStrategySignal = StrategySignal & { expectedFillDay: string };
export type StrategyGap = { after: string; before: string; from: string; to: string; missingDays: number };
export type StrategyFundAction =
  | { kind: 'split'; day: string; ratio: string; source: 'issuer' | 'ohlc'; sourceUrl?: string; suspended?: true }
  | { kind: 'dividend'; day: string; payDay: string; cashPerUnit: string };
export interface StrategyFundCoverage {
  status: 'available' | 'partial' | 'unsupported' | 'unavailable';
  sourceUrl: string | null;
  actions: StrategyFundAction[];
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function strategyCalendar(instrument: Instrument): StrategyCalendar {
  if (instrument.market === 'crypto') return 'utc-daily';
  return instrument.market === 'cn' && /^(SSE|SZSE):/.test(instrument.symbol) ? 'mainland' : 'observed';
}

export function strategyCalendarCovers(calendar: StrategyCalendar, from: string, to: string) {
  return calendar === 'utc-daily' || (calendar === 'mainland' && from >= mainlandCalendarRange.from && to <= mainlandCalendarRange.to);
}

export function strategyGap(calendar: StrategyCalendar, after: string, before: string, suspended?: Set<string>): StrategyGap | null {
  if (calendar === 'observed') return null;
  const first = Date.parse(after) + dayMs;
  const last = Date.parse(before) - dayMs;
  if (first > last) return null;
  if (calendar === 'utc-daily') return { after, before, from: isoDay(first), to: isoDay(last), missingDays: (last - first) / dayMs + 1 };
  let from = '', to = '', missingDays = 0;
  for (let day = Math.max(Date.parse(mainlandCalendarRange.from), first); day <= Math.min(Date.parse(mainlandCalendarRange.to), last); day += dayMs) {
    if (mainlandClosure(day)) continue;
    const date = isoDay(day);
    if (suspended?.has(date)) continue;
    to = date;
    from ||= to;
    missingDays++;
  }
  return missingDays ? { after, before, from, to, missingDays } : null;
}

export function strategyRangeClipped(calendar: StrategyCalendar, firstExcluded: number, lastExcluded: number, suspended?: Set<string>) {
  if (firstExcluded > lastExcluded) return false;
  if (calendar !== 'mainland' || firstExcluded < Date.parse(mainlandCalendarRange.from) || lastExcluded > Date.parse(mainlandCalendarRange.to)) return true;
  for (let day = firstExcluded; day <= lastExcluded; day += dayMs) {
    if (!mainlandClosure(day) && !suspended?.has(isoDay(day))) return true;
  }
  return false;
}
