import {useEffect,useState} from 'react';
import {ArrowRight,ArrowUpRight,BellPlus,Check,ChevronDown,ChevronLeft,ChevronRight,ChevronsUpDown,Layers,Search,X} from 'lucide-react';
import {opportunityTemplates,type Candidate,type MatchGroup,type OpportunityResult,type ScreenSpec} from '../../shared/screen.ts';
import {formatFactor,type Factor} from '../../shared/discovery.ts';
import {api,json} from '../api.ts';
import {ErrorBox} from '../components.tsx';
import {track} from '../usage.ts';
import {Compare,MiniLine,Watch,type ProductControls} from './Product.tsx';

export const paths=[
  {title:'长期低位',label:'三年价格分位',note:'价格处于近三年底部 25%',condition:'三年价格分位 ≤ 25% · 20 日成交额中位数 ≥ 1000万',field:'rank756'},
  {title:'回撤后企稳',label:'距一年高点',note:'回撤后重新站上 60 日线',condition:'距一年高点回落 ≥ 15% · 连续 2 日以上站上 60 日线 · 20 日成交额中位数 ≥ 3000万',field:'dd252'},
  {title:'低费率',label:'管理费＋托管费',note:'兼顾费率与持续成交',condition:'管理费与托管费合计 ≤ 0.3% · 20 日成交额中位数 ≥ 3000万',field:'fee'},
] as const;

export function StrategyMark({index}:{index:number}) {
  const path=[
    'M-4 16 Q22 12 41 37 T90 56 T157 18',
    'M-4 37 Q15 10 38 44 T85 50 T156 4',
    'M-4 54 C25 60 41 13 74 28 S120 51 154 14',
  ][index];
  return <svg className="strategy-mark" viewBox="0 0 150 90" fill="none" aria-hidden="true">
    {Array.from({length:11},(_,i)=><path key={i} d={path} transform={'translate(0 '+(i*4-9)+')'} stroke="currentColor" strokeWidth={i===2?2.3:1} opacity={i===2?1:.55-i*.04}/>)}
  </svg>;
}
export type StartWatch=(name:string,spec:ScreenSpec)=>void;
type Props={snapshot?:string;study:(r:Candidate,run:string)=>void;controls:ProductControls;start:StartWatch;tracked:(s:ScreenSpec)=>boolean;
  refine:(s:ScreenSpec)=>void;active:boolean;strategy:number;choose:(i:number)=>void;};
const size=5;
const pct=(n:number)=>Number(n.toFixed(2))+'%';
const groupName=(g:MatchGroup)=>g.representative.benchmark||g.representative.name;
function range(g:MatchGroup,key:Factor) {
  const a=[g.representative,...g.also].map(x=>x.values[key]!).filter(Number.isFinite);
  if(!a.length)return '暂无';
  const low=pct(Math.min(...a)),high=pct(Math.max(...a));
  return low===high?low:low+' ～ '+high;
}
export function Opportunities({snapshot,study,controls,start,tracked,refine,active,strategy,choose}:Props) {
  const [query,search]=useState('');
  const [page,go]=useState(1);
  const [key,pick]=useState('');
  const [fee,order]=useState(false);
  const [expanded,expand]=useState(false);
  const [list,toggle]=useState(false);
  const [error,fail]=useState('');
  const [retry,reload]=useState(0);
  const [reply,setReply]=useState<{id:string;data:OpportunityResult}>();
  const preset=opportunityTemplates[strategy],path=paths[strategy];
  const id=JSON.stringify({strategy:preset.id,snapshot,query:query.trim(),page,size});
  const result=reply?.id===id?reply.data:undefined;
  useEffect(()=>{
    if(!snapshot||!active||result)return;
    const c=new AbortController();
    fail('');
    const timeout=setTimeout(()=>{
      const start=performance.now();
      api<OpportunityResult>('/discovery/opportunities',{...json(JSON.parse(id)),signal:c.signal}).then(data=>{
        if(c.signal.aborted)return;
        if(data.page>1&&!data.groups.length){go(1);return;}
        setReply({id,data});track('screen',performance.now()-start);
      }).catch(e=>{if(!c.signal.aborted)fail(e.message);});
    },query.trim()?150:0);
    return ()=>{clearTimeout(timeout);c.abort();};
  },[id,snapshot,query,active,retry,result]);
  const groups=result?.groups??[];
  const current=groups.find(g=>g.key===key)??groups[0];
  const max=Math.ceil((result?.total??0)/size);
  const products=current?[current.representative,...current.also].sort((a,b)=>
    (fee?(a.values.fee??Infinity)-(b.values.fee??Infinity):0)||(b.values.med20??0)-(a.values.med20??0)): [];
  function reset(i:number=strategy){
    choose(i);go(1);pick('');order(i===2);expand(false);toggle(false);
  }
  function selectPage(n:number){go(n);pick('');expand(false);}
  const plan={...preset.spec,query:query.trim()};
  return <div className="opps">
    <div className="opps-paths">{paths.map((p,i)=><button className={'path path--'+i} key={p.field} aria-pressed={i===strategy} onClick={()=>reset(i)}>
      <StrategyMark index={i}/><strong>{p.title} <span>{result?.counts[opportunityTemplates[i].id]??'…'}</span></strong>
      <small>{p.note}</small></button>)}</div>
    <div className="opps-tools">
      <div className="opps-criteria"><span>{path.condition}</span><button className="etf-link" onClick={()=>refine(plan)}>调整条件 <ArrowUpRight size={14}/></button></div>
      <button className="button button--primary" disabled={!result} onClick={()=>start((query.trim()?query.trim()+' · ':'')+path.title,plan)}>
        {tracked(plan)?<Check size={16}/>:<BellPlus size={16}/>}{tracked(plan)?'管理跟踪':'跟踪这组条件'}</button>
    </div>
    <div className="opps-body">
      <aside className={'directions'+(list?' directions--open':'')}>
        <div className="dir-header"><h3><Layers size={16}/> {result?result.total+' 个方向':'筛选方向'}</h3>
          <button className="dir-fold" onClick={()=>toggle(!list)} aria-expanded={list}>{list?'收起':'切换方向'}<ChevronsUpDown size={15}/></button>
          <label className="etf-search"><Search size={15}/><input value={query} aria-label="搜索方向或产品" placeholder="指数、代码、基金公司" maxLength={60}
            onChange={e=>{search(e.target.value);selectPage(1);toggle(true);}}/>{query&&<button onClick={()=>{search('');selectPage(1);}} aria-label="清空搜索"><X size={14}/></button>}</label></div>
        <div className="dir-items">{groups.map(g=><button className="dir-item" key={g.key} aria-pressed={g===current}
            onClick={()=>{pick(g.key);toggle(false);expand(false);}}>
          <span><b>{groupName(g)}</b><small>{g.count} 只符合 · {path.label} {range(g,path.field)}</small></span><ChevronRight size={16}/>
        </button>)}
        {max>1&&<div className="dir-paging"><button aria-label="上一页方向" disabled={page<=1} onClick={()=>selectPage(page-1)}><ChevronLeft size={16}/></button>
        <span>{page} / {max}</span><button aria-label="下一页方向" disabled={page>=max} onClick={()=>selectPage(page+1)}><ChevronRight size={16}/></button></div>}</div>
      </aside>
      <section className="opps-detail" aria-busy={!result&&!error}>
      {!result? <div className="etf-wait">{error?<><ErrorBox message={error}/><button className="button" onClick={()=>reload(n=>n+1)}>重新加载</button></>:<span>正在核对收盘数据…</span>}</div>:
        !current?<div className="etf-wait"><Search/><h3>没有符合的方向</h3><span>可以调整条件，或跟踪下一次入选。</span>
        {query&&<button className="button" onClick={()=>{search('');selectPage(1);}}>清空关键词</button>}</div>:
        <div key={current.key} className="opps-group">
          <div className="opps-head"><div><h2>{groupName(current)}</h2>
            <p>同指数共 {current.related} 只 ETF，<b>{current.count} 只符合{query.trim()?'搜索与筛选':'条件'}</b></p></div>
            {products.length>1&&<div className="etf-segment"><button aria-pressed={!fee} onClick={()=>order(false)}>成交额优先</button>
              <button aria-pressed={fee} onClick={()=>order(true)}>低费率优先</button></div>}</div>
          {(expanded?products:products.slice(0,3)).map(r=><Opportunity key={r.code} row={r} strategy={strategy}
            start={start} tracked={tracked} controls={{...controls,onView:row=>study(row,result.runId)}}/>)}
          {products.length>3&&<button className="opps-more" onClick={()=>expand(!expanded)}>{expanded?'收起产品':'再看 '+(products.length-3)+' 只符合的 ETF'}<ChevronDown size={15}/></button>}
        </div>}
      </section>
    </div>
  </div>;
}

function Opportunity({row:r,strategy,controls,start,tracked}:Pick<Props,'strategy'|'controls'|'start'|'tracked'>&{row:Candidate}){
  const v=r.values,metric=paths[strategy];
  const wait={...opportunityTemplates[1].spec,query:r.code,group:false};
  const matches=tracked(wait);
  const met=v.dd252!=null&&v.dd252<=-15&&v.above60!=null&&v.above60>=2&&v.med20!=null&&v.med20>=3000;
  return <article className="opps-fund">
    <button className="opps-main" onClick={()=>controls.onView(r)} aria-label={'研究 '+r.name}>
      <span className="opps-name"><b>{r.name}<ArrowUpRight size={14}/></b><small>{r.code} · {r.venue==='SSE'?'沪市':'深市'}</small></span>
      <span className="opps-graph"><MiniLine values={r.trail}/></span>
      <span className="opps-evidence"><small>{metric.label}</small><strong>{pct(v[metric.field]!)}</strong></span>
    </button>
    <div className="opps-facts">
      <span>20 日成交额中位数 <b>{formatFactor('med20',v.med20)}</b></span>
      {strategy!==2&&<span>管理＋托管 <b>{v.fee==null?'暂无':pct(v.fee)}</b></span>}
      {strategy===1&&<span>站上 60 日线 <b>{v.above60} 天</b></span>}
      <div>{strategy===0&&<button className="etf-link wait-one" onClick={()=>start(r.name+' · 等企稳',wait)}>{matches?'查看等待':met?'跟踪企稳':'等企稳'}<ArrowRight size={13}/></button>}
      <Compare row={r} controls={controls}/><Watch row={r} controls={controls}/></div>
    </div>
  </article>;
}
