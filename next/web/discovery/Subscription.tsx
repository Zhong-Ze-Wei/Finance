import {useEffect,useState} from 'react';
import {Bell,CalendarCheck,Check,Mail,Pause} from 'lucide-react';
import type {Channel,Dashboard} from '../../shared/contracts.ts';
import {describe,type SavedScreen} from '../../shared/screen.ts';
import {changeLabels,deliveryModes,type ChangeType,type ScreenChange,type Subscription,type SubscriptionView} from '../../shared/subscriptions.ts';
import {api,dateTime,json} from '../api.ts';
import {ErrorBox,Modal} from '../components.tsx';
import ChannelPicker from '../ChannelPicker.tsx';
import {ruleDeliveryStatus} from '../channel-selection.ts';
import {track} from '../usage.ts';

type Props={screen:SavedScreen;dashboard:Dashboard;onChannels:()=>void;onChannelSaved:(c:Channel)=>void;close:()=>void;done:(text:string)=>void};
const initial:ChangeType[]=['entered','left','replaced'];
export default function SubscriptionDialog({screen,dashboard,onChannelSaved,onChannels,close,done}:Props) {
  const path='/screens/'+screen.id;
  const creating=!screen.id;
  const [name,setName]=useState(screen.name.slice(0,48));
  const [status,setStatus]=useState<SubscriptionView|undefined>(creating?{blocked:false}:undefined);
  const [history,setHistory]=useState<ScreenChange[]>([]);
  const [mode,choose]=useState<Subscription['mode']>('record');
  const [changes,select]=useState<ChangeType[]>(initial);
  const [ids,pick]=useState<string[]>([]);
  const [hour,at]=useState(21);
  const [after,retain]=useState(5);
  const [quiet,mute]=useState(true);
  const [busy,sending]=useState(false);
  const [error,fail]=useState('');
  const [channels,setChannels]=useState(dashboard.channels);
  useEffect(()=>{
    if(creating)return;
    const ctrl=new AbortController();
    Promise.all([api<SubscriptionView>(path+'/subscription',{signal:ctrl.signal}),api<ScreenChange[]>(path+'/changes',{signal:ctrl.signal})])
    .then(([view,records])=>{
      if(ctrl.signal.aborted)return;
      setStatus(view);setHistory(records);
      const s=view.subscription;
      if(s){
        choose(s.mode);select(s.changes);pick(s.channelIds);at(s.hour);retain(s.afterDays);mute(s.quiet);
      }
    }).catch(e=>{if(!ctrl.signal.aborted)fail(e.message);});
    return ()=>ctrl.abort();
  },[path,creating]);
  const prev=status?.subscription;
  const details=ruleDeliveryStatus(channels,ids,dashboard.channelTests);
  const ready=mode==='record'||(ids.length>0&&details.destinations.length===ids.length);
  async function review(r:ScreenChange) {
    if(busy || r.reviewedAt)return;
    sending(true);fail('');
    try {
      const {reviewedAt}=await api<{reviewedAt:string}>(path+'/changes/'+encodeURIComponent(r.id)+'/review',json({},'PUT'));
      setHistory(items=>items.map(item=>item.id===r.id?{...item,reviewedAt}:item));
    }catch(e){fail((e as Error).message);}
    finally{sending(false);}
  }
  async function save(enabled:boolean) {
    if(!status || busy)return;
    sending(true);fail('');
    const channelIds=enabled && mode!=='record'?ids:[];
    const versions=Object.fromEntries(channels.filter(c=>channelIds.includes(c.id)).map(c=>[c.id,c.version]));
    try {
      const data=enabled?{mode,changes:mode==='record'?initial:changes,afterDays:changes.includes('retained')&&mode!=='record'?after:5,hour:mode==='record'?21:hour,quiet}:{
        mode:prev?.mode,changes:prev?.changes,afterDays:prev?.afterDays,hour:prev?.hour,quiet:prev?.quiet,
      };
      const subscription={...data,enabled,screenVersion:screen.version,version:prev?.version??0,channelIds,versions};
      if(creating){
        await api('/screens',json({name:name.trim(),spec:screen.spec,subscription}));
        track('save');track('subscribe');done('已添加到「我的等待」');return;
      }
      const r=await api<SubscriptionView>(path+'/subscription',json(subscription,'PUT'));
      if(enabled)track('subscribe');
      done(enabled?(r.latest?'已建立 '+r.latest.day+' 基线，首次不发送。':'已保存，等待收盘快照完成核对。'):'已暂停订阅。');
    }catch(e){fail((e as Error).message);}finally{sending(false);}
  }
  return <Modal title={creating?'添加到我的等待':'跟踪筛选变化'} subtitle={creating?undefined:screen.name+' · v'+screen.version} variant="center" className="modal--subscription" onClose={close}>
    <div className="etf-sub">
      <ErrorBox message={error}/>
      {!status&&!error&&<p>读取订阅状态…</p>}
      {status&&<>
        {creating&&<><label className="wait-name">跟踪名称<input maxLength={48} value={name} onChange={e=>setName(e.target.value)}/></label>
        <p>{screen.spec.query&&screen.spec.query+' · '}{describe(screen.spec.where,screen.spec)}</p></>}
        <div className="etf-sub__summary">
          <CalendarCheck size={20}/><div><b>{creating?(screen.spec.group?'跟踪符合条件的方向':'跟踪这只 ETF'):!prev?.enabled?'尚未跟踪':status.blocked?'发送已暂停':status.latest?
            status.latest.day+' · '+status.latest.matched+' 项入选':'等待收盘数据齐备'}</b>
            <small>{status.note || (status.due?'下次汇总 '+dateTime(status.due):'按最新完整收盘数据跟踪。首次建立名单，不发送历史变化。')}</small>
          </div>
        </div>
        <b>通知方式</b>
        <div className="etf-buttons">{(Object.keys(deliveryModes) as Subscription['mode'][]).map(k=><button key={k} onClick={()=>choose(k)} aria-pressed={mode===k}>{deliveryModes[k]}</button>)}</div>
        {mode!=='record' && <>
          <b>关心哪些变化</b>
          <div className="etf-buttons">{(Object.keys(changeLabels) as ChangeType[]).map(k=><button key={k} aria-pressed={changes.includes(k)}
            onClick={()=>select(changes.includes(k)?changes.filter(x=>x!==k):[...changes,k])}>{changeLabels[k]}</button>)}</div>
          {changes.includes('retained') && <label className="etf-sub__inline">连续入选<input type="number" min={2} max={60} value={after||''} onChange={e=>retain(+e.target.value)}/> 个交易日时提醒一次</label>}
          {(mode==='daily'||mode==='weekly')&&<label className="etf-sub__inline">计划在北京时间<input type="number" min={0} max={23} value={hour} onChange={e=>at(+e.target.value)}/> 点汇总，16 点前按次日发送</label>}
          <label className="checkbox"><input type="checkbox" checked={quiet} onChange={e=>mute(e.target.checked)}/> 22 点至早 8 点暂停发送</label>
          <ChannelPicker label="通知到" selectedIds={ids} onChange={pick} disabled={busy} channels={channels}
            onChannelSaved={c=>{setChannels(rows=>[...rows.filter(item=>item.id!==c.id),c]);onChannelSaved(c);}}/>
          <button className="etf-link" onClick={()=>{close();onChannels();}}><Mail size={15}/>管理发件渠道</button>
          {ids.length>0 && <p className="etf-note">{details.label} {details.caution.join('，')}</p>}
        </>}
        <p className="etf-note">缺少报价时保留原名单。{prev?.enabled?'重新保存会清空待发汇总，用当前名单重新开始。':''}</p>
        <footer>
          {prev?.enabled&&<button className="button" disabled={busy} onClick={()=>void save(false)}><Pause size={15}/>停订</button>}
          <button className="button button--primary" disabled={busy||!ready||(creating&&!name.trim())||(mode!=='record' && !changes.length)}
            onClick={()=>void save(true)}>{mode==='record'?<Check size={16}/>:<Bell size={16}/>}{busy?'保存中…':mode==='record'?'开始记录':prev?.enabled?'更新订阅':'确认订阅'}</button>
        </footer>
      </>}
      {!!history.length && <section><b>最近变化</b>{history.map(r=><details key={r.id}>
        <summary>{r.day} · {r.mode==='baseline'?'初始名单':r.mode==='correction'?'数据修订':r.changes.length+' 项变化'} · {r.matched} 项入选{!!r.changes.length&&(r.reviewedAt?' · 已复核':' · 待复核')}</summary>
        <p className="etf-note">持续 {r.stayed} 项 · 缺报保留 {r.held} 项 · 资料不足 {r.unknown} 只</p>
        {r.changes.map((c,i)=><p key={i}>{changeLabels[c.kind]} · {c.name} {c.previous?c.previous+' → ':''}{c.code}</p>)}
        {!!r.changes.length&&(r.reviewedAt?<small role="status">已复核 · {dateTime(r.reviewedAt)}</small>:
          <button className="etf-link" type="button" disabled={busy} onClick={()=>void review(r)}><Check size={15}/>标记本次已复核</button>)}
      </details>)}</section>}
    </div>
  </Modal>;
}
