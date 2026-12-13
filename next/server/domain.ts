import { technicalFactors, liveVegasDeviation } from './technical-factors.ts';
import { comparisonSymbol, automaticRuleName, needsHolding, ruleDisplayName, thresholdLimits } from '../shared/rule-presentation.ts';
import { Decimal } from 'decimal.js';
import { createHash, randomUUID } from 'node:crypto';
import { priceLevelLabel } from '../shared/price-levels.ts';
import { hasOpenHolding, parseHoldingTotalCost, valueHolding } from '../shared/holding.ts';
import type { AppSettings, Bar, EventRecord, Instrument, Position, PositionView, Quote, Rule, RuleEvaluationReceipt, RuleState, StoreLike } from '../shared/contracts.ts';

Decimal.set({ precision: 40 });
export class AppError extends Error {
  status: number; code: string;
  constructor(message: string, status = 400, code = 'INVALID_INPUT') { super(message); this.status = status; this.code = code; }
}
export function decimal(value: unknown, name: string, options: { positive?: boolean; nonnegative?: boolean } = {}): string {
  if (!['string', 'number'].includes(typeof value) || !/^-?\d+(\.\d+)?$/.test(String(value))) throw new AppError(`${name}必须是有效数字`);
  const result = new Decimal(String(value));
  if (!result.isFinite() || result.abs().gt('1e30') || result.decimalPlaces() > 18 || (options.positive && !result.gt(0)) || (options.nonnegative && result.lt(0))) throw new AppError(`${name}超出有效范围`);
  return result.toFixed();
}
export function textField(value: unknown, name: string, max = 500, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) throw new AppError(`${name}不能为空且长度不能超过 ${max}`);
  return value.trim();
}
export function positionView(position: Position, instrument: Instrument, quote?: Quote | null): PositionView {
  const applicableQuote = quote?.currency === instrument.currency ? quote : null;
  const valuation = position.holdingEnabled === false
    ? {costValue:null,marketValue:null,profit:null,profitPercent:null}
    : valueHolding(position,applicableQuote?.price);
  return {...position,instrument,quote:applicableQuote,...valuation};
}
export function newRuleState(rule: Rule, position: Position): RuleState {
  const exactCost = position.holdingSummary?.carryingCost ?? position.manualTotalCost;
  const holding = needsHolding(rule.metric)
    ? [position.holdingEnabled !== false, position.quantity, position.averageCostKnown===false ? null : position.averageCost, position.direction, ...(exactCost!==undefined ? [exactCost] : [])] : [];
  const observationKey = JSON.stringify([position.id, position.instrumentId, rule.metric, ...holding]);
  return { id: rule.id, ruleVersion: rule.version, positionVersion: position.version, observationKey, conditionKey: JSON.stringify([observationKey, rule.operator, new Decimal(rule.threshold).toFixed(), ...(rule.mode === 'step' ? ['step', rule.stepSize] : [])]), previousValue: null, previousMatched: null, lastObservedAt: null, lastTriggeredAt: null, peakPrice: null, peakProfit: null, fired: false, sequence: 0 };
}
/** Metadata edits never re-arm a completed rule or erase its cooldown. Legacy
 * states adopt the current basis when versions still match; otherwise only the
 * unknown observation baseline is cleared, keeping notification history. */
export function reconcileRuleState(rule: Rule, position: Position, old?: RuleState): RuleState {
  const fresh = newRuleState(rule, position);
  if (!old || old.id !== rule.id) return fresh;
  const legacyMatches = old.ruleVersion === rule.version && old.positionVersion === position.version;
  const sameObservation = old.observationKey ? old.observationKey === fresh.observationKey : legacyMatches;
  const sameCondition = sameObservation && (old.conditionKey ? old.conditionKey === fresh.conditionKey : legacyMatches);
  let lastObservedAt = old.lastObservedAt;
  if (!sameObservation && old.observationKey) {
    // A quote timestamp is only a watermark for the instrument it came from.
    try {
      const observation: unknown = JSON.parse(old.observationKey);
      if (Array.isArray(observation) && typeof observation[1]==='string' && observation[1]!==position.instrumentId) lastObservedAt=null;
    } catch { /* Retain the legacy watermark if its source is unknown. */ }
  }
  return { ...old, ruleVersion: rule.version, positionVersion: position.version, observationKey: fresh.observationKey, conditionKey: fresh.conditionKey,
    lastObservedAt,
    ...(!sameObservation ? { peakPrice: null, peakProfit: null } : {}),
    ...(!sameCondition ? { previousValue: null, previousMatched: null, stepAnchor: null, evaluation: undefined } : {}) };
}
/** Explicit re-arm starts a new observation while retaining sequence and the
 * last consumed quote, so the same quote cannot produce a second event. */
export function rearmRuleState(rule: Rule, position: Position, old?: RuleState): RuleState {
  return { ...newRuleState(rule, position), sequence: old?.sequence ?? 0, lastObservedAt: old?.lastObservedAt ?? null };
}
export function createRsiAccumulator() {
  let previous: Decimal | undefined;
  let changes = 0, gain = new Decimal(0), loss = new Decimal(0);

  function push(price: string | Decimal) {
    const close = new Decimal(price);
    if (previous) {
      const diff = close.minus(previous);
      const increase = Decimal.max(diff, 0), decrease = Decimal.max(diff.negated(), 0);
      changes++;
      gain = changes <= 14 ? gain.plus(increase.div(14)) : gain.mul(13).plus(increase).div(14);
      loss = changes <= 14 ? loss.plus(decrease.div(14)) : loss.mul(13).plus(decrease).div(14);
    }
    previous = close;
  }

  function value(): string | null {
    if (changes < 14) return null;
    if (loss.eq(0)) return gain.eq(0) ? '50' : '100';
    return new Decimal(100).minus(new Decimal(100).div(new Decimal(1).plus(gain.div(loss)))).toFixed();
  }

  return { push, value };
}

export function movingAverageDeviation(bars: Bar[], period = 20): string | null {
  if (bars.length < period) return null;
  const closes = bars.slice(-period).map(bar => new Decimal(bar.close));
  const sma = closes.reduce((sum, close) => sum.plus(close), new Decimal(0)).div(period);
  return sma.gt(0) ? closes.at(-1)!.div(sma).minus(1).mul(100).toFixed() : null;
}

export function factorValues(bars: Bar[]) {
  const rsi = createRsiAccumulator();
  for (const bar of bars) rsi.push(bar.close);
  return { rsi: rsi.value(), maDeviation: movingAverageDeviation(bars) };
}
function quoteChange(value:string|undefined,absolute=false):string|null {
  if(value===undefined||value.trim()==='')return null;
  try {const number=new Decimal(value);return number.isFinite()?(absolute?number.abs():number).toFixed():null;} catch{return null;}
}
export const movingAveragePeriods: Partial<Record<Rule['metric'],number>> = {
  maDeviation:20, ma50Deviation:50, ma200Deviation:200,
};
export function metricUsesHistory(metric: Rule['metric']): boolean {
  return metric === 'rsi' || movingAveragePeriods[metric] !== undefined || usesTechnicalFactors(metric);
}

export function usesTechnicalFactors(metric: Rule['metric']): boolean {
  return metric === 'ema12Deviation' || metric === 'ema144Deviation' || metric === 'atrPercent' || metric === 'vegasDeviation';
}

export function evaluateRule(rule: Rule, position: PositionView, quote: Quote, oldState: RuleState | undefined, now = new Date(), bars: Bar[] = [], factors?: { closedBars?: Bar[]; technical?: ReturnType<typeof technicalFactors>; rsi?: string | null }): { state: RuleState; event: EventRecord | null; reason: string } {
  const state = reconcileRuleState(rule, position, oldState);
  if (!rule.enabled || quote.quality === 'stale') return { state, event: null, reason: 'disabled_or_stale' };
  if (needsHolding(rule.metric)) {
    if (!hasOpenHolding(position)) return { state, event: null, reason: 'holding_required' };
    if (position.averageCostKnown===false) return { state, event: null, reason: 'cost_required' };
  }
  const quoteTime = Date.parse(quote.asOf);
  if (quote.currency !== position.instrument.currency || !Number.isFinite(quoteTime) || quoteTime > now.getTime() + 60_000) return { state, event: null, reason: 'invalid_quote' };
  if (state.lastObservedAt && quoteTime <= Date.parse(state.lastObservedAt)) return { state, event: null, reason: 'duplicate_or_out_of_order' };
  state.peakPrice = Decimal.max(state.peakPrice ?? quote.price, quote.price).toFixed();
  if (position.profit !== null) state.peakProfit = Decimal.max(state.peakProfit ?? position.profit, position.profit).toFixed();
  const closedBars = metricUsesHistory(rule.metric) ? factors?.closedBars ?? bars.filter(bar => bar.time <= quote.asOf) : [];
  const cachedRsi = rule.metric === 'rsi' ? factors?.rsi : undefined;
  const rsi = rule.metric !== 'rsi' ? null : cachedRsi !== undefined ? cachedRsi : factorValues(closedBars).rsi;
  const technical = usesTechnicalFactors(rule.metric) ? factors?.technical ?? technicalFactors(closedBars) : null;
  const period = movingAveragePeriods[rule.metric];
  const deviation = period ? movingAverageDeviation(closedBars,period) : null;
  const values: Record<Rule['metric'], string | null> = {
    vegasDeviation:liveVegasDeviation(quote.price,technical?.vegas??null),
    changePercent: quoteChange(quote.changePercent), absoluteChangePercent: quoteChange(quote.changePercent,true),
    price: quote.price, profit: position.profit, profitPercent: position.profitPercent,
    drawdownPercent: new Decimal(1).minus(new Decimal(quote.price).div(state.peakPrice)).mul(100).toFixed(),
    profitDrawdownPercent: state.peakProfit && new Decimal(state.peakProfit).gt(0) && position.profit !== null ? new Decimal(state.peakProfit).minus(position.profit).div(state.peakProfit).mul(100).toFixed() : null,
    rsi, maDeviation:deviation, ma50Deviation:deviation, ma200Deviation:deviation,
    ema12Deviation:technical?.ema12 ? new Decimal(closedBars.at(-1)!.close).div(technical.ema12).minus(1).mul(100).toFixed() : null,
    ema144Deviation:technical?.ema144 ? new Decimal(closedBars.at(-1)!.close).div(technical.ema144).minus(1).mul(100).toFixed():null, atrPercent:technical?.atrPercent??null,
  };
  const value = values[rule.metric];
  if (value === null || value === undefined) return { state, event: null, reason: 'insufficient_data' };
  const matched = rule.metric==='vegasDeviation' ? (rule.operator==='above'?new Decimal(value).gt(rule.threshold):new Decimal(value).lt(rule.threshold)) : rule.operator === 'above' ? new Decimal(value).gte(rule.threshold) : new Decimal(value).lte(rule.threshold);
  const initial = state.previousMatched === null;
  let transitioned = matched && (initial ? rule.initialTrigger : !state.previousMatched);
  if (rule.mode === 'step') {
    if (rule.metric !== 'price' || !rule.stepSize || !new Decimal(rule.stepSize).gt(0)) return {state,event:null,reason:'invalid_step'};
    // The anchor moves only on a delivered signal candidate, or on the explicit
    // first-observation baseline. Leaving the condition does not reset it.
    if (state.stepAnchor == null && initial && !rule.initialTrigger) state.stepAnchor = new Decimal(value).toFixed();
    transitioned = matched && (initial ? rule.initialTrigger : state.stepAnchor == null || new Decimal(value).minus(state.stepAnchor).abs().gte(rule.stepSize));
  }
  const cooldownUntil = state.lastTriggeredAt ? Date.parse(state.lastTriggeredAt) + rule.cooldownMinutes * 60_000 : NaN;
  const cooling = now.getTime() < cooldownUntil;
  const previousValue = state.previousValue;
  state.previousValue = value; state.previousMatched = matched; state.lastObservedAt = quote.asOf;
  const evaluatedAt = now.toISOString();
  function remember(outcome: RuleEvaluationReceipt['outcome']) {
    state.evaluation = {at:evaluatedAt,outcome,...(outcome==='cooldown' ? {cooldownUntil:new Date(cooldownUntil).toISOString()} : {})};
  }
  if (!transitioned) {
    remember(rule.mode==='once' && state.fired ? 'completed' : !matched ? 'outside' : rule.mode==='step' ? 'step_pending' : initial ? 'initial_inside' : 'waiting_reset');
    return { state, event: null, reason: initial ? 'initialized' : 'not_crossed' };
  }
  if (rule.mode === 'once' && state.fired) { remember('completed'); return { state, event: null, reason: 'once_completed' }; }
  if (cooling) { remember('cooldown'); return { state, event: null, reason: 'cooldown' }; }
  if (rule.mode === 'step') state.stepAnchor = new Decimal(value).toFixed();
  state.sequence++; state.fired = true; state.lastTriggeredAt = evaluatedAt; remember('triggered');
  const metricLabels: Record<Rule['metric'], string> = { vegasDeviation:'实时价格偏离Vegas通道',price: '价格', profit: '浮盈亏', profitPercent: '浮盈亏比例', drawdownPercent: '观察期价格回撤', profitDrawdownPercent: '本持仓阶段利润回吐', rsi: 'RSI(14)', maDeviation: '相对20日均线偏离', ma50Deviation:'收盘偏离50日均线',ma200Deviation:'收盘偏离200日均线',ema12Deviation:'收盘偏离EMA12', ema144Deviation:'收盘相对EMA144偏离',changePercent:'行情涨跌幅',absoluteChangePercent:'行情涨跌幅绝对值',atrPercent:'ATR14占收盘价比例' };
  const label = metricLabels[rule.metric];
  const unit = ['price', 'profit'].includes(rule.metric) ? position.instrument.currency : rule.metric === 'rsi' ? '' : '%';
  const title = rule.nameMode === 'auto' ? automaticRuleName(rule, position.instrument.name, position.instrument.currency) : `${position.instrument.name} · ${ruleDisplayName(rule)}`;
  const holding = position.holdingEnabled === false ? '仅关注，尚未记录持仓数量与成本；不计算盈亏。'
    : position.averageCostKnown===false ? `持仓市值 ${position.marketValue ?? '未知'} ${position.instrument.currency}，均价待补。`
    : `持仓 ${position.quantity}，平均成本 ${position.averageCost} ${position.instrument.currency}，当前浮盈亏 ${position.profit ?? '未知'} ${position.instrument.currency}。`;
  const factorEvidence = technical ? {version:rule.metric==='vegasDeviation'?'live-vegas-v1':technical.version,basis:rule.metric==='vegasDeviation'?'live_quote_closed_daily_vegas':'closed_unadjusted_daily',...(rule.metric==='vegasDeviation'?{lower:technical.vegas?.lower,upper:technical.vegas?.upper,ema169:technical.ema169,quotePrice:quote.price}:{} ),asOf:technical.asOf,sessions:closedBars.length,emaSeed:'SMA',atrSmoothing:'Wilder',emaPeriod:rule.metric==='ema12Deviation'?12:144,atrPeriod:14,...(rule.metric==='ema12Deviation'?{ema12:technical.ema12}:{}),ema144:technical.ema144,atr14:technical.atr14,close:closedBars.at(-1)?.close,inputHash:createHash('sha256').update(JSON.stringify(closedBars.map(b=>[new Date(b.time).toISOString(),...([b.open,b.high,b.low,b.close].map(v=>new Decimal(v).toFixed()))]))).digest('hex')} : undefined;
  const changeNote = rule.metric==='vegasDeviation'?'通道基准：已收盘日线 EMA144/169；使用当前报价与最近外边界比较，通道内为0，等于阈值不触发。': ['changePercent','absoluteChangePercent'].includes(rule.metric) ? (position.instrument.market==='crypto'?'涨跌幅基准：行情源滚动24小时。':'涨跌幅基准：行情源上一交易日收盘。') : '';
  const origin = rule.priceLevel;
  const comparison = origin?.comparison;
  const originNote = origin
    ? `参考依据：${priceLevelLabel(origin)} · ${origin.observedDay}（${origin.source==='sina'?'新浪行情':'OKX'}）。\n观察区间：${origin.from} 至 ${origin.to}${origin.basis==='split-adjusted'?'，按当前份额折算':''}。\n${comparison ? `设置时的${comparison.kind==='quote'?'比较报价':'比较收盘价'}：${comparison.price} ${position.instrument.currency}（${comparison.observedAt}）。\n` : ''}` : '';
  const body = `${label}从 ${previousValue ?? '首次观察'} 变为 ${value}${unit}，达到${comparisonSymbol(rule)} ${rule.threshold}${unit}。\n${changeNote ? changeNote+'\n' : ''}${originNote}${holding}\n行情时间：${quote.asOf}；来源：${quote.source}。\n${position.thesis ? `观察理由：${position.thesis}\n` : ''}这是观察条件提醒，由你决定后续操作。`;
  return { state, reason: 'triggered', event: { id: `signal:${rule.id}:${rule.version}:${position.version}:${state.sequence}`, kind: 'rule', title, body, occurredAt: evaluatedAt, ruleId: rule.id, positionId: position.id, channelIds: rule.channelIds, evidence: { ...(['changePercent','absoluteChangePercent'].includes(rule.metric)?{changeBasis:position.instrument.market==='crypto'?'rolling_24h':'previous_session_close'}:{}), ...(factorEvidence?{factor:factorEvidence}:{}), rule: { ...rule }, quote: { ...quote }, position: { ...position }, previousValue, value, threshold: rule.threshold, peakPrice: state.peakPrice, peakProfit: state.peakProfit } } };
}
export const DEFAULT_SETTINGS: AppSettings = {
  pollSeconds: 300, staleAfterMinutes: 20, demoMode: false,
  ai: { enabled: false, protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '', timeoutMs: 30000, dailyLimit: 100 },
  news: { enabled: false, autoAnalyze: false, intervalMinutes: 60, maxItems: 10, doubleScore: false, feeds: [] },
  reportHour: 20, reportEnabled: false, reportChannelIds: [], timezone: 'Asia/Shanghai',
};
export function getSettings(store: StoreLike): AppSettings { return store.get<AppSettings>('settings', 'app') ?? structuredClone(DEFAULT_SETTINGS); }
export function saveSettings(store: StoreLike, settings: AppSettings) { store.put('settings', { ...settings, id: 'app' }); }
export function positionMetadata(input: Record<string, unknown>) {
  const dailyAlertLimit = input.dailyAlertLimit ?? 0;
  if (typeof dailyAlertLimit !== 'number' || !Number.isInteger(dailyAlertLimit) || dailyAlertLimit < 0 || dailyAlertLimit > 1000) throw new AppError('每日提醒上限必须是0至1000的整数');
  return {dailyAlertLimit,thesis:textField(input.thesis ?? '', '观察理由', 3000, true),account:textField(input.account ?? '我的账户', '账户', 80)};
}
export function createPosition(input: Record<string, unknown>, instrumentId: string, now = new Date()): Position {
  if (input.holdingEnabled !== undefined && typeof input.holdingEnabled !== 'boolean') throw new AppError('持仓开关必须为布尔值');
  if (input.averageCostKnown !== undefined && typeof input.averageCostKnown !== 'boolean') throw new AppError('均价状态必须为布尔值');
  const holdingEnabled = input.holdingEnabled !== false;
  const pendingCost = holdingEnabled && input.averageCostKnown===false;
  const quantity = holdingEnabled ? decimal(input.quantity, '数量', {positive:true}) : '0';
  const hasTotal = holdingEnabled && input.manualTotalCost!==undefined;
  if (pendingCost && hasTotal) throw new AppError('请确认已填写的总成本');
  const total = hasTotal ? parseHoldingTotalCost(quantity,decimal(input.manualTotalCost,'持仓总成本',{nonnegative:true})) : null;
  if (hasTotal && !total) throw new AppError('总成本换算出的均价超出有效范围');
  const averageCost = total?.averageCost ?? (holdingEnabled ? decimal(input.averageCost ?? (pendingCost?'0':undefined), '平均成本', {nonnegative:true}) : '0');
  if (pendingCost && averageCost!=='0') throw new AppError('请确认已填写的平均成本');
  const direction = input.direction ?? 'long';
  if (!['long', 'short'].includes(String(direction))) throw new AppError('持仓方向无效');
  return { id: randomUUID(), instrumentId, holdingEnabled, ...positionMetadata(input), quantity, averageCost,
    ...(total && {manualTotalCost:total.manualTotalCost}), ...(pendingCost && {averageCostKnown:false}),
    direction: direction as Position['direction'], version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() };
}
export function validateRuleForPosition(rule: Rule, position: Position) {
  if (position.holdingEnabled === false && ['profit', 'profitPercent', 'profitDrawdownPercent'].includes(rule.metric)) throw new AppError('此标的仅关注，请先填写真实持仓数量和平均成本后再设置盈亏提醒', 400, 'HOLDING_REQUIRED');
}
export function validateRule(input: Record<string, unknown>, previous?: Rule): Rule {
  const metric = String(input.metric ?? previous?.metric ?? 'price') as Rule['metric'];
  if (!['price', 'profit', 'profitPercent', 'drawdownPercent', 'profitDrawdownPercent', 'rsi', 'maDeviation','ma50Deviation','ma200Deviation','ema12Deviation','ema144Deviation','atrPercent','changePercent','absoluteChangePercent','vegasDeviation'].includes(metric)) throw new AppError('不支持的规则指标');
  const operator = String(input.operator ?? previous?.operator ?? 'below');
  const mode = String(input.mode ?? previous?.mode ?? 'cross');
  if (!['above', 'below'].includes(operator) || !['once', 'cross', 'step'].includes(mode)) throw new AppError('触发条件无效');
  if (mode === 'step' && metric !== 'price') throw new AppError('分步提醒仅支持价格指标');
  const stepSize = mode === 'step' ? decimal(input.stepSize ?? previous?.stepSize, '价格步长', {positive:true}) : undefined;
  const cooldownMinutes = Number(input.cooldownMinutes ?? previous?.cooldownMinutes ?? 240);
  if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 0 || cooldownMinutes > 525600) throw new AppError('冷却时间超出范围');
  const channelIds = input.channelIds ?? previous?.channelIds ?? [];
  if (!Array.isArray(channelIds) || channelIds.length > 20 || channelIds.some(x => typeof x !== 'string')) throw new AppError('通知渠道无效');
  for (const key of ['enabled', 'initialTrigger']) if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new AppError(`${key}必须为布尔值`);
  const threshold = decimal(input.threshold ?? previous?.threshold, '阈值');
  if (['price', 'drawdownPercent', 'profitDrawdownPercent', 'rsi','atrPercent','absoluteChangePercent'].includes(metric) && new Decimal(threshold).lt(0)) throw new AppError('此指标阈值不能为负数');
  const limits = thresholdLimits(metric,operator as Rule['operator']);
  if (limits.min !== undefined && new Decimal(threshold).lt(limits.min)) throw new AppError(`此指标阈值不能低于 ${limits.min}`);
  if (limits.max !== undefined && new Decimal(threshold).gt(limits.max)) throw new AppError(`此指标阈值不能超过 ${limits.max}`);
  const nameMode = input.nameMode ?? (input.name !== undefined ? 'custom' : previous?.nameMode);
  if (nameMode !== undefined && nameMode !== 'auto' && nameMode !== 'custom') throw new AppError('规则命名方式无效');
  const positionId = textField(input.positionId ?? previous?.positionId, '持仓', 200);
  const priceLevel = positionId === previous?.positionId && metric === 'price' && threshold === previous.threshold
    ? previous.priceLevel : undefined;
  return { id: previous?.id ?? randomUUID(), positionId, ...(priceLevel ? { priceLevel } : {}), name: textField(input.name ?? previous?.name ?? '价格提醒', '规则名称', 120), ...(nameMode ? { nameMode } : {}), metric, operator: operator as Rule['operator'], threshold, mode: mode as Rule['mode'], ...(stepSize ? {stepSize} : {}), initialTrigger: Boolean(input.initialTrigger ?? previous?.initialTrigger ?? false), cooldownMinutes, enabled: Boolean(input.enabled ?? previous?.enabled ?? true), channelIds: [...new Set(channelIds)], version: previous ? previous.version + 1 : 1, createdAt: previous?.createdAt ?? new Date().toISOString() };
}
