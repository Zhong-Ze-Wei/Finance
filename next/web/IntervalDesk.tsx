import {useEffect,useState,useRef} from 'react';
import {ArrowUp,ArrowUpRight,CalendarRange,Clock3,LoaderCircle,MessagesSquare,Newspaper} from 'lucide-react';
import type {IntervalTarget,Moment,Span,SpanReport} from '../shared/interval.ts';
import {api,formatPrice,json,signed} from './api.ts';
import {Modal} from './Modal.tsx';
import {track} from './usage.ts';
import './interval-desk.css';

const captions={news:'报道',move:'价格',alert:'提醒',screen:'筛选',action:'基金事件'} as const;
const suggestions=['这段行情分成几个阶段？','波动较大的日子有什么报道？','哪些变化可能来自分红或折算？'];
function Summary({prices:p}:{prices:NonNullable<SpanReport['prices']>}) {
  const v=p.series.map(v=>v.close),lo=Math.min(...v),hi=Math.max(...v);
  const path=v.map((n,i)=>(i?'L':'M')+(i*500/Math.max(1,v.length-1)).toFixed(1)+','+(hi===lo?24:46-43*(n-lo)/(hi-lo)).toFixed(1)).join(' ');
  return <div className="span-summary">
    <div className="span-summary__trend"><small>{p.count} 个收盘</small>
      <b>{formatPrice(p.start)} → {formatPrice(p.finish)}</b>
      <svg aria-hidden viewBox="0 0 500 50" preserveAspectRatio="none"><path d={path} fill="none" stroke="var(--accent)" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/></svg>
    </div>
    <div><small>收盘涨跌</small><strong style={{color:p.change==null?'var(--muted)':p.change>=0?'var(--positive)':'var(--negative)'}}>{p.change==null?'—':signed(p.change)+'%'}</strong></div>
    <div><small>最大收盘回撤</small><strong>{p.drawdown==null?'—':signed(p.drawdown)+'%'}</strong>
      {p.fromPeak && <small>{p.fromPeak} → {p.toTrough}</small>}</div>
    <div><small>最高</small><strong>{formatPrice(p.max)}</strong><small>{p.highDay}</small></div>
    <div><small>最低</small><strong>{formatPrice(p.min)}</strong><small>{p.lowDay}</small></div>
  </div>;
}
function Journal({report:r}:{report:SpanReport}) {
  const [kind,choose]=useState<Moment['kind']|'all'>('all');
  const [limit,more]=useState(14);
  const rows=r.moments.filter(m=>kind==='all'||m.kind===kind);
  return <section className="span-journal">
    <h3><Newspaper size={19}/>这段时间发生了什么</h3>
    <div className="span-switch">
      {(['all','news','move','action','alert','screen'] as const).map(k=>{
        const count=k==='all'?r.moments.length:r.moments.filter(x=>x.kind===k).length;
        return (count||k==='all')?<button key={k} aria-pressed={k===kind} onClick={()=>{choose(k);more(14);}}>{k==='all'?'全部':captions[k]} {count}</button>:null;
      })}
    </div>
    {r.news.oldest && <small>新闻档案范围 {r.news.oldest} 至 {r.news.latest}。本段收录 {r.news.count} 条{r.news.shown<r.news.count?'，列出最近 '+r.news.shown+' 条':''}。</small>}
    {!rows.length&&<p className="muted">本段暂无可列出的事件。</p>}
    <div className="span-journal__list" tabIndex={0} aria-label="区间事件列表">
      {rows.slice(0,limit).map((m,i)=><article key={i} data-kind={m.kind}>
        <header><b>{captions[m.kind]}</b><time>{m.date}</time>{m.late&&<span>后补</span>}</header>
        {m.url?<a target="_blank" rel="noreferrer" href={m.url} onClick={()=>track('news')}>{m.title} <ArrowUpRight size={14}/></a>:<strong>{m.title}</strong>}
        {m.note && <p>{m.note}</p>}
        {m.source && <small>{m.source}</small>}
      </article>)}
      {limit<rows.length && <button className="text-button" onClick={()=>more(n=>n+20)}>再看 {Math.min(20,rows.length-limit)} 条</button>}
    </div>
  </section>;
}
type Props={target:IntervalTarget;initial:Span;earliest:string;latest:string;close:()=>void};
export default function IntervalDesk({target,initial,earliest,latest,close}:Props) {
  const [dates,setDates]=useState(initial);
  const [span,apply]=useState(initial);
  const [then,filter]=useState(false);
  const [report,setReport]=useState<SpanReport>();
  const [err,setError]=useState('');
  const [q,ask]=useState('');
  const [busy,setBusy]=useState(false);
  const [answer,say]=useState<{q:string;answer:string}>();
  const [aiError,setAiError]=useState('');
  const req=useRef<AbortController|null>(null);
  const field=useRef<HTMLTextAreaElement>(null);
  const basis=target.basis??'raw';
  const known=then?'then':'all';
  const path=target.path+'/interval';
  useEffect(()=>{
    const c=new AbortController();
    req.current=c;
    setReport(undefined);setError('');setAiError('');say(undefined);setBusy(false);
    api<SpanReport>(path+'?'+new URLSearchParams({...span,basis,known}),{signal:c.signal})
      .then(v=>{if(!c.signal.aborted)setReport(v);})
      .catch(e=>{if(!c.signal.aborted)setError(e.message);});
    return ()=>c.abort();
  },[span,basis,known,path]);
  const dirty=dates.from!==span.from || dates.to!==span.to;
  async function submit(){
    const signal=req.current?.signal;
    if(!report?.ai||busy||!q.trim()||!signal||signal.aborted||dirty)return;
    setBusy(true);setAiError('');track('ask');
    try{
      const r=await api<{answer:string}>(path+'/ask',{...json({question:q.trim().replace(/\s+/g,' '),span:{...span,basis,known}}),signal});
      if(!signal.aborted){say({q,answer:r.answer});ask('');}
    }catch(e){if(!signal.aborted)setAiError((e as Error).message);}
    finally{if(!signal.aborted)setBusy(false);}
  }
  return <Modal title={report?report.name+' · 区间复盘':'区间复盘'} onClose={close} variant="center" className="modal--interval" wide>
    <form className="span-period" onSubmit={e=>{e.preventDefault();apply({...dates});}}>
      <CalendarRange size={18}/>
      <input type="date" required min={earliest} max={dates.to||latest} value={dates.from} aria-label="区间开始" onChange={e=>setDates({...dates,from:e.target.value})}/>
      <span>至</span>
      <input type="date" required min={dates.from||earliest} max={latest} value={dates.to} aria-label="区间结束" onChange={e=>setDates({...dates,to:e.target.value})}/>
      {(dirty||err)&&<button className="button button--primary">{err?'重试':'更新区间'}</button>}
      <label className="checkbox"><input type="checkbox" checked={then} onChange={e=>filter(e.target.checked)}/><Clock3 size={15}/>只看截至当日已收录的新闻</label>
    </form>
    {err?<p role="alert" className="notice">{err}</p>:!report?<p role="status">正在整理行情和事件…</p>:<>
      {report.prices && <Summary prices={report.prices}/>}
      <p className="span-context">{report.symbol} · {basis==='raw'?'原价':'可比价格'} · {report.currency} · {report.timezone}　{report.notes.join(' ')}</p>
      <div className="span-body">
        <section className="span-qa">
          <h3><MessagesSquare size={20}/>问这段行情</h3>
          {answer?<div className="span-answer"><b>{answer.q}</b><p>{answer.answer}</p></div>:
            <div className="span-prompts">
              <b>{report.name} 这段时间有哪些值得复盘的变化？</b>
              {suggestions.filter((_,i)=>i!==2||report.moments.some(m=>m.kind==='action')).map(s=><button key={s} onClick={()=>{ask(s);field.current?.focus();}}>{s}<ArrowUpRight size={15}/></button>)}
            </div>}
          {aiError && <p role="alert" className="notice">{aiError}</p>}
          <form onSubmit={e=>{e.preventDefault();void submit();}}>
            <textarea maxLength={600} rows={3} ref={field} value={q} disabled={busy||!report.ai} aria-label="向 AI 提问" placeholder={report.ai?'结合区间行情与档案提问…':'在设置中启用 AI 后可以提问'} onChange={e=>ask(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submit();}}}/>
            <footer><small>{dirty?'请先更新区间':busy?'正在阅读区间资料…':'只引用本段行情和档案，不联网检索'}</small>
              <button disabled={!report.ai||!q.trim()||busy||dirty} className="button button--primary" aria-label="发送问题">{busy?<LoaderCircle className="spin" size={17}/>:<ArrowUp size={18}/>}</button></footer>
          </form>
        </section>
        <Journal report={report}/>
      </div>
    </>}
  </Modal>;
}
