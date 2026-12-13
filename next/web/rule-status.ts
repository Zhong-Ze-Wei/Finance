import type { AlertBudget, Quote, Rule, RuleState } from '../shared/contracts.ts';
import { needsHolding } from '../shared/rule-presentation.ts';

type RuleStatusInput = Pick<Rule, 'mode' | 'enabled'> & Partial<Pick<Rule,'metric'>>;
type MarketState = {status?:string;error?:string | null; monitoringUnverified?:boolean;noOpenHolding?:boolean;costPending?:boolean;quotePause?:string|null};

export function ruleStatus(rule: RuleStatusInput, state?: RuleState, budget?: AlertBudget, quoteQuality?: Quote['quality'] | null, market?: MarketState) {
  if (rule.mode === 'once' && state?.fired) return { kind: 'completed', label: '已触发', monitoring: false } as const;
  if (!rule.enabled) return { kind: 'paused', label: '已暂停', monitoring: false } as const;
  if (market?.noOpenHolding && rule.metric && needsHolding(rule.metric)) return {kind:'holding',label:'等待持仓',monitoring:false} as const;
  if (market?.costPending && rule.metric && needsHolding(rule.metric)) return {kind:'holding',label:'等待补均价',monitoring:false} as const;
  if (budget?.exhausted) return {kind:'limited',label:'今日额度已满',monitoring:false} as const;
  if (market?.monitoringUnverified) return {kind:'unverified',label:'待确认',monitoring:false} as const;
  if ((market?.status === 'history_error' || market?.status === 'history_pending') && rule.metric && ['rsi','maDeviation','ema144Deviation','atrPercent','vegasDeviation'].includes(rule.metric)) return {kind:'waiting',label:'等待日线更新',monitoring:true} as const;
  if (market?.status === 'no_trade' || market?.status === 'older_quote' || market?.status === 'quote_error' || (!market?.status && market?.error)) return {kind:'waiting',label:'等待有效行情',monitoring:true} as const;
  if (quoteQuality === 'stale') return { kind: 'waiting', label: market?.quotePause ? '等待开盘' : '等待新行情', monitoring: true, scheduled: Boolean(market?.quotePause) } as const;
  if (quoteQuality === null) return { kind: 'waiting', label: '等待行情', monitoring: true } as const;
  if (state?.lastObservedAt && state.previousMatched!=null) return { kind: 'monitoring', label: '监控中', monitoring: true } as const;
  return { kind:'waiting', label:state?.lastObservedAt ? '等待新行情' : '等待行情', monitoring:true } as const;
}

type StatusKind = ReturnType<typeof ruleStatus>['kind'];

/** One compact indicator per card. Counts describe rules, never delivery success. */
export function cardRuleStatus(rules: readonly (RuleStatusInput & Pick<Rule,'id'>)[], states: ReadonlyMap<string, RuleState>, budget: AlertBudget | undefined, quoteQuality: Quote['quality'] | null, market?: MarketState) {
  if (!rules.length) return null;
  const counts: Record<StatusKind, number> = {unverified:0,limited:0,holding:0,waiting:0,monitoring:0,paused:0,completed:0};
  const labels = new Map<StatusKind,Map<string,number>>();
  let scheduled = 0;
  for (const rule of rules) {
    const status = ruleStatus(rule, states.get(rule.id), budget, quoteQuality, market);
    counts[status.kind]++;
    const known = labels.get(status.kind) ?? new Map<string,number>();
    known.set(status.label,(known.get(status.label)??0)+1);
    labels.set(status.kind,known);
    if ('scheduled' in status && status.scheduled) scheduled++;
  }
  const waiting = counts.unverified+counts.limited+counts.holding+counts.waiting;
  const kinds = Object.keys(counts) as StatusKind[];
  const kind = kinds.find(status=>counts[status]>0)!;
  const sameReason = labels.get(kind)!;
  const text = sameReason.size===1 && (!waiting || waiting===counts[kind]) ? sameReason.keys().next().value! : '等待检查';
  return {
    kind,
    label: waiting && counts.monitoring ? `${counts.monitoring} 监控 · ${waiting} 等待`
      : `${waiting || counts[kind]} 条${text}`,
    description: kinds.flatMap(status=>Array.from(labels.get(status) ?? [])).map(([label,count])=>`${count} 条${label}`).join('，'),
    scheduled: scheduled>0 && scheduled===waiting,
  };
}
