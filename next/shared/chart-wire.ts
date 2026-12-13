import type { Bar } from './contracts.ts';

export type ChartCandle = [time: string, open: string, high: string, low: string, close: string, sessionDate?: string];

export function packChartCandles(bars: Bar[]): ChartCandle[] {
  return bars.map(({time, open, high, low, close, sessionDate}) => sessionDate
    ? [time, open, high, low, close, sessionDate]
    : [time, open, high, low, close]);
}

export function unpackChartCandles(candles: ChartCandle[]): Bar[] {
  return candles.map(([time, open, high, low, close, sessionDate]) => ({
    time, open, high, low, close, ...(sessionDate && {sessionDate}),
  }));
}
