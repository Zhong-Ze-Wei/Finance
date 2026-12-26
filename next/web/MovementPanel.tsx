import { FundNotifications } from './FundNotifications.tsx';
import { ChannelAccess } from './channel-access.ts';
import { lazy, Suspense, useContext, useRef, useState } from 'react';
import {Bell, ChevronRight, SlidersHorizontal} from 'lucide-react';
import type {MovementPreferences} from '../shared/contracts.ts';
import {api,ApiError,json,dateTime,signed,colorClass} from './api.ts';
import {Modal} from './Modal.tsx';
import type {movements,PortfolioRow} from './portfolio.ts';

const ChannelForm = lazy(()=>import('./ChannelForm.tsx').then(({ChannelForm})=>({default:ChannelForm})));

type Props={
  channels:import('../shared/contracts.ts').Channel[];
  hasFunds:boolean;
  preferences:MovementPreferences;
  changes:ReturnType<typeof movements>;
  onClose:()=>void;
  onDetail:(row:PortfolioRow)=>void;
  onRules:(records?:boolean)=>void;
  plans:import('../shared/index-plans.ts').IndexPlan[];
  onLevels:()=>void;
  onReload:()=>void;
  onSaved:(preferences:MovementPreferences)=>void;
  money:(value:string,sign?:boolean)=>string;
  masked:boolean;
};

export default function MovementPanel({channels,hasFunds,preferences,changes,onClose,onDetail,onRules,plans,onLevels,onSaved,onReload,money,masked}:Props){
  const [adding,setAdding] = useState(false);
  const {added} = useContext(ChannelAccess);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const busy=useRef(false);
  const {groups,alerts,unavailable}=changes;
  const threshold=preferences.threshold;
  const monitoring=plans.flatMap(plan=>plan.enabled?plan.levels:[]).filter(l=>!l.hit).length;
  const hits=plans.flatMap(plan=>plan.levels).filter(l=>l.hit).length;
  async function save(next:number) {
    if(busy.current || threshold===next)return;
    if(!next && preferences.fundChannels?.length && !window.confirm('关闭后也会取消基金波动通知。确认关闭吗？'))return;
    setSaving(true);busy.current=true;setError('');
    try{
      const result=await api<MovementPreferences>('/portfolio/movement',{...json({version:preferences.version,threshold:next}),method:'PATCH'});
      onSaved(result);
    } catch(e) {
      if(e instanceof ApiError && e.status===409)onReload();
      setError((e as Error).message);
    }
    finally {setSaving(false);busy.current=false;}
  }
  return <><Modal suspended={adding} title="持仓波动" className="ph-changes" onClose={onClose}>
    <div className="pm-intro">
      <h3><Bell size={17}/>{threshold?alerts.length?'有 '+alerts.length+' 笔达到提醒幅度':'暂无达到提醒幅度的持仓':'站内波动提醒已关闭'}</h3>
      <p>覆盖全部账户。按现有数量估算价格变化对市值的影响，未计入期间交易、分红或费用。不同日期、市场和币种分开计算。</p>
      <details>
        <summary><SlidersHorizontal size={15}/>单只涨跌提醒 · {threshold?'达到 '+threshold+'%':'已关闭'}</summary>
        <div role="group" aria-label="单只涨跌提醒幅度">
          {[1,2,3,5,10,0].map(v=><button type="button" key={v} aria-pressed={threshold===v} disabled={saving} onClick={()=>void save(v)}>
            {v?v+'%':'关闭'}</button>)}
        </div>
        <p>幅度用于全部账户的站内提示和已开启的基金波动通知。其他资产的外发请单独设置提醒规则。</p>
        {error && <p role="alert">{error}</p>}
      </details>
    </div>
    {hasFunds && <FundNotifications preferences={preferences} channels={channels}
      onSaved={onSaved} onReload={onReload} onAdd={()=>setAdding(true)}/>}
    <div className="pf-monitor-links">
      <button type="button" onClick={onLevels}>
        <span>指数点位提醒<small>{plans.length?monitoring+' 档监测中 · '+hits+' 档已到达':'预览持仓指数，设置到点通知'}</small></span><ChevronRight size={16}/>
      </button>
      {(!!plans.length || !!preferences.fundChannels?.length) && <button type="button" onClick={()=>onRules(true)}>触发记录<ChevronRight size={16}/></button>}
    </div>
    {groups.map(group=><section className="pm-group" key={group.key}>
      <div><span><b>{group.basis}</b><small>{group.day} · {group.currency} · {group.items.length} 笔</small></span>
        <strong className={masked?'':colorClass(group.total)}>{money(group.total,true)}</strong></div>
      {group.items.map(({row,value,percent,triggered})=><button type="button" key={row.id} onClick={()=>onDetail(row)}>
        <span><b>{triggered && <Bell size={14} aria-label="达到提醒幅度"/>}{row.instrument.name}</b>
          <small>{row.account} · {row.fund?row.fund.code:dateTime(row.quote!.asOf)}{row.direction==='short' && ' · 空头'}</small></span>
        <span><b className={masked?'':colorClass(value)}>{money(value,true)}</b>
          <small className={colorClass(percent)}>{signed(percent)}%</small></span>
        <ChevronRight size={16}/>
      </button>)}
    </section>)}
    {unavailable>0 && <p>{unavailable} 笔暂时缺少可比报价或需核对，未计入以上变动。</p>}
    <button type="button" className="pm-rules" onClick={()=>onRules()}>行情提醒规则与投递记录<ChevronRight size={16}/></button>
  </Modal>
    {adding && <Suspense fallback={<Modal title="通知渠道" onClose={()=>setAdding(false)}><p role="status">正在打开通知渠道…</p></Modal>}>
      <ChannelForm backLabel="返回基金波动通知" onClose={()=>setAdding(false)} onSaved={added}/>
    </Suspense>}
  </>;
}
