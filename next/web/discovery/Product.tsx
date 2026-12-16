import { useEffect,useState,useId,useMemo,type ReactNode } from 'react';
import { ArrowUpRight,Check,Plus,Scale,ChevronRight,BookOpen } from 'lucide-react';
import { type Candidate,type ScreenSpec,type MatchGroup,type Explanation,labelOf,valueOf } from '../../shared/screen.ts';
import { categories,factors,venues,formatFactor,type Factor,type MarketInfo } from '../../shared/discovery.ts';
import { unpackChartCandles,type ChartCandle } from '../../shared/chart-wire.ts';
import type {StrategyFundCoverage} from '../../shared/strategy-data.ts';
import {api,formatPrice} from '../api.ts';
import {Modal,PriceChart,Loading} from '../components.tsx';
import {track} from '../usage.ts';
type Row=Candidate;
export type ProductControls = {
  chosen:Row[]; watched:Set<string>;busy:string;onCompare:(r:Row)=>void;
  onWatch:(r:Row)=>void; onView:(r:Row)=>void;
};
export function MiniLine({values}:{values:number[]}) {
  const id=useId();
  if(values.length<2)return <span className="etf-no-chart">暂无连续行情</span>;
  const min=Math.min(...values),max=Math.max(...values);
  const points=values.map((v,i)=>(i?'L':'M')+(i*180/(values.length-1)).toFixed(2)+' '+(47-(v-min)/(max-min||1)*41).toFixed(2)).join('');
  const up=values.at(-1)!>=values[0];
  return <svg className="etf-spark" viewBox="0 0 180 53" preserveAspectRatio="none" aria-label={'近 '+values.length+' 个收盘'} role="img" style={{color:up?'var(--positive)':'var(--negative)'}}>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="currentColor" stopOpacity=".18"/><stop offset="100%" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
    <path d={points+'L180 53H0Z'} fill={'url(#'+id+')'}/><path d={points} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
  </svg>;
}
export function fieldText(row:Row,k:string) {
  const v=valueOf(row,k);
  return Object.hasOwn(factors,k)?formatFactor(k as Factor,v):v==null?'暂无':v.toFixed(2);
}
export function Watch({row,controls}:{row:Row;controls:ProductControls}) {
  const on=controls.watched.has(row.code);
  return <button type="button" className="etf-watch" disabled={!!controls.busy} data-active={on} aria-label={(on?'查看关注 ':'关注 ')+row.name}
    onClick={()=>controls.onWatch(row)}>{on?<Check size={15}/>:<Plus size={15}/>}{controls.busy===row.code?'添加中':on?'已关注':'关注'}</button>;
}
export function Compare({row,controls}:{row:Row;controls:ProductControls}) {
  const added=controls.chosen.some(r=>r.code===row.code);
  return <button type="button" className="etf-compare" aria-label={(added?'移出对比 ':'加入对比 ')+row.name} aria-pressed={added} onClick={()=>controls.onCompare(row)}>
    {added?<Check size={15}/>:<Scale size={15}/>}对比</button>;
}
export function ProductCard({item,spec,controls}:{item:MatchGroup;spec:ScreenSpec;controls:ProductControls}) {
  const r=item.representative;
  const title=(spec.group?r.benchmark:null)||r.name;
  const change=r.values.ret1;
  const keys=[...new Set([spec.sort.field,'dd252','med20','fee'])].slice(0,2);
  return <article className="etf-card">
    <button className="etf-card__main" onClick={()=>controls.onView(r)} aria-label={'查看 '+title+' '+r.code}>
      <div className="etf-card__category"><span>{categories[r.category]}</span><span>{venues[r.venue]} · {r.code}</span>
        {item.related>1 && spec.group && <b>{item.related} 只同指数</b>}<ArrowUpRight size={17}/></div>
      <h3 title={title}>{title}</h3>
      <span className="etf-card__name">{title===r.name?r.benchmark??'基准待补齐':r.name}</span>
      <div className="etf-card__rate">
        <div><strong>{r.values.price?.toFixed(3)??'—'}</strong><small style={{color:change===undefined?'var(--muted)':change>=0?'var(--positive)':'var(--negative)'}}>{change===undefined?'—':(change>0?'+':'')+change.toFixed(2)+'%'}</small></div>
        <MiniLine values={r.trail}/>
      </div>
      <div className="etf-pair">{keys.map(k=><span key={k}>{labelOf(k,spec)}<b>{fieldText(r,k)}</b></span>)}</div>
    </button>
    <div className="etf-card__actions"><button className="etf-link" onClick={()=>controls.onView(r)}>研究<ChevronRight size={14}/></button>
      <Compare row={r} controls={controls}/><Watch row={r} controls={controls}/></div>
  </article>;
}
type Bars={candles:ChartCandle[];source:string;actions:StrategyFundCoverage};
type Detail={row:Row;related:Row[];info:MarketInfo};
export function ProductDetail({initial,controls,snapshot,run,close}:{initial:Row;controls:ProductControls;snapshot:string;run?:string;close:()=>void}) {
  const [row,setRow]=useState(initial);
  const [detail,update]=useState<Detail>();
  const [chart,setChart]=useState<Bars>();
  const [explain,explanation]=useState<Explanation>();
  const [basis,choose]=useState<'adjusted'|'raw'>('adjusted');
  const [fail,error]=useState('');
  useEffect(()=>{
    const c=new AbortController();
    const options={signal:c.signal};
    update(undefined);explanation(undefined);
    api<Detail>('/market/instruments/'+row.code+'?snapshot='+encodeURIComponent(snapshot),options)
      .then(r=>{if(!c.signal.aborted)update(r);}).catch(e=>{if(!c.signal.aborted)error(e.message);});
    if(run)void api<Explanation>('/discovery/runs/'+run+'/explain/'+row.code,options).then(r=>{if(!c.signal.aborted)explanation(r);}).catch(()=>{});
    return ()=>c.abort();
  },[row.code,snapshot,run]);
  useEffect(()=>{
    const c=new AbortController();
    error('');setChart(undefined);
    api<Bars>('/market/instruments/'+row.code+'/bars?basis='+basis,{signal:c.signal})
      .then(r=>{if(!c.signal.aborted)setChart(r);}).catch(e=>{if(!c.signal.aborted)error(e.message);});
    return ()=>c.abort();
  },[row.code,basis]);
  const series=useMemo(()=>chart?unpackChartCandles(chart.candles):[],[chart]);
  return <Modal title={row.benchmark||row.name} subtitle={row.code+' · '+row.name} variant="center" wide className="modal--fund" onClose={close}>
    <div className="fund-top"><div><b>{row.values.price?.toFixed(3)??'—'}</b> 元　<small>{detail?.info.day} 收盘</small></div>
      <div className="etf-segment">{(['adjusted','raw'] as const).map(k=><button key={k} aria-pressed={basis===k} onClick={()=>choose(k)}>{k==='raw'?'原价':'可比价格'}</button>)}</div>
      <Compare row={row} controls={controls}/><Watch row={row} controls={controls}/></div>
    {fail?<p className="notice" role="alert">{fail}</p>:!chart?<Loading text="读取历史行情…"/>:<>
      <PriceChart key={row.code+basis} bars={series} compact showAllInitially initialMode="line" label=""
        study={{path:'/market/instruments/'+row.code,basis,fund:true}}
        loadOlder={basis==='raw'&&chart.source!=='eastmoney'?(before,signal)=>api('/market/instruments/'+row.code+'/bars/older?before='+encodeURIComponent(before),{signal}):undefined}/>
      <small className="etf-note">{basis==='raw'?'原价基础数据':'研究图使用最新历史'} · {series[0]?.sessionDate} 至 {series.at(-1)?.sessionDate} · {basis==='raw'?'未复权成交价':chart.source==='sohu'?'除权参考衔接':'前复权'} · {series.length.toLocaleString()} 个收盘</small>
      {basis==='adjusted'&&chart.source!=='eastmoney'&&<button className="etf-link" onClick={()=>choose('raw')}>切到原价，尝试加载更早日线 <ChevronRight size={14}/></button>}
    </>}
    {explain?.checks.length ? <div className="fund-reasons"><h3>{explain.included?'入选依据':'条件核对'}</h3>
      {explain.checks.map((v,i)=><span key={i} data-state={String(v.result)}>{v.result===true?'✓ ':v.result===false?'× ':'? '}{v.label}　<b>{v.value==null?'缺数据':+v.value.toFixed(3)}</b></span>)}</div>:null}
    {!!explain?.unknown.length && <p className="etf-note">{explain.unknown.filter(v=>!row.issues.includes(v)).join(' · ')}</p>}
    <div className="fund-facts">{(['med20','fee','aum','dd252','rank756','vol60','ret60','tracking60'] as Factor[]).map(k=>
      <div key={k} title={factors[k].help}><small>{factors[k].label}</small><strong>{fieldText(row,k)}</strong>{k==='aum' && row.aumDay && <small>{row.aumDay}</small>}</div>)}</div>
    {row.issues.length>0 && <p className="etf-note">{row.issues.join(' · ')} {row.notice&&<a href={row.notice} target="_blank" rel="noreferrer">交易所公告 ↗</a>}</p>}
    {!!detail?.related.length && <><h3>同指数产品 · {detail.related.length+1}</h3><div className="fund-peers">{[row,...detail.related].map(r=>
      <article key={r.code} data-current={r.code===row.code}><button className="fund-peers__title" onClick={()=>setRow(r)}><b>{r.name}</b><small>{r.code} · {r.manager}</small></button>
        <div className="etf-pair"><span>管理＋托管<b>{fieldText(r,'fee')}</b></span><span>成交额中位数<b>{fieldText(r,'med20')}</b></span></div>
        <div className="etf-card__actions"><Compare row={r} controls={controls}/><Watch row={r} controls={controls}/></div>
      </article>)}</div></>}
    {chart && <details className="fund-actions"><summary><BookOpen size={15}/>分红与拆分 · {chart.actions.actions.length} 条</summary>
      {chart.actions.status!=='available' && <p>资料尚不完整，仅列已能核对的记录。</p>}
      {chart.actions.actions.slice().reverse().map((a,i)=><p key={i}>{a.day}　{a.kind==='dividend'?'每份分红 '+a.cashPerUnit+' 元':'份额折算 1 ∶ '+a.ratio}</p>)}
      {chart.actions.sourceUrl && <a href={chart.actions.sourceUrl} target="_blank" rel="noreferrer">查看基金档案 ↗</a>}</details>}
  </Modal>;
}
export function CompareDetail({controls,close}:{controls:ProductControls;close:()=>void}) {
  const rows=controls.chosen;
  const compare=(k:Factor)=> {
    const values=rows.map(r=>r.values[k]).filter((x):x is number=>x!==undefined);
    const min=Math.min(...values),max=Math.max(...values);
    return (row:Row):ReactNode=>{
      const x=row.values[k];
      const width=x===undefined?0:max===min?50:12+88*(x-min)/(max-min);
      return <div key={k} className="compare-factor"><span>{factors[k].label}<b>{fieldText(row,k)}</b></span><i><b style={{width:width+'%'}}/></i></div>;
    };
  };
  useEffect(()=>{track('compare');},[]);
  return <Modal title={'对比 '+rows.length+' 只 ETF'} subtitle="横条按已选产品的相对数值绘制" className="modal--fund" variant="center" wide onClose={close}>
    <div className="fund-compare">{rows.map(r=><article key={r.code}>
      <small>{venues[r.venue]} · {r.code}</small><h3>{r.name}</h3><span>{r.benchmark}</span>
      <MiniLine values={r.trail}/><b>{r.values.price?formatPrice(r.values.price):'—'} 元</b>
      {(['fee','med20','aum','ret60','dd252','rank756','vol60','tracking60'] as Factor[]).map(k=>compare(k)(r))}
      <Watch row={r} controls={controls}/>
    </article>)}</div>
  </Modal>;
}
