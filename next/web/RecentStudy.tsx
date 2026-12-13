import {lazy,Suspense,useEffect,useMemo,useState} from 'react';
import {createPortal} from 'react-dom';
import {ChevronRight,CalendarRange,TrendingUp} from 'lucide-react';
import type {Bar} from '../shared/contracts.ts';
import type {Span,SpanReport} from '../shared/interval.ts';
import {api} from './api.ts';
import {barDate} from './chart-data.ts';
import {track} from './usage.ts';
import {Modal} from './Modal.tsx';
import './recent-study.css';

const IntervalDesk=lazy(()=>import('./IntervalDesk.tsx'));
const choices=[
  [20,'近一个月有哪些异动？'],
  [60,'近一季回撤最深的是哪一段？'],
  [252,'回看一年的价格与事件'],
] as const;

// This panel runs only on the research page. The chart and discovery receive
// the very same report when the user opens a time window.
export default function RecentStudy({positionId,bars,mode}:{positionId:string;bars:Bar[];mode:'shortcuts'|'events'}) {
  const [span,open]=useState<Span>();
  const [report,show]=useState<SpanReport>();
  const dates=useMemo(()=>bars.map(b=>barDate(b)),[bars]);
  const path='/positions/'+encodeURIComponent(positionId);
  const from=dates.at(-60)??dates[0],to=dates.at(-1);
  function launch(a:string,b:string){
    open({from:a,to:b});track('chartSpan');
  }
  useEffect(()=>{
    if(mode!=='events'||!from||!to||from===to)return;
    const c=new AbortController();
    show(undefined);
    void api<SpanReport>(path+'/interval?'+new URLSearchParams({from,to,basis:'auto'}),{signal:c.signal})
      .then(r=>{if(!c.signal.aborted)show(r);}).catch(()=>{});
    return ()=>c.abort();
  },[from,to,mode,path]);
  if(!to||dates.length<2)return null;
  const events=report?.moments.filter(m=>m.kind!=='news').slice(0,4);
  return <>
    {mode==='shortcuts'?<div className="recent-study">
      <span>从已有日线开始，选择一个区间查看价格与事件。</span>
      {choices.filter(([n])=>dates.length>=n).map(([n,label])=>
        <button type="button" key={n} onClick={()=>launch(dates.at(-n)!,to)}>
          <CalendarRange size={16}/><span>{label}</span><ChevronRight size={16}/>
        </button>)}
      {dates.length<20&&<button type="button" onClick={()=>launch(dates[0],to)}>查看现有的 {dates.length} 个收盘<ChevronRight size={16}/></button>}
    </div>:!!events?.length && <div className="recent-study recent-study--events">
      <header><TrendingUp size={16}/>近期市场与提醒记录 <small>{report?.basis==='adjusted'?'可比价格':'原价'}</small></header>
      {events.map((m,i)=><button type="button" key={m.date+i} onClick={()=>launch(from,to)}>
        <time>{m.date.slice(5)}</time><span>{m.title}</span><ChevronRight size={16}/>
      </button>)}
    </div>}
    {span&&createPortal(<Suspense fallback={<Modal title="读取区间…" onClose={()=>open(undefined)}>正在整理事件…</Modal>}>
      <IntervalDesk target={{path}} initial={span} earliest={dates[0]} latest={to} close={()=>open(undefined)}/>
    </Suspense>,document.body)}
  </>;
}
