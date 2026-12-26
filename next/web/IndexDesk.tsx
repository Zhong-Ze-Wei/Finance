import { ChannelIcon } from './ChannelCatalog.tsx';
import { useEffect, useState } from 'react';
import { Bell, ChevronRight, Eye, EyeOff, Pencil, SlidersHorizontal } from 'lucide-react';
import { Decimal } from 'decimal.js';
import type { Channel, Delivery } from '../shared/contracts.ts';
import { benchmarks, benchmark, inferBenchmark, estimateBasis, ladder, reference, type IndexBoard, type IndexPlan, type IndexTape, type Level } from '../shared/index-plans.ts';
import { api, colorClass, formatNumber, json, signed } from './api.ts';
import { PortfolioCurve, shortDay } from './PortfolioCurve.tsx';
import { IndexPlanEditor, distance } from './IndexPlanEditor.tsx';
import type { PortfolioRow } from './portfolio.ts';

type Props={
  rows:PortfolioRow[];
  selected:string;
  select:(id:string)=>void;
  plans:IndexPlan[];
  channels:Channel[];
  saved:(text:string)=>void;
  masked:boolean;
  toggleMask:()=>void;
  detail:(row:PortfolioRow)=>void;
};
const deliveryText:Record<Delivery['status'],string>={
  pending:'等待发送',sending:'正在发送',preview:'本地预览',accepted:'服务已受理',failed:'发送失败',unknown:'投递待核对',
};
function levelStatus(level:Level,plan?:IndexPlan) {
  if(!plan)return '试算';
  if(level.hit)return level.hit.delivery?deliveryText[level.hit.delivery]:'已到达';
  return plan.enabled?'监测中':'已暂停';
}
function pointList(focus:string,rows:PortfolioRow[],plans:IndexPlan[]) {
  const grouped=new Map<string,PortfolioRow[]>();
  for(const row of rows) {
    const index=row.instrument.currency==='CNY' && (row.fund||row.instrument.type==='etf') && inferBenchmark(row.instrument.name);
    if(!index)continue;
    const list=grouped.get(index.code)??[];
    grouped.set(index.code,[...list,row]);
  }
  const value=(list:PortfolioRow[])=>list.reduce((n,r)=>n+Number(r.marketValue),0);
  const codes=[...grouped].sort((a,b)=>value(b[1])-value(a[1])).map(([code])=>code);
  for(const plan of plans)if(!codes.includes(plan.id))codes.push(plan.id);
  const current=benchmark(focus)?.code??codes[0]??benchmarks[0].code;
  if(!codes.includes(current))codes.push(current);
  return {codes,current,grouped,unmatched:rows.filter(row=>![...grouped.values()].some(list=>list.includes(row)))};
}

function Axis({levels,basis,price}:{levels:Level[];basis?:string;price:string}) {
  const values=[Number(price),...levels.map(l=>Number(l.point)),...(basis?[Number(basis)]:[])];
  const low=Math.min(...values),high=Math.max(...values);
  const offset=(n:string)=>8+84*(Number(n)-low)/Math.max(.01,high-low);
  const x=(n:string)=>offset(n)+'%';
  const crowded=(level:Level)=>levels.some(other=>other!==level&&Math.abs(offset(level.point)-offset(other.point))<4);
  return <div className="pf-axis" aria-hidden="true">
    <div className="pf-track"/>
    {levels.map((level,i)=><span key={level.id} className="pf-pin" data-hit={level.hit?'yes':undefined} style={{left:x(level.point)}}><i/>{!crowded(level)&&'0'+(i+1)}</span>)}
    <span className="pf-mark" style={{left:x(price)}}><b>当前 {formatNumber(price)}</b><i/></span>
    {basis && <span className="pf-mark pf-basis-mark" style={{left:x(basis)}}><i/><b>≈ {formatNumber(basis)} 回本</b></span>}
  </div>;
}

function displayBasis(tape?:IndexTape,plan?:IndexPlan) {
  return plan?.basis??(tape?.rows.length?'close':'market');
}
function tickLabel(tape?:IndexTape,plan?:IndexPlan) {
  if(!tape)return '…';
  const price=reference(tape,displayBasis(tape,plan))?.price??tape.rows[0]?.close;
  return price?formatNumber(price):'暂无';
}
function nextPoint(plan?:IndexPlan,tape?:IndexTape) {
  if(!plan || !tape)return;
  const price=reference(tape,plan.basis)?.price;
  if(!price || !plan.enabled)return;
  const remaining=plan.levels.filter(l=>!l.hit);
  const delta=(l:Level)=>Math.abs(Number(l.point)-Number(price));
  const closest=remaining.sort((a,b)=>delta(a)-delta(b))[0];
  return closest?distance(price,closest.point):undefined;
}
export default function IndexDesk({rows,selected,select,plans,channels,saved,masked,toggleMask,detail}:Props) {
  const [editing,edit]=useState('');
  const {codes,current,grouped,unmatched}=pointList(editing||selected,rows,plans);
  const [board,show]=useState<IndexBoard>();
  const [failure,fail]=useState('');
  const [retry,refresh]=useState(0);
  const [busy,pending]=useState(false);
  const key=codes.join(','),versions=plans.map(p=>p.version).join(',');
  useEffect(()=>{
    const request=new AbortController();
    let working=false;
    async function read(){
      if(working)return;
      working=true;
      try {
        const result=await api<IndexBoard>('/index-board',{...json({codes:key.split(',')}),signal:request.signal});
        if(!request.signal.aborted){show(result);fail('');}
      } catch(e){if(!request.signal.aborted)fail((e as Error).message);}
      finally {working=false;}
    }
    void read();
    const visible=()=>{if(document.visibilityState==='visible')void read();};
    const timer=window.setInterval(visible,30000);
    document.addEventListener('visibilitychange',visible);
    return ()=>{request.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[key,retry,versions]);
  const index=benchmark(current)!;
  const held=grouped.get(current)??[];
  const tape=board?.tapes.find(t=>t.id===current);
  const activePlans=board?.plans??plans;
  const plan=activePlans.find(p=>p.id===current);
  const otherBudget=activePlans.filter(p=>p.enabled && p.id!==current).flatMap(p=>p.levels)
    .reduce((sum,l)=>sum+(!l.hit&&l.direction==='down'?Number(l.amount??0):0),0);
  const funds=held.flatMap(row=>row.fund?[row.fund]:[]);
  const validFunds=funds.length===held.length && funds.every(f=>f.checkedAt&&Date.now()-Date.parse(f.checkedAt)<=90*60000 &&
    Date.now()-Date.parse(f.nav.day)<=14*86400000);
  const basis=tape && validFunds && !masked?estimateBasis(funds,tape):undefined;
  const last=tape?.rows[0];
  const source=displayBasis(tape,plan);
  const live=tape?.trading?reference(tape,'market'):undefined;
  const quote=source==='market'?live:undefined;
  const price=quote?.price??last?.close;
  const prior=quote?(tape?.stale?undefined:last?.close):tape?.rows[1]?.close;
  const change=price&&prior?(Number(price)/Number(prior)-1)*100:null;
  const fresh=!!tape && !failure && !!reference(tape,source);
  const recent=tape?.rows.slice(0,20).map(p=>Number(p.close))??[];
  const trial:Level[]=price?ladder(price,4,3,'').map((l,i)=>({...l,id:'trial'+i})):[];
  const levels=plan?.levels??trial;
  const destination=channels.find(c=>c.id===plan?.channelId);
  const unmatchedChannel=!!plan?.channelId && (!destination?.enabled||destination.version!==plan.channelVersion);
  const amount=held.reduce((n,r)=>n.plus(r.marketValue??0),new Decimal(0));
  const missing=held.some(r=>r.marketValue===null);
  const timeline=[
    ...levels.map((l,i)=>({id:l.id,point:l.point,label:(l.direction==='down'?'跌至':'涨至')+' · '+(i+1)+' 档',
      status:levelStatus(l,plan),amount:l.amount,hit:l.hit})),
    ...(price?[{id:'current',point:price,label:quote?'盘中':fresh?'最新收盘':'上次收盘',status:fresh?'当前':'待更新'}]:[]),
    ...(basis?[{id:'cost',point:basis.point,label:'回本参考',status:'估算'}]:[]),
  ].sort((a,b)=>Number(b.point)-Number(a.point));
  async function deactivate(remove:boolean) {
    if(!plan||busy|| (remove&&!window.confirm('删除'+index.name+'的整组点位提醒？已有触发记录会保留。')))return;
    pending(true);
    try {
      const path='/index-plans/'+plan.id;
      if(remove)await api(path+'?version='+plan.version,{method:'DELETE'});
      else await api(path+'/pause',json({version:plan.version}));
      finish(remove?'已移除指数计划。':'已暂停整个指数的计划。');
    } catch(e){fail((e as Error).message);}
    finally {pending(false);}
  }
  function finish(text:string) {edit('');refresh(n=>n+1);saved(text);}
  function configure() { if(tape && price && !masked)edit(current); }
  return <div className="pf-levels">
    <aside className="pf-indexes pf-sheet">
      <div className="pf-title"><h3>跟踪指数</h3>
        <button type="button" aria-label={masked?'显示金额和数量':'隐藏金额和数量'} aria-pressed={masked} onClick={toggleMask}>
          {masked?<EyeOff size={17}/>:<Eye size={17}/>}</button>
        <select aria-label="切换指数" value={current} onChange={e=>select(e.target.value)}>
          {benchmarks.map(b=><option key={b.code} value={b.code}>{b.name} · {b.code}</option>)}
        </select>
      </div>
      <div className="pf-tickers" role="group" aria-label="指数列表">{codes.map(id=>{
        const item=board?.tapes.find(t=>t.id===id);
        const p=(board?.plans??plans).find(p=>p.id===id);
        const next=nextPoint(p,item);
        const size=grouped.get(id)?.length;
        return <button type="button" key={id} aria-pressed={id===current} onClick={()=>select(id)}>
          <span><b>{benchmark(id)?.name}</b><small>{id} {size?' · '+size+' 只':''}</small></span>
          <span><b>{tickLabel(item,p)}</b><small>{p&&!p.enabled?'已暂停':item&&!reference(item,displayBasis(item,p))?'待更新':p?next?'距下档 '+next:p.levels.every(l=>l.hit)?'已到达':'待行情':'未设提醒'}</small></span>
        </button>;
      })}</div>
      {!!unmatched.length && <details className="pf-unmatched">
        <summary>未关联指数 · {unmatched.length} 只</summary>
        <p>主动管理或名称无法确认的资产，只按自身报价追踪。</p>
        {unmatched.map(row=><button type="button" key={row.id} onClick={()=>detail(row)}>{row.instrument.name}<ChevronRight size={14}/></button>)}
      </details>}
    </aside>
    <div className="pf-stage">
      <section className="pf-index-quote pf-sheet">
        <div className="pf-index-head">
          <div><h3>{index.name} <small>{index.code} · 价格指数</small></h3>
            <div className="pf-headline"><strong>{price?formatNumber(price):'—'}<small> 点</small></strong>
              {change!==null&&<b className={colorClass(change)}>{signed(change)}%</b>}</div>
            <p>{quote?new Date(quote.asOf).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})+' 盘中 · 新浪财经':
              last?last.day+' 收盘 · '+(index.source==='sina'?'新浪财经':'中证指数'):tape?'暂无有效报价':'读取指数行情'}{index.overseas?' · 人民币':''}</p>
            {live&&!quote&&<p>盘中 {formatNumber(live.price)} 点 · 新浪财经</p>}
          </div>
          <div className="pf-cost-basis">
            <p>估算回本点</p>
            <b>{masked?'••••':basis?'≈ '+formatNumber(basis.point):'—'}</b>
            <small>{!held.length?'尚无关联持仓':basis&&price?
              (Number(price)>=Number(basis.point)?'高于参考点 ':'低于参考点 ')+formatNumber(Math.abs(Number(price)/Number(basis.point)-1)*100)+'%':
              masked?'已隐藏':'需要同日净值和有效成本'}</small>
          </div>
        </div>
        {failure || (tape && !fresh)?<div role="status" className="pf-error">{failure||(tape?.waiting==='lunch'?'午间休市，盘中判断暂停。':tape?.waiting==='close'?'等待今日收盘数据，暂停判断。':'行情待更新，当前口径暂停判断。')}
          <button type="button" onClick={()=>refresh(n=>n+1)}>刷新</button></div>:null}
        {price && !masked && <Axis levels={levels} basis={basis?.point} price={price}/>}
        <details className="pf-index-info">
          <summary>{held.length?held.length+' 只关联 · '+(masked?'••••':missing?'市值待补':formatNumber(amount.toFixed())+' 元'):'指数信息'} · 查看估算依据</summary>
          <p>{index.fullName}。按名称匹配，设提醒前请核对基金合同。回本参考用同日指数收盘点 × 持仓成本 ÷ 基金市值折算。多只基金按各自指数等值份额合并。</p>
          {basis && <p>对应净值及收盘日 {basis.days.join('、')}。</p>}
          <p>这无法还原历史成交均点。分红、费用和跟踪误差会影响结果。{index.overseas?'境外市场还受汇率及交易时差影响。':''}</p>
          {held.map(row=><button type="button" key={row.id} onClick={()=>detail(row)}>
            {row.instrument.name} {row.fund?.nav.day}<ChevronRight size={15}/></button>)}
        </details>
      </section>
      <section className="pf-steps pf-sheet">
        <div className="pf-title">
          <h3>{plan?'我的提醒':'阶梯预览'} <small>{!plan?'未启用':plan.basis==='market'?'盘中采样':'收盘确认'}</small></h3>
          <button type="button" className="button button--primary" disabled={!price||masked||busy} onClick={configure}>
            {plan?<Pencil size={15}/>:<SlidersHorizontal size={16}/>}{plan?plan.enabled?'编辑计划':'重新启用':'试算与提醒'}</button>
        </div>
        {masked?<div className="pf-pending">显示金额后可核对计划</div>:price?<div className="pf-timeline">
          {timeline.map(l=><div key={l.id} data-kind={l.id==='current'?'current':l.id==='cost'?'cost':'level'}>
            <i aria-hidden="true"/><span>{l.label}{'amount' in l&&l.amount&&<small className="pf-small-budget">{formatNumber(l.amount)} 元</small>}</span>
            <b>{formatNumber(l.point)}</b><small>{l.id==='current'?'基准':distance(price,l.point)}</small>
            <span>{'amount' in l&&l.amount?formatNumber(l.amount)+' 元':'—'}</span>
            <small>{!fresh&&l.status==='监测中'?'待行情':l.status}
              {'hit' in l && l.hit && <time>{l.hit.asOf.length===10?shortDay(l.hit.asOf):shortDay(new Date(Date.parse(l.hit.asOf)+8*3600000).toISOString().slice(0,10))} · {formatNumber(l.hit.price)}</time>}</small>
          </div>)}
        </div>:<p className="pf-pending">{tape?'无法取得有效指数行情':'正在核对收盘数据…'}</p>}
        {plan?<div className="pf-plan-status">
          <span>{destination?<ChannelIcon kind={destination.kind} size={15}/>:<Bell size={15}/>}
            {!plan.enabled?'已暂停':unmatchedChannel?'渠道已变化，请编辑确认':destination?destination.kind==='email' && destination.config.preview!==false?'本地预览':destination.name:'仅站内提醒'}</span>
          {plan.enabled&&<button type="button" disabled={busy||masked} onClick={()=>void deactivate(false)}>暂停</button>}
          <button type="button" disabled={busy||masked} onClick={()=>void deactivate(true)}>删除计划</button>
        </div>:<p className="pf-footnote">以{quote?'盘中点位':'上次收盘'}为基准，每隔 4% 试算一档。仅供观察，启用前不发信，始终不下单。</p>}
      </section>
      {tape && tape.rows.length>1 && <section className="pf-index-chart pf-sheet">
        <div className="pf-title"><h3>指数走势</h3><small>近 {tape.rows.length} 期收盘</small></div>
        <PortfolioCurve points={tape.rows.map(p=>({day:p.day,value:p.close})).reverse()} label={index.name+'收盘点位'} unit="点"/>
        <p className="pf-footnote">近 {recent.length} 期收盘区间 {formatNumber(Math.min(...recent))} – {formatNumber(Math.max(...recent))}</p>
      </section>}
    </div>
    {editing && tape && <IndexPlanEditor index={index} tape={tape} previous={plan} basis={basis} otherBudget={otherBudget}
      unavailable={!!failure} refresh={()=>refresh(n=>n+1)} channels={channels} close={()=>edit('')} done={finish}/>}
  </div>;
}
