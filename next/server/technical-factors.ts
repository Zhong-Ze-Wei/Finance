import { Decimal } from 'decimal.js';
import type { Bar } from '../shared/contracts.ts';

/** Zero inside the channel; signed distance beyond the nearest outer edge. */
export function liveVegasDeviation(price:string,vegas:{lower:string;upper:string}|null):string|null {
 if(!vegas)return null;
 try {
  const current=new Decimal(price),lower=new Decimal(vegas.lower),upper=new Decimal(vegas.upper);
  if(!current.isFinite()||!lower.isFinite()||!upper.isFinite()||current.lte(0)||lower.lte(0)||upper.lt(lower))return null;
  const boundary=current.gt(upper)?upper:current.lt(lower)?lower:null;
  return boundary?current.div(boundary).minus(1).mul(100).toFixed():'0';
 }catch{return null;}
}

type TechnicalSnapshot = {
  version: string; asOf: string | null; ema12: string | null; ema144: string | null;
  ema169: string | null; atr14: string | null; atrPercent: string | null;
  vegas: { lower: string; upper: string; distanceFromEma144Percent: string } | null;
};

function emptySnapshot(asOf: string | null): TechnicalSnapshot {
  return { version: 'closed-technical-v1', asOf, ema12: null, ema144: null, ema169: null,
    atr14: null, atrPercent: null, vegas: null };
}

/** Consume closed bars in order, with SMA-seeded EMA and Wilder ATR. */
export function createTechnicalAccumulator() {
  const windows = [12, 144, 169].map(period => ({
    period, alpha: new Decimal(2).div(period + 1), value: new Decimal(0),
  }));
  let invalid = false, count = 0, lastTime = -Infinity;
  let previousClose: Decimal | undefined;
  let atr = new Decimal(0);

  function push(bar: Bar) {
    if (invalid) return;
    try {
      const time = Date.parse(bar.time);
      const [open, high, low, close] = [bar.open, bar.high, bar.low, bar.close].map(value => new Decimal(value));
      if (!Number.isFinite(time) || time <= lastTime || [open, high, low, close].some(value => !value.isFinite() || value.lte(0))
        || high.lt(Decimal.max(open, close, low)) || low.gt(Decimal.min(open, close))) {
        invalid = true;
        return;
      }
      count++;
      lastTime = time;
      for (const window of windows) {
        window.value = count <= window.period ? window.value.plus(close) : window.value.plus(close.minus(window.value).mul(window.alpha));
        if (count === window.period) window.value = window.value.div(window.period);
      }
      if (previousClose) {
        const tr = Decimal.max(high.minus(low), high.minus(previousClose).abs(), low.minus(previousClose).abs());
        atr = count <= 15 ? atr.plus(tr.div(14)) : atr.mul(13).plus(tr).div(14);
      }
      previousClose = close;
    } catch {
      invalid = true;
    }
  }

  function snapshot(asOf: string | null): TechnicalSnapshot {
    if (invalid || !previousClose) return emptySnapshot(null);
    const [ema12, ema144, ema169] = windows.map(window => count >= window.period ? window.value.toFixed() : null);
    return {
      ...emptySnapshot(asOf), ema12, ema144, ema169,
      atr14: count >= 15 ? atr.toFixed() : null,
      atrPercent: count >= 15 ? atr.div(previousClose).mul(100).toFixed() : null,
      vegas: ema144 && ema169 ? {
        lower: Decimal.min(ema144, ema169).toFixed(),
        upper: Decimal.max(ema144, ema169).toFixed(),
        distanceFromEma144Percent: previousClose.div(ema144).minus(1).mul(100).toFixed(),
      } : null,
    };
  }

  return { push, snapshot };
}

export function technicalFactors(bars: Bar[]): TechnicalSnapshot {
  const accumulator = createTechnicalAccumulator();
  for (const bar of bars) accumulator.push(bar);
  return accumulator.snapshot(bars.at(-1)?.time ?? null);
}
