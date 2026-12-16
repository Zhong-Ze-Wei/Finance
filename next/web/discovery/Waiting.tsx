import {ArrowUpRight,Bell,Check,Clock3,Pause,Plus,ChevronRight,ShieldAlert,SlidersHorizontal} from 'lucide-react';
import {describe,opportunityTemplates,type SavedScreen,type Explanation} from '../../shared/screen.ts';
import {changeLabels,deliveryModes,type ScreenStatus,type Difference} from '../../shared/subscriptions.ts';
import {formatFactor,type Factor} from '../../shared/discovery.ts';
import {paths,StrategyMark,type StartWatch} from './Opportunities.tsx';
import {dateTime} from '../api.ts';

export type SavedItem=SavedScreen&{tracking?:ScreenStatus;progress?:Explanation;progressDay?:string;recent?:Difference[];note?:string;due?:string};
type Props={items:SavedItem[];start:StartWatch;edit:(s:SavedItem)=>void;manage:(s:SavedItem)=>void;explore:()=>void};
function priority(s:SavedItem){
  const t=s.tracking;
  return t?.blocked?0:t?.active&&t.changed&&!t.reviewed?1:t?.active?2:t?3:4;
}
function WaitingCard({s,edit,manage}:{s:SavedItem}&Pick<Props,'edit'|'manage'>){
  const t=s.tracking,progress=s.progress;
  const caution=t?.blocked||!!s.note;
  const left=progress?.checks.filter(c=>c.result===false)??[];
  const milestone=progress&&(!progress.available||progress.result==null?'等待补齐数据':progress.included?'条件已满足':
    left.length===1?(left[0].label.startsWith('站上 60 日线')?'等待连续站上 60 日线':'还差一项条件'):left.length?'还差 '+left.length+' 项':'等待核对');
  const status=!t?'仅保存':!t.active?'已暂停':t.blocked?'收件人待确认':!t.day?'等待完整收盘':t.changed&&!t.reviewed?'有变化待查看':
    milestone&&s.progressDay===t.day?milestone:t.phase==='baseline'?'已开始跟踪':t.changed?'已复核':'继续等待';
  const Icon=caution?ShieldAlert:t&&!t.active?Pause:t?.active&&t.changed&&!t.reviewed?Bell:Clock3;
  const where=s.spec.where;
  return <article className="waiting-card">
    <header><span className="wait-status" data-attention={priority(s)<2}><Icon size={15}/>{status}</span>
      <small>{t?.active?deliveryModes[t.mode]:'未在监控'}</small></header>
    <h3>{s.name}</h3>
    {progress&&'all' in where?<div className="wait-checks">
      <small>{progress.code} · {s.progressDay} 收盘 · {progress.available?'满足 '+progress.checks.filter(c=>c.result).length+' / '+progress.checks.length+' 项':'数据待补齐'}</small>
      <div className="wait-meter" aria-hidden="true">{progress.checks.map((c,i)=><i key={i} data-pass={progress.available&&c.result}/>)}</div>
      {progress.checks.map((c,i)=>{
        const rule=where.all[i];
        return <div key={i} data-met={c.result??'unknown'}>{c.result?<Check size={15}/>:<Clock3 size={15}/>}
          <span>{c.label}</span><b>{c.value===null?'待补齐':rule&&'field' in rule?formatFactor(rule.field as Factor,c.value):c.value}</b></div>;
      })}
    </div>:<>
      <p>{s.spec.query&&s.spec.query+' · '}{describe(s.spec.where,s.spec)}</p>
      {t?.day&&<div className="wait-figures"><span><b>{t.matched}</b> {s.spec.group?'个方向':'只 ETF'}入选</span>
        <span><b>{t.changed}</b> 项变化</span></div>}
    </>}
    {!!s.recent?.length&&<div className="wait-changes">{s.recent.map((d,i)=><div key={i}><b>{changeLabels[d.kind]}</b> {d.name}</div>)}</div>}
    {s.note&&<p className="wait-note">{s.note}</p>}
    {(!progress||!t?.day||s.progressDay!==t.day||t.held||s.due)&&<small>{t?.day?'上次判断 '+t.day+(t.held?' · '+t.held+' 项缺报保留':''):t?.active?'首次核对只建立名单':'启用跟踪后，收盘自动检查'}{s.due&&' · 计划汇总 '+dateTime(s.due)}</small>}
    <footer><button className="etf-link" onClick={()=>edit(s)}>查看条件和结果<ArrowUpRight size={14}/></button>
      <button className="button" onClick={()=>manage(s)}>{t?.blocked?'核对渠道':t?.active?'变化与订阅':t?'重新启用':'开始跟踪'}<ChevronRight size={15}/></button></footer>
  </article>;
}
export default function Waiting({items,start,edit,manage,explore}:Props){
  const list=[...items].sort((a,b)=>priority(a)-priority(b));
  const active=list.filter(s=>s.tracking?.active&&!s.tracking.blocked).length;
  return <section className="waiting">
    <div className="waiting-head"><div><h2>{items.length?'我的等待':'想等什么变化？'}</h2>
      <p>{items.length?active+' 组跟踪中 · '+list.filter(s=>priority(s)<2).length+' 组待处理':'选一组条件，收盘后自动检查。可以只记录，也可以在名单变化时发邮件。'}</p></div>
      <button className="button" onClick={explore}><Plus size={16}/>从机会中添加</button></div>
    {!list.length?<div className="waiting-intro">{paths.map((p,i)=><article key={i} className={'path--'+i}>
      <StrategyMark index={i}/><h3>{p.title}</h3><p>{p.condition}</p>
      <button className="button" onClick={()=>start(p.title,opportunityTemplates[i].spec)}><Bell size={16}/>跟踪这组条件</button>
    </article>)}</div>:<div className="waiting-list">{list.map(s=><WaitingCard key={s.id} s={s} edit={edit} manage={manage}/>)}</div>}
    {!list.length&&<div className="wait-hint"><SlidersHorizontal size={16}/>只想等一只 ETF 企稳？在「长期低位」的产品旁选择「等企稳」。</div>}
  </section>;
}
