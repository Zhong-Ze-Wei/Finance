import type { Rule, RuleEvaluationReceipt, RuleState } from '../shared/contracts.ts';
import { dateTime } from './api.ts';

const outcomes: Record<RuleEvaluationReceipt['outcome'], string> = {
  outside: '未达到条件',
  initial_inside: '首笔行情已在条件范围内，等待再次穿越',
  waiting_reset: '条件仍满足，等待再次穿越',
  step_pending: '等待价格达到步长',
  cooldown: '穿越发生在冷却期内',
  completed: '一次性提醒已完成',
  triggered: '已生成提醒记录',
};

export function ruleObservation(rule: Pick<Rule,'id'|'version'>, state: RuleState|undefined) {
  if (!state || state.id!==rule.id || state.ruleVersion!==rule.version || state.previousValue==null ||
    state.previousMatched==null || !state.lastObservedAt) return null;
  const receipt = state.evaluation;
  const label = receipt ? outcomes[receipt.outcome] : state.previousMatched ? '满足价格或指标条件' : outcomes.outside;
  const text = receipt?.outcome==='cooldown' && receipt.cooldownUntil
    ? `${label}，当时冷却至 ${dateTime(receipt.cooldownUntil)}`
    : label;
  return {text,value:state.previousValue,quoteAt:state.lastObservedAt,evaluatedAt:receipt?.at ?? null};
}
