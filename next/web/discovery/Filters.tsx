import {useState} from 'react';
import { Search, SlidersHorizontal,ChevronRight, ArrowUpDown,Plus,X } from 'lucide-react';
import { categories,venues,factors,factorGroups,factorIds,type ETFCategory,type Venue,type Factor } from '../../shared/discovery.ts';
import { comparisons,describe,labelOf,type ScreenSpec,type Atom,type Condition } from '../../shared/screen.ts';
import { Modal } from '../Modal.tsx';

export function FactorPicker({spec,onSelect,onClose}:{spec:ScreenSpec;onSelect:(key:string)=>void;onClose:()=>void}) {
  const [input,setInput]=useState('');
  const [section,setSection]=useState(0);
  const keys=factorIds.filter(k=>input?(k+' '+factors[k].label+' '+factors[k].help).toLowerCase().includes(input.toLowerCase()):factors[k].group===section);
  return <Modal title="选择指标" variant="center" wide className="modal--factor" onClose={onClose}>
    <label className="etf-search"><Search size={16}/><input autoFocus placeholder="搜索指标、代码或含义" value={input} onChange={e=>setInput(e.target.value)}/></label>
    <div className="etf-buttons">{factorGroups.map((g,i)=><button key={g} aria-pressed={section===i&&!input} onClick={()=>{setSection(i);setInput('');}}>{g}</button>)}</div>
    <div className="factor-list">
      {spec.formulas.map(f=><button type="button" key={f.key} onClick={()=>onSelect(f.key)}><b>{f.name}</b><small>{f.formula}</small></button>)}
      {keys.map(k=><button type="button" key={k} onClick={()=>onSelect(k)}><b>{factors[k].label} <code>{k}</code></b><small>{factors[k].help}</small></button>)}
      {!keys.length && <p>没有匹配的内置指标。</p>}
    </div>
  </Modal>;
}
export function AtomEditor({spec,item,update,remove}:{spec:ScreenSpec;item:Atom;update:(current:Atom)=>void;remove:()=>void}) {
  const [pick,choose]=useState(false);
  const desc=factors[item.field as Factor];
  return <div className="etf-atom">
    <div><button title={desc?.help} type="button" onClick={()=>choose(true)}>{labelOf(item.field,spec)}<ChevronRight size={14}/></button>
      <button aria-label={'移除 '+labelOf(item.field,spec)} onClick={remove}><X size={15}/></button></div>
    <div className="etf-atom__edit">
      <div className="etf-segment">{(['lte','gte','eq'] as const).map(op=><button aria-pressed={item.op===op} key={op} onClick={()=>update({...item,op})}>{comparisons[op]}</button>)}
        {(item.op==='lt'||item.op==='gt')&&<button aria-pressed={true}>{comparisons[item.op]}</button>}</div>
      <label><input aria-label={labelOf(item.field,spec)+'阈值'} type="number" step="any" defaultValue={item.value} key={item.field}
        onChange={e=>{if(Number.isFinite(e.target.valueAsNumber))update({...item,value:e.target.valueAsNumber});}} onBlur={e=>{e.target.value=String(item.value);}}/><span>{desc?.unit}</span></label>
    </div>
    {pick && <FactorPicker spec={spec} onSelect={field=>{choose(false);update({...item,field});}} onClose={()=>choose(false)}/>}
  </div>;
}
export function Filters({spec,change,reset,advanced}:{spec:ScreenSpec;change:(next:ScreenSpec)=>void;reset:()=>void;advanced?:()=>void}) {
  const [pick,choose]=useState<'sort'|'condition'>();
  const conditions='all' in spec.where?spec.where.all:[spec.where];
  const adjust=(i:number,c?:Condition)=>{
    const list=[...conditions];
    if(c)list[i]=c;
    else list.splice(i,1);
    change({...spec,where:{all:list}});
  };
  function toggleMarket(v:Venue) {
    const list=spec.venues.includes(v)?spec.venues.filter(a=>a!==v):[...spec.venues,v];
    change({...spec,venues:list.length?list:['SSE','SZSE']});
  }
  return <aside className="etf-filters">
    <header><h3><SlidersHorizontal size={16}/>筛选条件</h3><button className="etf-link" onClick={reset}>重置</button></header>
    <section><small>交易所</small><div className="etf-buttons">
      <button aria-pressed={spec.venues.length===2} onClick={()=>change({...spec,venues:['SSE','SZSE']})}>沪深</button>
      {(Object.keys(venues) as Venue[]).map(v=><button key={v} aria-pressed={spec.venues.length===1 && spec.venues.includes(v)} onClick={()=>spec.venues.length===2 ? change({...spec,venues:[v]}) :toggleMarket(v)}>{venues[v]}</button>)}
    </div></section>
    <section><small>方向 · 可多选</small><div className="etf-buttons">
      <button aria-pressed={!spec.categories.length} onClick={()=>change({...spec,categories:[]})}>全部</button>
      {(Object.keys(categories) as ETFCategory[]).map(key=><button key={key} aria-pressed={spec.categories.includes(key)} onClick={()=>change({...spec,categories:spec.categories.includes(key)?spec.categories.filter(c=>c!==key):[...spec.categories,key]})}>{categories[key]}</button>)}
    </div></section>
    <section className="etf-filters__conditions">
      <small>满足以下条件</small>
      {conditions.map((c,i)=>'field' in c?<AtomEditor key={c.field+':'+i} spec={spec} item={c} update={v=>adjust(i,v)} remove={()=>adjust(i)}/>
        :<div className="etf-bundle" key={i}><button onClick={advanced}>{describe(c,spec)}</button><button aria-label="删除条件组" onClick={()=>adjust(i)}><X size={15}/></button></div>)}
      <button className="etf-add" onClick={()=>choose('condition')}><Plus size={14}/>添加条件</button>
      {advanced && <button className="etf-link" onClick={advanced}>组合条件与自定义公式<ChevronRight size={14}/></button>}
    </section>
    <section><small>排序依据</small>
      <div className="etf-order"><button type="button" onClick={()=>choose('sort')}>{labelOf(spec.sort.field,spec)}<ChevronRight size={14}/></button>
        <button onClick={()=>change({...spec,sort:{...spec.sort,order:spec.sort.order==='asc'?'desc':'asc'}})}><ArrowUpDown size={14}/>{spec.sort.order==='asc'?'低到高':'高到低'}</button></div>
    </section>
    {pick && <FactorPicker spec={spec} onClose={()=>choose(undefined)} onSelect={field=>{
      if(pick==='sort')change({...spec,sort:{field,order:['fee','vol60','rank756','rank252','dd252','z60'].includes(field)?'asc':'desc'}});
      else adjust(conditions.length,{field,op:field.startsWith('dd')?'lte':'gte',value:field.startsWith('dd')?-15:0});
      choose(undefined);
    }}/>}
  </aside>;
}
