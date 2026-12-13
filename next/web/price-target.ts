import { Decimal } from 'decimal.js';
import type { AlertBudget, Quote, Rule, RuleState } from '../shared/contracts.ts';
import type { PriceLevelCandidate, PriceLevelComparison } from '../shared/price-levels.ts';
import type { ChartPriceBasis } from '../shared/chart-price-basis.ts';
import { ruleStatus } from './rule-status.ts';

export type PriceAlertSeed = Pick<Rule, 'operator' | 'threshold'>;
export type RulePriceSeed = PriceAlertSeed & { session?: string; candidate?: PriceLevelCandidate; comparison?: PriceLevelComparison };

export function matchesReferencePrice(threshold: string, price: string | undefined): boolean {
  if (!threshold.trim() || !price) return false;
  try { return new Decimal(threshold).eq(price); }
  catch { return false; }
}

export function matchingPriceRules(rules: readonly Rule[], condition: Pick<Rule, 'positionId' | 'metric' | 'operator' | 'threshold'>) {
  if (condition.metric !== 'price') return [];
  return rules.filter(rule => rule.positionId === condition.positionId && rule.metric === 'price'
    && rule.operator === condition.operator && matchesReferencePrice(condition.threshold, rule.threshold));
}

/** Seed a draft from the exact close; never infer direction from an old quote. */
export function priceAlertFromClose(close: string, quote?: {price: string; quality: string} | null): PriceAlertSeed | null {
  if (!close.trim()) return null;
  try {
    const threshold = new Decimal(close);
    if (!threshold.isFinite() || threshold.lte(0) || threshold.gt('1e30') || threshold.decimalPlaces() > 18) return null;
    let operator: PriceAlertSeed['operator'] = 'below';
    if (quote?.quality === 'fresh') {
      try {
        const current = new Decimal(quote.price);
        if (current.isFinite() && current.gt(0) && threshold.gt(current)) operator = 'above';
      } catch { /* The historical close is still usable without a comparison quote. */ }
    }
    return {threshold:threshold.toFixed(),operator};
  } catch { return null; }
}

export function fundChartReminderPrice(close: string, basis: ChartPriceBasis) {
  if (basis.status==='unavailable') return null;
  if (basis.status==='same') return priceAlertFromClose(close)?.threshold ?? null;
  try {
    return priceAlertFromClose(new Decimal(close).div(basis.ratio).toDecimalPlaces(3).toFixed())?.threshold ?? null;
  } catch { return null; }
}

export function fundChartReference(quote: Quote | null | undefined, basis: ChartPriceBasis | null): PriceLevelComparison | undefined {
  if (quote?.quality==='fresh') return {kind:'quote',price:quote.price,observedAt:quote.asOf};
  if (basis?.status==='same' || basis?.status==='adjusted') return basis.comparison;
}

export function directionAtReference(threshold: string, reference: PriceLevelComparison | undefined): Rule['operator'] | undefined {
  if (!priceAlertFromClose(threshold) || !reference || !priceAlertFromClose(reference.price)) return;
  const direction = new Decimal(threshold).cmp(reference.price);
  if (direction) return direction > 0 ? 'above' : 'below';
}

/** Current-price comparison only; eligibility, cooldown and delivery remain server decisions. */
export function priceConditionMatched(price: string | undefined, rule: Pick<Rule, 'metric' | 'operator' | 'threshold'>): boolean | null {
  if (rule.metric !== 'price' || !price?.trim() || !rule.threshold.trim()) return null;
  try {
    const current = new Decimal(price), threshold = new Decimal(rule.threshold);
    if (!current.isFinite() || !threshold.isFinite() || current.lte(0) || threshold.lt(0)) return null;
    return rule.operator === 'above' ? current.gte(threshold) : current.lte(threshold);
  } catch { return null; }
}

function priceTargetChange(price: string | undefined, threshold: string) {
  try {
    if (!price?.trim() || !threshold.trim()) return null;
    const current = new Decimal(price), target = new Decimal(threshold);
    if (!current.isFinite() || !target.isFinite() || current.lte(0) || target.lte(0)) return null;
    return target.minus(current).div(current).mul(100);
  } catch { return null; }
}

function percentDistance(amount: Decimal) {
  return amount.gt(0) && amount.lt('.01') ? '<0.01%' : `${amount.toFixed(2)}%`;
}

/** Distance is descriptive and uses the quoted price as its denominator. */
export function priceTargetDistance(price: string | undefined, threshold: string, basis = '现价') {
  const change = priceTargetChange(price,threshold);
  if (!change) return null;
  if (change.isZero()) return basis==='现价' ? '与目标价相同' : `${basis}与目标价相同`;
  return `目标${change.isPositive() ? '高于' : '低于'}${basis} ${percentDistance(change.abs())}`;
}

export function nearestMonitoredPriceTarget(rules: readonly Rule[], states: ReadonlyMap<string, RuleState>, quote: Quote | null,
  budget?: AlertBudget, market?: Parameters<typeof ruleStatus>[4]) {
  if (quote?.quality!=='fresh' || market?.quotePause) return null;
  let nearest: { rule:Rule; matched:boolean; distance:Decimal } | undefined;
  for (const rule of rules) {
    if (rule.metric!=='price' || ruleStatus(rule,states.get(rule.id),budget,quote.quality,market).kind!=='monitoring') continue;
    const change = priceTargetChange(quote.price,rule.threshold);
    if (!change) continue;
    const matched = rule.operator==='above' ? change.lte(0) : change.gte(0);
    const distance = change.abs();
    if (!nearest || (!matched && nearest.matched) || (matched===nearest.matched && distance.lt(nearest.distance))) {
      nearest = {rule,matched,distance};
    }
  }
  return nearest ? {...nearest,distance:percentDistance(nearest.distance)} : null;
}

/** Keep distant targets honest without crushing the visible price series. */
export function targetPlacement(value: number, min: number, max: number) {
  if (![value, min, max].every(Number.isFinite) || value <= 0 || max <= min) return null;
  return { value: Math.max(min, Math.min(max, value)), outside: value > max ? 'above' : value < min ? 'below' : null } as const;
}

/** A zero or non-finite threshold can still be listed, but cannot anchor a price chart. */
export function isChartPriceTarget(rule: Pick<Rule, 'metric' | 'threshold'>): boolean {
  const threshold = Number(rule.threshold);
  return rule.metric === 'price' && Number.isFinite(threshold) && threshold > 0;
}
