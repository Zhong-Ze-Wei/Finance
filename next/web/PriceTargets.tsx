import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, Crosshair, LoaderCircle, Pencil, Play, Plus, RotateCcw } from 'lucide-react';
import type { AlertBudget, Channel, ChannelTestRecord, Quote, Rule, RuleState } from '../shared/contracts.ts';
import { comparisonSymbol } from '../shared/rule-presentation.ts';
import { formatPrice } from './api.ts';
import { ruleStatus } from './rule-status.ts';
import { isChartPriceTarget, priceTargetDistance } from './price-target.ts';
import PriceChart from './PriceChart.tsx';
import { RuleObservation } from './RuleObservation.tsx';
import { ruleObservation } from './rule-observation.ts';
import { ruleDeliveryStatus } from './channel-selection.ts';
import RuleDeliveryAction, { type OpenRuleDelivery } from './RuleDeliveryAction.tsx';
import RuleTriggerAction, { type OpenRuleTrigger } from './RuleTriggerAction.tsx';
import { Modal } from './components.tsx';

export default function PriceTargets({ rules, states, budget, quote, market, currency, channels, channelTests, onEdit, onDelivery, onOpenTrigger, onAddTarget, onAlertFromClose, onOpenPriceLevels, selectedTargetId, preferredTargetId, onSelectTarget, busy, onRearm, onEnable, picker, ...chart }: {
  rules: Rule[]; states: RuleState[]; budget?: AlertBudget; quote?: Quote | null; market?: Parameters<typeof ruleStatus>[4]; currency: string;
  channels: Channel[]; channelTests?: Record<string,ChannelTestRecord>;
  onEdit: (rule: Rule) => void;
  onDelivery: OpenRuleDelivery;
  onOpenTrigger: OpenRuleTrigger;
  onAddTarget: (trigger:HTMLButtonElement) => void;
  onOpenPriceLevels?: () => void;
  selectedTargetId?: string;
  preferredTargetId?: string;
  onSelectTarget: (id:string) => void;
  busy: string;
  onRearm: (rule:Rule,onError:(message:string)=>void) => Promise<boolean>;
  onEnable: (rule:Rule,onError:(message:string)=>void) => Promise<boolean>;
  picker: {host:RefObject<HTMLDivElement|null>; open:boolean; suspended:boolean; onOpen:()=>void; onClose:()=>void};
} & Pick<React.ComponentProps<typeof PriceChart>, 'study' | 'onAlertFromClose' | 'loadOlder' | 'bars' | 'intraday' | 'toolbarLeading' | 'captionAction' | 'label' | 'initialView' | 'onViewChange' | 'partial' | 'workspacePage'>) {
  const statusControl = useRef<HTMLDivElement>(null);
  const pendingResume = useRef<{id:string; kind:'completed'|'paused'; trigger:HTMLButtonElement}|null>(null);
  const [actionError,setActionError] = useState<{id:string;message:string}|null>(null);
  const targets = rules.filter(isChartPriceTarget).map(rule=>{
    const state = states.find(item=>item.id===rule.id);
    return {rule,state,status:ruleStatus(rule,state,budget,quote?.quality??null,market)};
  });
  const selected = targets.find(item=>item.rule.id===selectedTargetId) ?? targets.find(item=>item.rule.id===preferredTargetId)
    ?? targets.find(item=>item.status.kind==='monitoring') ?? targets.find(item=>item.status.monitoring)
    ?? targets.find(item=>item.rule.enabled) ?? targets[0];
  const {rule:current,state,status} = selected ?? {};
  const distance = current ? priceTargetDistance(quote?.price,current.threshold,quote?.quality==='stale'?'最近保存报价':undefined) : null;
  const delivery = current ? ruleDeliveryStatus(channels,current.channelIds,channelTests) : null;
  const hasObservation = current && ruleObservation(current, state);
  useLayoutEffect(()=>{
    const pending = pendingResume.current;
    if (!pending) return;
    if (picker.open && !picker.suspended && current?.id===pending.id) {
      if (status?.kind===pending.kind) return;
      if (document.activeElement===document.body || document.activeElement===pending.trigger) statusControl.current?.focus({preventScroll:true});
    }
    pendingResume.current=null;
  },[current?.id,status?.kind,picker.open,picker.suspended]);
  async function resume(rule:Rule, kind:'completed'|'paused', trigger:HTMLButtonElement) {
    if (busy===rule.id || pendingResume.current) return;
    trigger.focus({preventScroll:true});
    const pending = {id:rule.id,kind,trigger};
    pendingResume.current=pending;
    setActionError(null);
    onSelectTarget(rule.id);
    const saved = await (kind==='completed'?onRearm:onEnable)(rule,message=>setActionError({id:rule.id,message}));
    if (!saved && pendingResume.current===pending) pendingResume.current=null;
  }
  const toolbarAction = current || onOpenPriceLevels ? <button type="button" className="button market-chart__target-action"
    id={current?'chart-target-picker':'chart-price-levels'} aria-haspopup="dialog" aria-label={current?'图表目标价':'参考价位'} title={current?'图表目标价':'参考价位'}
    onClick={event=>{event.currentTarget.focus({preventScroll:true}); if(current)picker.onOpen(); else onOpenPriceLevels?.();}}>
    <Crosshair size={17} aria-hidden="true"/><span>{current?'目标价':'参考价位'}</span>
  </button> : undefined;
  return <>
    <PriceChart {...chart} toolbarAction={toolbarAction} onAlertFromClose={onAlertFromClose} showLatestAlert={rules.length > 0} rememberView target={current ? { value: Number(current.threshold), label: `目标 ${comparisonSymbol(current)} ${formatPrice(current.threshold)}`, status: status?.label, paused: status?.kind !== 'monitoring' } : undefined} />
    {current && picker.open && picker.host.current && createPortal(<Modal title="图表目标价" backLabel="返回图表" onClose={picker.onClose} suspended={picker.suspended} restoreFocus={false} variant="center" className="modal--chart-targets">
      <div className="price-targets">
      <div className="price-targets__choices" role="group" aria-label="选择图表目标价">{targets.map(({rule}) => {
        const active = current.id===rule.id;
        return <button type="button" key={rule.id} aria-pressed={active} title={`${comparisonSymbol(rule)} ${rule.threshold} ${currency}`}
          onClick={()=>onSelectTarget(rule.id)}>
          <strong>{comparisonSymbol(rule)} {formatPrice(rule.threshold)}</strong><small>{currency}</small>{active && <Check size={16} aria-hidden="true"/>}
        </button>;
      })}</div>
      <div className="price-targets__detail">
        <div><div className="price-targets__status" ref={statusControl} data-target-id={current.id} role="status" tabIndex={-1}>{status?.label}</div>
          {distance && <small>{distance}</small>}
          {actionError?.id===current.id && <p className="price-targets__error" role="alert">{actionError.message}</p>}
          <RuleTriggerAction rule={current} state={state} onOpen={onOpenTrigger} />
        </div>
        <div className="price-targets__actions">
          {(status?.kind==='completed' || status?.kind==='paused') && <button type="button" className="button button--primary" aria-disabled={busy===current.id || undefined}
            onClick={event=>void resume(current,status.kind,event.currentTarget)}>
            {busy===current.id ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : status.kind==='completed'
              ? <RotateCcw size={15} aria-hidden="true"/> : <Play size={15} aria-hidden="true"/>}
            {status.kind==='completed'?'重新监控':'启用提醒'}
          </button>}
          {delivery && <RuleDeliveryAction rule={current} label={delivery.label} onOpen={onDelivery}/>}
          <button type="button" className="button button--ghost" disabled={busy===current.id} aria-haspopup="dialog" onClick={event=>{event.currentTarget.focus({preventScroll:true});onEdit(current);}}><Pencil size={14}/>编辑提醒</button>
        </div>
      </div>
      {(hasObservation || Boolean(delivery?.caution.length)) && <details className="price-targets__verification">
        <summary>检查与投递</summary>
        {hasObservation && <RuleObservation rule={current} state={state} currency={currency}/>}
        {Boolean(delivery?.caution.length) && <div className="price-targets__delivery">{delivery?.caution.map(text=><span className="price-targets__caution" key={text}>{text}</span>)}</div>}
      </details>}
      <div className="price-targets__tools">
        {onOpenPriceLevels && <button type="button" id="chart-price-levels" className="text-button" aria-haspopup="dialog"
          onClick={event=>{event.currentTarget.focus({preventScroll:true});onOpenPriceLevels();}}><Crosshair size={15} aria-hidden="true"/>参考价位</button>}
        <button type="button" className="button button--primary price-targets__add" aria-haspopup="dialog"
          onClick={event=>onAddTarget(event.currentTarget)}><Plus size={16} aria-hidden="true"/>新增价格提醒</button>
      </div>
      </div>
    </Modal>,picker.host.current)}
  </>;
}
