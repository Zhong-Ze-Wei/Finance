import {useState,useEffect,useRef,useCallback} from 'react';
import {Sparkles,Bell,Compass,Bookmark,Layers3,History,Search,Check,ChevronRight,ChevronLeft,Scale,SlidersHorizontal,RotateCcw,X,ChartSpline,ArrowDownUp,TrendingUp,Waves,Coins,ChartNoAxesCombined,LoaderCircle} from 'lucide-react';
import type {Channel,Dashboard,Instrument,Position,PositionView} from '../../shared/contracts.ts';
import type {MarketInfo,RefreshStatus} from '../../shared/discovery.ts';
import {templates,type Candidate,type SavedScreen,type ScreenResult,type ScreenSpec,type Template,watchInstrument,describe} from '../../shared/screen.ts';
import {api,json,ApiError,dateTime} from '../api.ts';
import {Modal,ErrorBox} from '../components.tsx';
import {deliveryModes,type ScreenStatus} from '../../shared/subscriptions.ts';
import {track} from '../usage.ts';
import {CompareDetail,ProductCard,ProductDetail,type ProductControls} from './Product.tsx';
import {Filters} from './Filters.tsx';
import Natural from './Natural.tsx';
import Advanced from './Advanced.tsx';
import SubscriptionDialog from './Subscription.tsx';
import {Opportunities} from './Opportunities.tsx';
import Waiting,{type SavedItem} from './Waiting.tsx';
import './discovery.css';
import './opportunities.css';

type Props={dashboard:Dashboard;onAdded:(p:Position,instrument:Instrument)=>void;onOpen:(p:PositionView)=>void;onChannels:()=>void;onChannelSaved:(c:Channel)=>void};
type Catalog={latest:MarketInfo|null;sessions:MarketInfo[];status:RefreshStatus};
const icons=[Layers3,ChartSpline,ArrowDownUp,Coins,TrendingUp,Waves,ChartNoAxesCombined];
const size=12;
type Section='opportunities'|'waiting'|'pro';
function StatusLine({tracking:t}:{tracking?:ScreenStatus}) {
  if(!t)return null;
  const stats=t.phase==='baseline'?'初始名单':(t.phase==='correction'?'修订 · ':'')+t.changed+' 项变化';
  return <small className="etf-status-line" data-blocked={t.blocked || undefined}>
    {t.blocked?'重新确认收件人':!t.active?'已暂停':deliveryModes[t.mode]}
    {t.day?' · '+t.day+' · '+stats+' · '+t.matched+' 项入选':t.active?' · 等待收盘':''}
    {!!t.changed && (t.reviewed?' · 已复核':' · 待复核')}
    {!!t.held && ' · 缺报保留 '+t.held+' 项'}
  </small>;
}
export default function Discovery({dashboard,onAdded,onOpen,onChannels,onChannelSaved}:Props) {
  const [section,navigate]=useState<Section>('opportunities');
  const [strategy,choose]=useState(0);
  const [subscription,subscribe]=useState<SavedScreen>();
  const [waitError,setWaitError]=useState('');
  const [loaded,ready]=useState(false);
  const [template,setTemplate]=useState(templates[0]);
  const [spec,setSpec]=useState(template.spec);
  const [page,setPage]=useState(1);
  const [catalog,setCatalog]=useState<Catalog>();
  const [snapshot,selectSnapshot]=useState('');
  const [result,setResult]=useState<ScreenResult>();
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [message,say]=useState('');
  const [saved,setSaved]=useState<SavedItem[]>([]);
  const listVersion=useRef(0);
  const [current,setCurrent]=useState<SavedScreen>();
  const [name,setName]=useState('');
  const [busy,setBusy]=useState('');
  const [chosen,compare]=useState<Candidate[]>([]);
  const [detail,view]=useState<Candidate>();
  const [opportunityRun,rememberRun]=useState<string>();
  const [dialog,show]=useState<'save'|'saved'|'history'|'compare'|'filters'|'subscription'|'advanced'|'draft'>();
  const [reload,refresh]=useState(0);
  const [prompt,remember]=useState('');
  const [saveError,setSaveError]=useState('');
  const [versions,setVersions]=useState<SavedItem[]>([]);
  const [confirmDelete,askDelete]=useState('');
  const heading=useRef<HTMLDivElement>(null);
  const changed=!!current && JSON.stringify(current.spec)!==JSON.stringify(spec);
  const update=useCallback((next:ScreenSpec)=>{setPage(1);setSpec(next);},[]);
  const loadSaved=useCallback(async(summary=false)=>{
    const version=++listVersion.current;
    const rows=await api<SavedItem[]>(summary?'/screens?summary=waiting':'/screens?summary=1');
    if(version===listVersion.current){setSaved(rows);ready(true);setWaitError('');}
  },[]);
  useEffect(()=>{track('discover');},[]);
  const waitingSnapshot=section==='waiting'?catalog?.latest?.id:undefined;
  const sync=useCallback(()=>{void loadSaved(section==='waiting').catch(e=>setWaitError(e.message));},[loadSaved,section]);
  useEffect(()=>{
    sync();
    if(section!=='waiting')return;
    const timer=setInterval(sync,60_000);
    window.addEventListener('focus',sync);
    return ()=>{clearInterval(timer);window.removeEventListener('focus',sync);};
  },[sync,waitingSnapshot]);
  useEffect(()=>{
    let alive=true;
    const c=new AbortController();
    function status() {
      api<Catalog>('/discovery/catalog',{signal:c.signal}).then(v=>{if(alive)setCatalog(v);}).catch(e=>{if(alive)setError(e.message);});
    }
    status();
    const timer=setInterval(status,60_000);
    return ()=>{alive=false;c.abort();clearInterval(timer);};
  },[reload]);
  const effective=(section==='waiting'?'':snapshot)||catalog?.latest?.id;
  const lastQuery=useRef('');
  useEffect(()=>{
    if(!effective||section!=='pro') return;
    const c=new AbortController();
    setLoading(true);setError('');
    const typing=lastQuery.current!==spec.query;
    lastQuery.current=spec.query;
    const timer=setTimeout(()=>{
      const start=performance.now();
      api<ScreenResult>('/discovery/preview',{...json({spec,page,size,snapshot:effective}),signal:c.signal})
        .then(response=>{
          if(c.signal.aborted)return;
          if(page>1 && !response.groups.length) {setPage(1);return;}
          setResult(response);setLoading(false);track('screen',performance.now()-start);
        }).catch(e=>{
          if(c.signal.aborted)return;
          setError(e instanceof ApiError?e.message:'这次筛选没有完成，请重试。');setLoading(false);setResult(undefined);
        });
    },typing?140:0);
    return ()=>{c.abort();clearTimeout(timer);};
  },[spec,page,effective,reload,section]);
  useEffect(()=>{
    if(!message)return;
    const timer=setTimeout(()=>say(''),3500);return ()=>clearTimeout(timer);
  },[message]);
  useEffect(()=>{compare([]);view(undefined);},[effective]);
  function useTemplate(t:Template) {
    setTemplate(t);setCurrent(undefined);update(structuredClone(t.spec));
  }
  function openScreen(s:SavedScreen) {
    navigate('pro');setCurrent(s);setName(s.name);update(s.spec);show(undefined);askDelete('');
  }
  async function save(replace:boolean) {
    if(busy||!name.trim())return;
    setBusy('save');setSaveError('');
    try {
      const record=replace && current ? await api<SavedScreen>('/screens/'+current.id,json({spec,name,version:current.version},'PATCH'))
        :await api<SavedScreen>('/screens',json({spec,name}));
      listVersion.current++;
      openScreen(record);setSaved(s=>[record,...s.filter(v=>v.id!==record.id)]);
      track('save');say('已保存「'+record.name+'」');
    }catch(e){setSaveError((e as Error).message);}
    finally{setBusy('');}
  }
  async function remove(s:SavedScreen) {
    if(confirmDelete!==s.id) {askDelete(s.id);return;}
    try {
      await api('/screens/'+s.id+'?version='+s.version,{method:'DELETE'});
      if(current?.id===s.id)setCurrent(undefined);
      listVersion.current++;
      setSaved(list=>list.filter(v=>v.id!==s.id));askDelete('');
    }catch(e){setSaveError((e as Error).message);}
  }
  const positions=new Map(dashboard.positions.filter(p=>p.instrument.type==='etf' && p.instrument.market==='cn').map(p=>[p.instrument.priceId.slice(2),p]));
  async function follow(row:Candidate) {
    const existing=positions.get(row.code);
    if(existing) {onOpen(existing);return;}
    if(busy)return;
    const instrument=watchInstrument(row);
    setBusy(row.code);
    try{
      const position=await api<Position>('/positions',json({instrument,holdingEnabled:false}));
      onAdded(position,instrument);track('watch');say('已加入关注 · '+row.name);
    }catch(e){say((e as Error).message);}
    finally{setBusy('');}
  }
  function toggleCompare(row:Candidate) {
    if(chosen.some(x=>x.code===row.code))compare(chosen.filter(x=>x.code!==row.code));
    else if(chosen.length===4)say('一次最多比较四只 ETF。');
    else compare([...chosen,row]);
  }
  const controls:ProductControls={chosen,watched:new Set(positions.keys()),busy,onCompare:toggleCompare,onWatch:follow,onView:view};
  function changePage(page:number) {
    setPage(page);
    heading.current?.scrollIntoView({block:'start',behavior:'instant'});
  }
  const info=catalog?.sessions.find(s=>s.id===effective)??catalog?.latest;
  const delayed=!snapshot&&catalog?.status.phase==='error';
  const findPlan=(plan:ScreenSpec)=>saved.find(s=>JSON.stringify(s.spec)===JSON.stringify(plan));
  function manage(screen:SavedScreen){subscribe(screen);show('subscription');}
  function start(label:string,plan:ScreenSpec){
    manage(findPlan(plan)??{name:label,spec:plan,id:'',version:1,createdAt:'',updatedAt:''});
  }
  function switchSection(next:Section){
    navigate(next);askDelete('');if(next==='waiting')selectSnapshot('');
  }
  const pending=saved.filter(s=>s.tracking?.active&&(s.tracking.blocked||s.tracking.changed&&!s.tracking.reviewed)).length;
  const menu=[['opportunities','发现机会',Compass],['waiting','我的等待',Bell],['pro','专业筛选',SlidersHorizontal]] as const;
  const maxPage=Math.ceil((result?.total??0)/size);
  const filters=<Filters key={(current?.id??template.id)+':'+(current?.version??0)} spec={spec} change={update} advanced={()=>show('advanced')} reset={()=>useTemplate(templates[0])}/>;
  const title=current?.name??template.title;
  return <main className="discover">
    <header className="discover__top">
      <nav aria-label="ETF 工作区" className="discovery-tabs">{menu.map(([key,text,Icon])=>
        <button key={key} aria-pressed={section===key} onClick={()=>switchSection(key)}><Icon size={17}/>{text}
          {key==='waiting'&&pending>0&&<em>{pending}</em>}</button>)}</nav>
      {section!=='waiting'&&<div className="discover__heading">
        <button className="etf-date" onClick={()=>show('history')}><History size={14}/>{info?info.day+' 收盘':'准备数据'}{snapshot?' · 回看':''}</button>
        <button className="button draft-entry" onClick={()=>show('draft')}><Sparkles size={16}/>一句话筛选</button>
      </div>}
        {section==='pro'&&<div className="discover__actions">
        <button className="button" onClick={()=>{setSaveError('');askDelete('');show('saved');void loadSaved(true).catch(e=>setSaveError(e.message));}}><Bookmark size={16}/>我的筛选{saved.length?' · '+saved.length:''}</button>
        <button className="button button--primary" onClick={()=>{setSaveError('');setName(current?.name??(spec.query||title));show('save');}}><Bookmark size={16}/>保存条件</button>
      </div>}
    </header>
    {section!=='pro'&&info&&(!info.complete||delayed)&&<button className="discovery-warning" onClick={()=>{show('history');}}>
      <History size={15}/>{info.day} 收盘 · {info.complete?'最新行情暂未更新':(info.problems[0]||'数据未齐')+'，暂停判断新变化'} <ChevronRight size={14}/></button>}
    {section==='opportunities'&&snapshot&&<button className="etf-caution" onClick={()=>selectSnapshot('')}>正在回看 · 返回最新收盘</button>}
    {section!=='pro'&&waitError&&<button onClick={sync} className="etf-caution">{waitError} · 重试</button>}
    {section==='waiting'&&(loaded?<Waiting items={saved} edit={openScreen} manage={manage} start={start} explore={()=>navigate('opportunities')}/>:<p>正在读取我的等待…</p>)}
    {section==='opportunities'&&!effective&&<button className="button" onClick={()=>refresh(n=>n+1)}>{error||catalog?.status.note||'读取收盘数据…'} · 刷新</button>}
    {effective&&<div hidden={section!=='opportunities'}><Opportunities snapshot={effective} controls={controls} study={(row,run)=>{rememberRun(run);view(row);}} start={start} tracked={p=>!!findPlan(p)?.tracking?.active}
      active={section==='opportunities'} strategy={strategy} choose={choose} refine={plan=>{navigate('pro');useTemplate({id:'draft',title:'自定义筛选',signal:'',spec:plan});}}/></div>}
    {section==='pro'&&<>
    <div className="etf-presets"  role="group" aria-label="选择筛选模板">
      {templates.map((t,i)=>{const Icon=icons[i];return <button key={t.id} aria-pressed={!current&&template.id===t.id} title={t.signal} onClick={()=>useTemplate(t)}>
        <Icon size={17}/>{t.title}</button>;})}
    </div>
    <div className="etf-layout">
      <div className="etf-layout__side">{filters}</div>
      <section className="etf-results">
        <div className="etf-results__bar" ref={heading}>
          <div><h3>{title}{changed?' · 未保存':''}</h3><small role="status">{result?result.total.toLocaleString()+(spec.group?' 个方向':' 只产品')+' · '+result.matched.toLocaleString()+' 只入选':'核对收盘快照'}{loading && <LoaderCircle size={13} className="spin"/>}</small></div>
          <label className="etf-search"><Search size={16}/><input aria-label="过滤产品" placeholder="代码、指数、基金公司" value={spec.query} maxLength={60} onChange={e=>update({...spec,query:e.target.value})}/>{spec.query && <button onClick={()=>update({...spec,query:''})} aria-label="清空过滤"><X size={15}/></button>}</label>
          <div className="etf-segment"><button aria-pressed={spec.group} onClick={()=>update({...spec,group:true})}>按指数</button><button aria-pressed={!spec.group} onClick={()=>update({...spec,group:false})}>逐只看</button></div>
          <button className="button etf-mobile-filter" onClick={()=>show('filters')}><SlidersHorizontal size={16}/>筛选</button>
        </div>
        {current && <div className="etf-active-screen"><span><Check size={15}/>{changed?'编辑中':'已保存'} · v{current.version}</span>
          <button className="etf-link" disabled={changed} title={changed?'请先保存修改':'查看变化或设置订阅'} onClick={()=>manage(current)}><Bell size={15}/>变化与订阅</button><button type="button" onClick={async()=>{
          try{setVersions(await api<SavedScreen[]>('/screens/'+current.id+'/versions'));show('saved');}catch(e){say((e as Error).message);}
        }}>历史条件</button></div>}
        {info && !info.complete && <button className="etf-caution" onClick={()=>show('history')}>已覆盖 {Math.round(info.coverage*1000)/10}% 收盘价 · {info.problems[0]||'部分数据补齐中'}，暂缓变化通知 <ChevronRight size={14}/></button>}
        {snapshot && <button className="etf-caution" onClick={()=>{selectSnapshot('');setPage(1);}}>正在查看已发布的历史条件数据 · 返回最新 <ChevronRight size={14}/></button>}
        {result && <details className="etf-diagnostics" inert={loading}><summary>{current||template.id==='draft'?describe(spec.where,spec):template.signal} · {result.unknown} 只资料不足</summary>
          <p>交易所与关键词匹配 {result.eligible} 只。按界面顺序累计筛选，缺少必要指标的产品单列。</p>
          {result.steps.map((s,i)=><div key={i}><span>{s.name}</span><b>{s.matched} 只</b></div>)}
          {!!result.incomplete?.length && <div className="etf-missing">{result.incomplete.map(row=><button className="etf-link" key={row.code} onClick={()=>view(row)}>
            {row.name} · {row.available?'查看缺项':row.issues.at(-1)}<ChevronRight size={13}/></button>)}</div>}
          {result.warnings.map(w=><p key={w}>{w}</p>)}
          <p>卡片显示代表 ETF 的价格和涨跌。点「研究」查看依据与同指数产品。</p>
        </details>}
        {error && <><ErrorBox message={error}/><button className="button" onClick={()=>refresh(n=>n+1)}>重试</button></>}
        {!error && !result && <div className="etf-wait"><LoaderCircle size={23} className="spin"/><h3>{catalog?.status.note||'读取收盘快照'}</h3>
          {catalog?.status.expected?<span>{catalog.status.completed} / {catalog.status.expected} 项已完成</span>:null}<button className="etf-link" onClick={()=>refresh(n=>n+1)}>刷新进度</button></div>}
        {result && <div className="etf-grid" aria-busy={loading} inert={loading}>{result.groups.map(item=><ProductCard key={item.key} item={item} spec={result.spec} controls={controls}/>)}</div>}
        {result && !loading && !result.total && <div className="etf-wait"><Search/><h3>这组条件暂时没有匹配</h3>
          <span>{result.unknown?'其中 '+result.unknown+' 只缺少必要数据。':'可以放宽门槛，或清空关键词。'}</span>
          <button className="button" onClick={()=>useTemplate(templates[0])}><RotateCcw size={15}/>查看全部方向</button></div>}
        {result && maxPage>1 && <footer className="etf-pagination"><button className="button" disabled={page<=1||loading} onClick={()=>changePage(page-1)}><ChevronLeft size={16}/>上一页</button><span>{page} / {maxPage}</span><button className="button" disabled={page>=maxPage||loading} onClick={()=>changePage(page+1)}>下一页<ChevronRight size={16}/></button></footer>}
      </section>
    </div>
    </>}
    {section!=='waiting'&&!!chosen.length && <div className="etf-tray">{chosen.map(r=><button key={r.code} onClick={()=>toggleCompare(r)}>{r.name}<X size={13}/></button>)}
      <button className="button button--primary" disabled={chosen.length<2} onClick={()=>show('compare')}><Scale size={15}/>{chosen.length<2?'再选一只':'开始对比 · '+chosen.length}</button></div>}
    {dialog==='draft' && <Natural enabled={dashboard.settings.ai.enabled} snapshot={effective} initial={prompt} remember={remember}
      close={()=>show(undefined)} apply={s=>{navigate('pro');useTemplate({id:'draft',title:'自定义筛选',signal:describe(s.where,s),spec:s});show(undefined);}}/>}
    {dialog==='advanced' && <Advanced spec={spec} snapshot={effective} saved={saved} close={()=>show(undefined)} apply={next=>{update(next);show(undefined);}}/>}
    {dialog==='subscription' && subscription && <SubscriptionDialog screen={subscription} dashboard={dashboard} onChannels={onChannels} onChannelSaved={onChannelSaved}
      close={()=>{show(undefined);sync();}} done={s=>{show(undefined);say(s);if(section==='opportunities')switchSection('waiting');else sync();}}/>}
    {dialog==='compare' && <CompareDetail controls={controls} close={()=>show(undefined)}/>}
    {detail && effective && <ProductDetail initial={detail} snapshot={effective} controls={controls} run={section==='pro'?result?.runId:opportunityRun} close={()=>view(undefined)}/>}
    {dialog==='filters' && <Modal title="筛选" onClose={()=>show(undefined)} className="modal--filter">{filters}<button className="button button--primary" onClick={()=>show(undefined)}>查看 {result?.total??''} 项结果</button></Modal>}
    {dialog==='history' && <Modal title="收盘快照" subtitle="按当时已经计算并发布的数据重新筛选" onClose={()=>show(undefined)} variant="center">
      {delayed&&<p>{catalog?.status.note}</p>}
      {info && <p>{info.adjusted} 只具有可比价格 · {info.mapped} 只已知跟踪指数名称 · {info.relative??'—'} 只可与指数比较近 60 日表现。{info.problems.join('，')}</p>}
      <div className="etf-list">{catalog?.sessions.map((s,i)=><button key={s.id} onClick={()=>{if(section==='waiting')navigate('opportunities');selectSnapshot(i===0?'':s.id);setPage(1);show(undefined);}}>
        <b>{s.day} · v{s.revision} {i===0?'最新':''}</b><small>{dateTime(s.publishedAt)} 发布 · {s.complete?'已核对':'部分覆盖'}</small></button>)}</div>
    </Modal>}
    {dialog==='save' && <Modal title="保存筛选条件" variant="center" onClose={()=>show(undefined)}>
      <form className="etf-save" onSubmit={e=>{e.preventDefault();void save(false);}}><label>名称<input value={name} maxLength={48} autoFocus required onChange={e=>setName(e.target.value)}/></label>
      <p>{describe(spec.where,spec)}</p><p className="etf-note">保存后可单独订阅变化。{current?'更新原筛选会关闭旧订阅，请在保存后重新订阅。':''}</p><ErrorBox message={saveError}/>
      <div>{current&&<button type="button" disabled={!!busy||!name.trim()} className="button" onClick={()=>void save(true)}>更新原筛选</button>}
        <button className="button button--primary" disabled={!!busy||!name.trim()}>{current?'另存一份':'保存'}</button></div></form>
    </Modal>}
    {dialog==='saved' && <Modal title={versions.length?'历史条件':'我的筛选'} variant="center" onClose={()=>{show(undefined);setVersions([]);}}>
      <ErrorBox message={saveError}/><div className="etf-list">{!saved.length&&<p>尚未保存筛选。设置条件后点「保存条件」。</p>}
        {(versions.length?versions:saved).map(s=><div key={s.id+':'+s.version}><button onClick={()=>{
          if(versions.length && current){update(s.spec);setVersions([]);show(undefined);}
          else openScreen(s);
        }}><b>{s.name} · v{s.version}</b><span>{describe(s.spec.where,s.spec)}</span>{!versions.length&&<StatusLine tracking={s.tracking}/>}</button>
          {!versions.length && <button className="etf-link" onClick={()=>{openScreen(s);manage(s);}}><Bell size={15}/>{s.tracking?.active?'查看变化':'订阅'}</button>}
          {!versions.length && <button className="etf-link" onClick={()=>void remove(s)}>{confirmDelete===s.id?'确认删除并停订':'删除'}</button>}</div>)}</div>
    </Modal>}
    {message && <div className="etf-toast" role="status">{message}</div>}
  </main>;
}
