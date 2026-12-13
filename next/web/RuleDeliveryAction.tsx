import { Bell, ChevronRight } from 'lucide-react';
import type { Rule } from '../shared/contracts.ts';
import { ruleDisplayName } from '../shared/rule-presentation.ts';

export type OpenRuleDelivery = (rule: Rule, trigger: HTMLButtonElement) => void;

export default function RuleDeliveryAction({ rule, label, onOpen }: {rule:Rule;label:string;onOpen:OpenRuleDelivery}) {
  return <button type="button" className="rule-delivery-action" aria-haspopup="dialog"
    aria-label={`通知方式 · ${ruleDisplayName(rule)} · ${label}`}
    onClick={event=>onOpen(rule,event.currentTarget)}>
    <Bell size={14} aria-hidden="true"/>
    <span>{label}</span>
    <ChevronRight size={14} aria-hidden="true"/>
  </button>;
}
