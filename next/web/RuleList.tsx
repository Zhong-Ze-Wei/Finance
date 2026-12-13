import { ChevronDown, CircleAlert, History, LoaderCircle, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { AlertBudget, Channel, ChannelTestRecord, Quote, Rule, RuleState } from '../shared/contracts.ts';
import { priceLevelLabel } from '../shared/price-levels.ts';
import { Toggle } from './components.tsx';
import { comparisonSymbol, metricLabels, metricUnit, ruleDisplayName } from '../shared/rule-presentation.ts';
import { ruleStatus } from './rule-status.ts';
import { ruleDeliveryStatus } from './channel-selection.ts';
import { RuleObservation } from './RuleObservation.tsx';
import RuleDeliveryAction, { type OpenRuleDelivery } from './RuleDeliveryAction.tsx';
import RuleTriggerAction, { type OpenRuleTrigger } from './RuleTriggerAction.tsx';

export default function RuleList({ rules, states, budget, quoteQuality, market, currency, channels, channelTests, busy, onToggle, onReplay, onEdit, onDelivery, onOpenTrigger, onDelete, onRearm, embedded = false }: {
  budget?: AlertBudget; market?: Parameters<typeof ruleStatus>[4]; quoteQuality: Quote['quality'] | null; rules: Rule[]; states: RuleState[]; currency: string; busy: string;
  onToggle: (rule: Rule, enabled: boolean) => void; onReplay: (rule: Rule) => void;
  onEdit: (rule: Rule) => void; onDelete: (rule: Rule) => void; onRearm: (rule: Rule) => Promise<boolean>;
  onDelivery: OpenRuleDelivery;
  onOpenTrigger: OpenRuleTrigger;
  embedded?: boolean;
  channels: Channel[];
  channelTests?: Record<string,ChannelTestRecord>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ id: string; trigger: HTMLElement | null } | null>(null);
  const rows = rules.map(rule => {
    const state = states.find(item => item.id === rule.id);
    const name = ruleDisplayName(rule);
    const unit = metricUnit(rule.metric, currency);
    const condition = `${metricLabels[rule.metric]} ${comparisonSymbol(rule)} ${rule.threshold}${unit ? ` ${unit}` : ''}`;
    const mode = rule.mode === 'once' ? '仅一次' : rule.mode === 'step' ? `每变动 ${rule.stepSize} ${currency} 再提醒` : '再次穿越可提醒';
    const description = name === condition || name.endsWith(` · ${condition}`) ? mode : `${condition} · ${mode}`;
    return { rule, name, description, state, status: ruleStatus(rule, state, budget, quoteQuality, market), delivery:ruleDeliveryStatus(channels,rule.channelIds,channelTests) };
  });
  const monitoring = rows.filter(row => row.status.kind === 'monitoring').length;
  const waiting = rows.filter(row => row.status.kind === 'waiting').length;
  const holding = rows.filter(row => row.status.kind === 'holding').length;
  const completed = rows.filter(row => row.status.kind === 'completed').length;
  const summary = [monitoring && `${monitoring} 条监控中`, waiting && `${waiting} 条等待行情`, holding && `${holding} 条等待持仓`, completed && `${completed} 条已触发`].filter(Boolean).join(' · ');
  useLayoutEffect(() => {
    const pending = pendingFocus.current; if (!pending || busy === pending.id) return;
    const row = rows.find(row => row.rule.id === pending.id);
    if (row?.status.kind === 'completed') return;
    const target = [...(list.current?.querySelectorAll<HTMLElement>('[data-rule-id]') || [])].find(element => element.dataset.ruleId === pending.id)?.querySelector<HTMLElement>('[role="switch"]');
    if (document.activeElement === document.body || document.activeElement === pending.trigger) target?.focus();
    pendingFocus.current = null;
  }, [rules, states, busy]);
  async function rearm(rule: Rule) {
    const pending = { id: rule.id, trigger: document.activeElement as HTMLElement | null };
    pendingFocus.current = pending;
    if (!await onRearm(rule)) {
      if (document.activeElement === document.body && pending.trigger?.isConnected) pending.trigger.focus();
      if (pendingFocus.current === pending) pendingFocus.current = null;
    }
  }
  const contents = <div className="asset-rules__list" ref={list}>{budget?.exhausted && <p className="notice">此资产今日已产生 {budget.used} 条提醒，上限 {budget.limit} 条。按 {budget.timezone} 计日，次日有新行情时恢复；重新监控不会清空额度。</p>}{rows.map(({ rule, name, description, state, status, delivery }) => <div className="rule-row" key={rule.id} data-rule-id={rule.id}>
      <div className="rule-row__copy"><div className="rule-row__title"><strong>{name}</strong><span className={`badge ${status.kind === 'completed' ? 'badge--amber' : status.kind === 'monitoring' ? 'badge--green' : ''}`}>{status.label}</span></div><span>{description}</span>{rule.priceLevel && <span>{priceLevelLabel(rule.priceLevel)} · {rule.priceLevel.observedDay}</span>}
        <RuleTriggerAction rule={rule} state={state} onOpen={onOpenTrigger}/>
        <RuleDeliveryAction rule={rule} label={delivery.label} onOpen={onDelivery}/>{delivery.caution.length > 0 && <span className="rule-row__delivery-warning"><CircleAlert size={13} aria-hidden="true"/>{delivery.caution.join('；')}</span>}
        {status.kind === 'completed' ? <span>重新监控后可再次触发。</span> : <RuleObservation rule={rule} state={state} currency={currency}/>}
      </div>
      <div className="rule-row__actions">{status.kind === 'completed' ? <button className="button button--ghost" disabled={busy === rule.id} onClick={() => void rearm(rule)} aria-label={`重新监控 ${name}`}><RotateCcw size={15} />重新监控</button> : <Toggle checked={rule.enabled} disabled={busy === rule.id} label={`${rule.enabled ? '暂停' : '启用'} ${name}`} onChange={enabled => onToggle(rule, enabled)} />}
        <button className="button button--icon" aria-label={`回放 ${name}`} disabled={busy === rule.id || ['changePercent','absoluteChangePercent'].includes(rule.metric)} title={['changePercent','absoluteChangePercent'].includes(rule.metric)?'现有日线不能回放盘中涨跌幅':'历史信号回放'} onClick={() => onReplay(rule)}>{busy === rule.id ? <LoaderCircle className="spin" size={16} /> : <History size={17} />}</button><button className="button button--icon" aria-label={`编辑 ${name}`} disabled={busy === rule.id} onClick={() => onEdit(rule)}><Pencil size={16} /></button><button className="button button--icon" aria-label={`删除 ${name}`} disabled={busy === rule.id} onClick={() => onDelete(rule)}><Trash2 size={16} /></button>
      </div>
    </div>)}</div>;
  return embedded ? contents : <details className="asset-rules" open><summary><span>提醒规则{summary && <b>{summary}</b>}</span><ChevronDown size={16} /></summary>{contents}</details>;
}
