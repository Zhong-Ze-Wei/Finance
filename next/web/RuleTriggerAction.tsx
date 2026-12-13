import { ChevronRight } from 'lucide-react';
import type { Rule, RuleState } from '../shared/contracts.ts';
import { ruleDisplayName } from '../shared/rule-presentation.ts';
import { dateTime } from './api.ts';

export type OpenRuleTrigger = (rule: Rule, trigger: HTMLButtonElement) => void;

export default function RuleTriggerAction({rule,state,onOpen}: {rule:Rule;state?:RuleState;onOpen:OpenRuleTrigger}) {
  if (!state || !(state.sequence > 0 || state.lastTriggeredAt)) return null;
  return <button type="button" className="text-button rule-trigger-action" aria-haspopup="dialog"
    aria-label={`查看最近触发 · ${ruleDisplayName(rule)}`} onClick={event=>onOpen(rule,event.currentTarget)}>
    <span>查看最近触发</span>
    {state.lastTriggeredAt && <time dateTime={state.lastTriggeredAt}>{dateTime(state.lastTriggeredAt)}</time>}
    <ChevronRight size={14} aria-hidden="true"/>
  </button>;
}
