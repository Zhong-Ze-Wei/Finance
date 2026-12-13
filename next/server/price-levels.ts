import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type { Bar, Instrument, Quote, Rule } from '../shared/contracts.ts';
import { dayMs, mainlandTime } from '../shared/mainland-session.ts';
import type { PriceLevelComparison, PriceLevelOrigin } from '../shared/price-levels.ts';
import { strategyCalendar, strategyCalendarCovers, strategyRangeClipped, type StrategyFundAction } from '../shared/strategy-data.ts';
import { AppError } from './domain.ts';

const isoDay = (date: number) => new Date(date).toISOString().slice(0, 10);
const dayOf = (bar: Bar) => bar.sessionDate || bar.time.slice(0, 10);
const weekMs = 7 * dayMs;

export function priceLevelWindow(instrument: Instrument, now: Date) {
  const today = instrument.market === 'cn' ? mainlandTime(now.getTime()).day : Date.parse(isoDay(now.getTime()));
  const weekday = (new Date(today).getUTCDay() + 6) % 7;
  const end = today - weekday * dayMs;
  return { today: isoDay(today), from: isoDay(end - 52 * weekMs), to: isoDay(end - dayMs) };
}

export function historicalPriceLevels(instrument: Instrument, bars: Bar[], now: Date, quote?: Quote, actions: StrategyFundAction[] = []) {
  const window = priceLevelWindow(instrument, now);
  const calendar = strategyCalendar(instrument);
  const source = instrument.market === 'cn' ? 'sina' : 'okx';
  const splits = actions.filter((action): action is Extract<StrategyFundAction,{kind:'split'}> => action.kind === 'split' && action.day <= window.today);
  const suspended = new Set(splits.filter(item => item.suspended).map(item => item.day));
  const ordered = [...new Map(bars.filter(bar=>bar.time <= now.toISOString()).map(bar=>[dayOf(bar),bar])).entries()]
    .sort(([a],[b])=>a.localeCompare(b));
  const factor = (day: string) => splits.reduce((scale, action) => day < action.day ? scale.mul(action.ratio) : scale, new Decimal(1));
  const end = Date.parse(window.to) + dayMs;
  const usable = new Map<string,PriceLevelOrigin>();
  const covered: Array<{weeks: PriceLevelOrigin['weeks']; points: PriceLevelOrigin[]}> = [];
  for (const weeks of [52,26,13] as const) {
    const from = isoDay(end - weeks * weekMs);
    if (!strategyCalendarCovers(calendar, from, window.to)) continue;
    const selected = ordered.filter(([day]) => day >= from && day <= window.to);
    if (selected.length < 2) continue;
    let cursor = Date.parse(from);
    let high: PriceLevelOrigin | undefined, low: PriceLevelOrigin | undefined;
    for (const [day,bar] of selected) {
      const date = Date.parse(day);
      if (strategyRangeClipped(calendar, cursor, date - dayMs, suspended)) { high=low=undefined; break; }
      cursor = date + dayMs;
      const scale = factor(day);
      const field = { weeks, from, to:window.to, observedDay:day, source, basis:instrument.market==='cn'?'split-adjusted':'quoted' } as const;
      const h = new Decimal(bar.high).div(scale).toDecimalPlaces(18);
      const l = new Decimal(bar.low).div(scale).toDecimalPlaces(18);
      if (!(l.gt(0) && h.gte(l) && h.lte('1e30'))) { high=low=undefined; break; }
      if (!high || h.gte(high.price)) high = { ...field, kind:'high', price:h.toFixed() };
      if (!low || l.lte(low.price)) low = { ...field, kind:'low', price:l.toFixed() };
    }
    if (!high || !low || strategyRangeClipped(calendar,cursor,end-dayMs,suspended)) continue;
    const points: PriceLevelOrigin[] = [];
    for (const candidate of [high,low]) {
      const price = instrument.market === 'cn' ? new Decimal(candidate.price).toDecimalPlaces(3).toFixed() : candidate.price;
      if (Number(price) <= 0 || points.some(point=>point.price===price)) continue;
      const point = {...candidate,price};
      points.push(point);
      if (!usable.has(price)) usable.set(price, point);
    }
    if (points.length) covered.push({weeks,points});
  }
  const latest = ordered.at(-1);
  const quoteTime = quote && Date.parse(quote.asOf);
  const quoteDay = instrument.market === 'cn' && quoteTime !== undefined && Number.isFinite(quoteTime)
    ? mainlandTime(quoteTime).date : null;
  const hasCurrentQuote = quote?.quality === 'fresh' && quote.instrumentId === instrument.id && quote.currency === instrument.currency
    && quoteTime !== undefined && Number.isFinite(quoteTime) && quoteTime <= now.getTime()
    && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0 && splits.every(action=>quoteDay && action.day<=quoteDay);
  const reference: PriceLevelComparison | undefined = hasCurrentQuote
    ? {price:quote.price, observedAt:quote.asOf, kind:'quote'}
    : latest && {price:new Decimal(latest[1].close).div(factor(latest[0])).toFixed(), observedAt:latest[0], kind:'close'};
  const comparison = reference ? new Decimal(reference.price) : null;
  const withDirection = (origin: PriceLevelOrigin) => ({
    ...origin,
    operator: comparison && comparison.isFinite() && !comparison.eq(origin.price)
      ? comparison.lt(origin.price) ? 'above' as const : 'below' as const
      : origin.kind==='high' ? 'above' as const : 'below' as const,
  });
  const distance = (origin: PriceLevelOrigin) => comparison?.isFinite() ? comparison.minus(origin.price).abs() : new Decimal(0);
  const ranked = [...usable.values()].map(withDirection).sort((a,b)=>distance(a).cmp(distance(b)));
  const above = ranked.find(item=>item.operator==='above'), below = ranked.find(item=>item.operator==='below');
  const chosen = new Set([below,above].filter(item=>item!==undefined));
  for (const item of ranked) if (chosen.size<3) chosen.add(item);
  return { levels:[...chosen], windows:covered.map(({weeks,points})=>({weeks,levels:points.map(withDirection)})), comparison:reference };
}

export function createPriceLevelTokens(now: () => Date) {
  const secret = randomBytes(32);
  const sign = (value: string) => createHmac('sha256',secret).update(value).digest('base64url');
  return {
    issue(positionId: string, instrumentId: string, origin: PriceLevelOrigin) {
      const payload = Buffer.from(JSON.stringify({positionId,instrumentId,origin,expires:now().getTime()+60*60_000})).toString('base64url');
      return `${payload}.${sign(payload)}`;
    },
    verify(token: unknown, rule: Pick<Rule,'positionId'|'metric'|'threshold'>, instrumentId: string): PriceLevelOrigin {
      if (typeof token!=='string' || !/^[\w-]{10,1800}\.[\w-]{43}$/.test(token)) throw new AppError('参考价位凭据无效');
      const [payload,signature] = token.split('.');
      if (!timingSafeEqual(Buffer.from(sign(payload)),Buffer.from(signature))) throw new AppError('参考价位已失效，请重新读取。',409,'PRICE_LEVEL_EXPIRED');
      const saved = JSON.parse(Buffer.from(payload,'base64url').toString()) as {positionId:string;instrumentId:string;origin:PriceLevelOrigin;expires:number};
      if (saved.expires <= now().getTime()) throw new AppError('参考价位已失效，请重新读取。',409,'PRICE_LEVEL_EXPIRED');
      if (saved.positionId!==rule.positionId || saved.instrumentId!==instrumentId || rule.metric!=='price' || saved.origin.price !== rule.threshold) {
        throw new AppError('参考价位与提醒条件不匹配');
      }
      return saved.origin;
    },
  };
}
