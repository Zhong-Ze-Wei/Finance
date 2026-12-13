import { useState } from 'react';
import { BellPlus, Search } from 'lucide-react';
import type { Dashboard, PositionView, Rule } from '../shared/contracts.ts';
import { Empty } from './components.tsx';
import RuleList from './RuleList.tsx';
import { ruleInventory, type RuleView } from './rule-inventory.ts';
import type { ruleStatus } from './rule-status.ts';
import type { OpenRuleDelivery } from './RuleDeliveryAction.tsx';
import type { OpenRuleTrigger } from './RuleTriggerAction.tsx';

type MarketState = Parameters<typeof ruleStatus>[4];
export default function RuleInventory({dashboard, marketFor, busy, onNew, onToggle, onReplay, onEdit, onDelivery, onOpenTrigger, onDelete, onRearm}: {
  dashboard: Dashboard; marketFor: (position: PositionView) => MarketState; busy: string;
  onNew: () => void; onToggle: (rule: Rule, enabled: boolean) => void;
  onReplay: (rule: Rule) => void; onEdit: (rule: Rule) => void; onDelete: (rule: Rule) => void;
  onDelivery: OpenRuleDelivery;
  onOpenTrigger: OpenRuleTrigger;
  onRearm: (rule: Rule) => Promise<boolean>;
}) {
  const [view,setView] = useState<RuleView>('all');
  const [search,setSearch] = useState('');
  const {counts,groups,total} = ruleInventory(dashboard,view,search,marketFor);
  return <>
    <div className="rule-inventory__toolbar">
      <div className="segmented" role="group" aria-label="按提醒状态筛选">
        {([['all','全部'],['monitoring','监控中'],['waiting','等待中'],['stopped','已停止']] as const).map(([id,label])=><button key={id} aria-pressed={view===id} className={view===id?'is-active':''} onClick={()=>setView(id)}>{label} <span>{counts[id]}</span></button>)}
      </div>
      <button className="button" onClick={onNew} disabled={!dashboard.positions.length}><BellPlus size={16}/>新建提醒</button>
    </div>
    {total > 0 && <label className="rule-inventory__search"><Search size={16} aria-hidden="true"/><input type="search" aria-label="搜索标的或规则" placeholder="搜索标的或规则" value={search} onChange={e=>setSearch(e.target.value)}/></label>}
    {!groups.length && <Empty title={total ? '没有符合筛选的规则' : '还没有提醒规则'} detail={total ? '试试其他标的名称、股票代码或状态。' : undefined}/>}
    <div className="rule-inventory__groups">
      {groups.map(({position,rules,hidden})=><section key={position.id} className="rule-inventory__group" aria-label={position.instrument.name}>
        <header><h3>{position.instrument.name}</h3><span>{position.instrument.symbol}{hidden?' · 看板已隐藏':''}</span></header>
        <RuleList channels={dashboard.channels} channelTests={dashboard.channelTests} rules={rules} states={dashboard.ruleStates || []} budget={dashboard.alertBudgets?.[position.id]} quoteQuality={position.quote?.quality ?? null} market={marketFor(position)} currency={position.instrument.currency} busy={busy} onToggle={onToggle} onReplay={onReplay} onEdit={onEdit} onDelivery={onDelivery} onOpenTrigger={onOpenTrigger} onDelete={onDelete} onRearm={onRearm} embedded/>
      </section>)}
    </div>
  </>;
}
