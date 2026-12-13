import {useEffect,useRef,useState} from 'react';
import {ArrowRight,ArrowUpRight,Check,LoaderCircle,Sparkles} from 'lucide-react';
import {type ScreenSpec,labelOf,describe} from '../../shared/screen.ts';
import {examples,type ScreenDraft} from '../../shared/screen-draft.ts';
import {venues,categories} from '../../shared/discovery.ts';
import {Modal} from '../Modal.tsx';
import {api,json} from '../api.ts';
import {track} from '../usage.ts';

export default function Natural({enabled,snapshot,close,apply,initial,remember}:{
  enabled:boolean;snapshot?:string;close:()=>void;apply:(spec:ScreenSpec)=>void;initial:string;remember:(s:string)=>void;
}) {
  const [value,write]=useState(initial);
  const [draft,preview]=useState<ScreenDraft>();
  const [error,fail]=useState('');
  const [busy,setBusy]=useState(false);
  const [useAi,toggle]=useState(enabled);
  const field=useRef<HTMLTextAreaElement>(null);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  function put(s:string){write(s);remember(s);fail('');preview(undefined);}
  async function run(force=false){
    if(!value.trim()||busy)return;
    setBusy(true);fail('');preview(undefined);
    const c=new AbortController();
    request.current=c;
    const start=performance.now();
    try{
      const r=await api<ScreenDraft>('/discovery/drafts',{...json({prompt:value.trim().replace(/\s+/g,' '),snapshot,method:force?'ai':useAi?'auto':'local'}),signal:c.signal});
      if(!c.signal.aborted){preview(r);track('draft',performance.now()-start);}
    }catch(e){if(!c.signal.aborted)fail((e as Error).message);}
    finally{if(!c.signal.aborted)setBusy(false);}
  }
  const spec=draft?.spec,stats=draft?.availability;
  return <Modal title="一句话筛选 ETF" variant="center" onClose={close} className="modal--draft">
    <div className="draft-body">
      <form onSubmit={e=>{e.preventDefault();void run();}}>
        <textarea ref={field} disabled={busy} aria-label="描述要找的 ETF" placeholder="例如，最近三年价格分位低于 20%，按成交额取前 5 名" autoFocus rows={3}
          maxLength={500} value={value} onChange={e=>put(e.target.value)} onKeyDown={e=>{if(!e.nativeEvent.isComposing && e.key==='Enter'&&!e.shiftKey){e.preventDefault();void run();}}}/>
        <footer>{enabled?<label className="checkbox"><input type="checkbox" disabled={busy} checked={useAi} onChange={e=>toggle(e.target.checked)}/>复杂表达用 AI</label>:<small>本地解析模式</small>}
          <button disabled={!value.trim()||busy} className="button button--primary">{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>}{busy?'正在试算…':'生成条件'}</button>
        </footer>
      </form>
      <small>优先在本地识别。{useAi?'调用 AI 时只发送这段描述与可选指标。':''}生成草稿不会保存、关注或发送通知。</small>
      {error&&<div className="notice" role="alert">{error}</div>}
      {!draft&&!busy&&<div className="draft-examples">
        <b>试试这些问法</b>
        {examples.map(s=><button key={s} onClick={()=>{put(s);field.current?.focus();}}>{s}<ArrowUpRight size={15}/></button>)}
      </div>}
      {draft&&<section className="draft-preview">
        <header><b>{draft.origin==='local'?'本地解析':'AI 草稿'}</b>
          {draft.origin==='local'&&useAi&&spec&&<button className="etf-link" onClick={()=>void run(true)}>用 AI 再生成一次</button>}</header>
        {draft.issues.map((s,i)=><p key={i} role="alert">{s}</p>)}
        {spec && <>
          <small>{spec.venues.map(v=>venues[v]).join('、')} · {spec.categories.map(c=>categories[c]).join('、')||'全部方向'} · {spec.group?'合并同指数':'逐只比较'} {spec.query?'· 包含 '+spec.query:''}</small>
          <p>{describe(spec.where,spec)}</p>
          {spec.formulas.map(f=><p key={f.key}>{f.name} = {f.formula}</p>)}
          <p>按{labelOf(spec.sort.field,spec)}{spec.sort.order==='desc'?'从高到低':'从低到高'}
            {spec.top?'，'+({category:'各方向',index:'各指数',universe:'全部结果'}[spec.top.by])+'前 '+spec.top.n+' 名':''}</p>
        </>}
        {draft.assumptions.map((s,i)=><small key={i}>{s}</small>)}
        {stats&&<div className="draft-match"><b>{stats.day} · 找到 {stats.count} 项</b>
          <span>{stats.examples.join('、') || '可以回到输入框调整门槛'}</span>
          <small>缺少必要数据 {stats.unknown} 只。{stats.warnings.join(' ')}</small>
        </div>}
      </section>}
      {spec&&<button type="button" className="button button--primary" onClick={()=>apply(spec)}><Check size={16}/>应用到筛选器 <ArrowRight size={15}/></button>}
    </div>
  </Modal>;
}
