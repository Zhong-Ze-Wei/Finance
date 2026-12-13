import type { Dashboard, PositionView, Rule, RuleState } from '../shared/contracts.ts';
import { assetSearchKey, matchesAsset, orderedIds } from './board.ts';
import { ruleDisplayName } from '../shared/rule-presentation.ts';
import { ruleStatus } from './rule-status.ts';

export type RuleView = 'all' | 'monitoring' | 'waiting' | 'stopped';

export function ruleInventory({positions,rules,board,ruleStates,alertBudgets}:Pick<Dashboard,'positions'|'rules'|'board'|'ruleStates'|'alertBudgets'>,
  view: RuleView, search: string, marketFor: (position: PositionView) => Parameters<typeof ruleStatus>[4]) {
  const byPosition = new Map(positions.map(position => [position.id, position]));
  const states = new Map<string,RuleState>((ruleStates ?? []).map(state=>[state.id,state]));
  const hidden = new Set(board.hiddenIds);
  const groups = new Map<string, Rule[]>();
  const counts = {all:0,monitoring:0,waiting:0,stopped:0};
  const term = assetSearchKey(search);
  let total = 0;
  for (const rule of rules) {
    const position = byPosition.get(rule.positionId);
    if (!position) continue;
    total++;
    if (term && !matchesAsset(position,term) && !assetSearchKey(ruleDisplayName(rule)).includes(term)) continue;
    const {kind} = ruleStatus(rule,states.get(rule.id),alertBudgets?.[position.id],position.quote?.quality??null,marketFor(position));
    const filter = kind==='monitoring' ? 'monitoring' : kind==='completed' || kind==='paused' ? 'stopped' : 'waiting';
    counts.all++;
    counts[filter]++;
    if (view !== 'all' && view !== filter) continue;
    const group = groups.get(position.id);
    if (group) group.push(rule);
    else groups.set(position.id,[rule]);
  }
  return {
    total,
    counts,
    groups: orderedIds([...byPosition.keys()], board.order).flatMap(id => {
      const rules = groups.get(id);
      return rules?.length ? [{position:byPosition.get(id)!,rules,hidden:hidden.has(id)}] : [];
    }),
  };
}
