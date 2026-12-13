import {useRef,useState} from 'react';
import {ArrowDownUp,Braces,Check,ChevronRight,Copy,FolderPlus,Library,Plus,Sigma,Trash2,X} from 'lucide-react';
import type {Condition,Formula,SavedScreen,ScreenResult,ScreenSpec} from '../../shared/screen.ts';
import {describe,labelOf,atom} from '../../shared/screen.ts';
import {api,json} from '../api.ts';
import {Modal} from '../Modal.tsx';
import {AtomEditor,FactorPicker} from './Filters.tsx';
import {track} from '../usage.ts';

type NodeProps={q:Condition;spec:ScreenSpec;depth:number;inWindow?:boolean;change:(q:Condition)=>void;remove:()=>void};
function Editor({q,spec,depth,inWindow,change,remove}:NodeProps) {
  const [adding,show]=useState(false);
  const root=depth===1;
  const negate='not' in q;
  const rolling='during' in q;
  const group='all' in q||'any' in q;
  const empty=group&&('all' in q?q.all:q.any).length===0;
  const actions=<div className="logic-tools">
    <button type="button" aria-pressed={negate} disabled={empty||(!negate&&depth>=6)}
      onClick={()=>change(negate?q.not:{not:q})}>{negate?'取消排除':'排除'}</button>
    {(!inWindow || rolling) && <button disabled={empty||(!rolling&&depth>=6)} aria-pressed={rolling}
      onClick={()=>change(rolling?q.during.where:{during:{days:5,atLeast:3,where:q}})}>{rolling?'取消周期':'多日确认'}</button>}
    {!root && group && <button onClick={remove} aria-label="删除分组"><X size={14}/></button>}
  </div>;
  if('field' in q)return <div className="logic-test"><AtomEditor spec={spec} item={q} extended update={change} remove={remove}/>{actions}</div>;
  if(negate)return <div className="logic-pack"><header><b>排除匹配项</b>{actions}</header>
    <Editor q={q.not} spec={spec} depth={depth+1} inWindow={inWindow} change={not=>change({not})} remove={remove}/></div>;
  if(rolling){
    const d=q.during;
    return <div className="logic-pack"><header>
      <div className="logic-number">近 <input aria-label="观察天数" type="number" value={d.days||''} min={2} max={20} onChange={e=>change({during:{...d,days:+e.target.value}})}/>
        天至少 <input aria-label="满足天数" type="number" min={1} max={d.days} value={d.atLeast||''} onChange={e=>change({during:{...d,atLeast:+e.target.value}})}/> 天</div>{actions}</header>
      <Editor q={d.where} spec={spec} depth={depth+1} inWindow change={where=>change({during:{...d,where}})} remove={remove}/>
    </div>;
  }
  const isAll='all' in q;
  const rows=isAll?q.all:q.any;
  const edit=(values:Condition[])=>!values.length&&!root?remove():change(isAll||!values.length?{all:values}:{any:values});
  const newGroup:Condition=isAll?{any:[atom('rank756','lte',25),atom('dd252','lte',-15)]}:{all:[atom('med20','gte',1000)]};
  return <section className="logic-pack">
    <header>
      <div className="etf-segment"><button aria-pressed={isAll} onClick={()=>change({all:rows})}>全部满足</button>
        <button aria-pressed={!isAll} onClick={()=>change({any:rows})}>任一满足</button></div>
      {actions}
    </header>
    {rows.map((node,i)=><Editor key={i} spec={spec} depth={depth+1} inWindow={inWindow} q={node}
      change={next=>edit(rows.map((r,n)=>n===i?next:r))} remove={()=>edit(rows.filter((_,n)=>n!==i))}/>)}
    <div className="logic-actions">
      <button className="etf-link" disabled={depth>=6} onClick={()=>show(true)}><Plus size={15}/>加指标</button>
      <button className="etf-link" disabled={depth>=5} onClick={()=>edit([...rows,newGroup])}><FolderPlus size={15}/>加条件组</button>
    </div>
    {adding&&<FactorPicker spec={spec} onSelect={field=>{show(false);edit([...rows,{field,op:'gte',value:0}]);}} onClose={()=>show(false)}/>}
  </section>;
}

const starters:Omit<Formula,'key'>[]=[
  {name:'回撤与波动之比',formula:'abs(dd252) / vol60'},
  {name:'近月相对强度',formula:'ret20 - ret60 / 3'},
  {name:'长期价格位置',formula:'rank756 * 0.6 + rank252 * 0.4'},
];
function Formulas({spec,onChange,saved}:{spec:ScreenSpec;onChange:(next:ScreenSpec)=>void;saved:SavedScreen[]}) {
  const [inserting,pick]=useState<number>();
  const inputs=useRef(new Map<string,HTMLInputElement>());
  const available=saved.filter(s=>s.spec.formulas.length>0);
  const fields=spec.formulas;
  function change(i:number,patch:Partial<Formula>) {
    onChange({...spec,formulas:fields.map((f,j)=>j===i?{...f,...patch}:f)});
  }
  function add(template:Omit<Formula,'key'>) {
    let i=1;
    while(fields.some(f=>f.key==='f_v'+i))i++;
    onChange({...spec,formulas:[...fields,{...template,key:'f_v'+i}]});
  }
  function copy(s:SavedScreen) {
    const mapping=new Map<string,string>();
    const extra:Formula[]=[];
    let i=1;
    for(const item of s.spec.formulas) {
      while(fields.some(f=>f.key==='f_v'+i))i++;
      const key='f_v'+i++;
      const formula=item.formula.replace(/\bf_[a-z][a-z_0-9]*\b/g,m=>mapping.get(m)??m);
      extra.push({...item,key,formula});mapping.set(item.key,key);
    }
    onChange({...spec,formulas:[...fields,...extra]});
  }
  return <section className="formula-panel">
    <header><Sigma size={17}/><b>自定义因子</b><small>{fields.length} / 5</small></header>
    <p>先写公式，再到左侧加指标或排序。保存筛选时一起保存，以后可复制使用。</p>
    <div className="etf-buttons">{starters.map(s=><button key={s.name} disabled={fields.length>=5} onClick={()=>add(s)}>{s.name}</button>)}</div>
    {fields.map((f,i)=><div key={f.key} className="formula-card">
      <header><code>{f.key}</code><button aria-label={'删除公式 '+f.name} onClick={()=>onChange({...spec,formulas:fields.filter(r=>r!==f)})}><Trash2 size={15}/></button></header>
      <input aria-label={'因子名称 '+f.key} maxLength={28} placeholder="名称" value={f.name} onChange={e=>change(i,{name:e.target.value})}/>
      <input aria-label={'因子表达式 '+f.key} ref={el=>{if(el)inputs.current.set(f.key,el);else inputs.current.delete(f.key);}} autoComplete="off" spellCheck={false} maxLength={240} placeholder="例如 abs(dd252) / vol60" value={f.formula} onChange={e=>change(i,{formula:e.target.value})}/>
      <footer><button className="etf-link" onClick={()=>pick(i)}><Braces size={14}/>插入字段</button>
        <button className="etf-link" onClick={()=>onChange({...spec,where:{all:[...('all' in spec.where?spec.where.all:[spec.where]),{field:f.key,op:'gte',value:0}]}})}>用作条件</button>
        <button className="etf-link" onClick={()=>onChange({...spec,sort:{field:f.key,order:'desc'}})}>用来排序</button></footer>
    </div>)}
    <button type="button" disabled={fields.length>=5} className="etf-add" onClick={()=>add({name:'',formula:''})}><Plus size={14}/>写新公式</button>
    {!!available.length && <details><summary><Library size={15}/> 从已保存的筛选复制</summary>
      {available.map(s=><button className="etf-link" key={s.id} disabled={fields.length+s.spec.formulas.length>5} onClick={()=>copy(s)}><Copy size={15}/>{s.name} · {s.spec.formulas.length} 项</button>)}</details>}
    <p>支持四则运算、括号、abs、min、max 和前面定义的因子。分母为零或缺数据时结果留空。</p>
    {inserting!==undefined && fields[inserting] && <FactorPicker spec={{...spec,formulas:fields.slice(0,inserting)}} onClose={()=>pick(undefined)} onSelect={name=>{
      const f=fields[inserting],input=inputs.current.get(f.key);
      const start=input?.selectionStart??f.formula.length,end=input?.selectionEnd??start;
      change(inserting,{formula:f.formula.slice(0,start)+name+f.formula.slice(end)});pick(undefined);
      requestAnimationFrame(()=>{input?.focus();input?.setSelectionRange(start+name.length,start+name.length);});
    }}/>}
  </section>;
}

type Props={spec:ScreenSpec;snapshot?:string;saved:SavedScreen[];close:()=>void;apply:(next:ScreenSpec)=>void};
const scopes={universe:'全部结果',category:'各方向',index:'各跟踪指数'} as const;
export default function Advanced({spec,snapshot,saved,close,apply}:Props) {
  const [draft,set]=useState(()=>structuredClone(spec));
  const [sort,show]=useState(false);
  const [error,warn]=useState('');
  const [busy,wait]=useState(false);
  const [result,preview]=useState<ScreenResult>();
  const version=useRef(0);
  const update=(d:ScreenSpec)=>{version.current++;warn('');preview(undefined);set(d);};
  async function run(){
    if(busy)return;
    wait(true);warn('');
    const token=version.current;
    try{
      const r=await api<ScreenResult>('/discovery/preview',json({spec:draft,snapshot,page:1,size:3}));
      if(token===version.current){preview(r);track('screen');}
    }catch(e){if(token===version.current)warn((e as Error).message);}
    finally{wait(false);}
  }
  return <Modal title="组合条件与自定义公式" subtitle="在这里试算。应用后可返回列表继续编辑。" className="modal--logic" wide variant="center" onClose={close}>
    <div className="logic-sheet">
      <section>
        <Editor spec={draft} depth={1} q={draft.where} change={where=>update({...draft,where})} remove={()=>update({...draft,where:{all:[]}})}/>
        {!('all' in draft.where||'any' in draft.where)&&<button className="etf-link" onClick={()=>update({...draft,where:{all:[draft.where]}})}>放入新条件组</button>}
        <section className="logic-rank">
          <b>排序与名额</b>
          <div className="logic-actions"><button className="button" onClick={()=>show(true)}>{labelOf(draft.sort.field,draft)}<ChevronRight size={15}/></button>
            <button className="etf-link" onClick={()=>update({...draft,sort:{...draft.sort,order:draft.sort.order==='asc'?'desc':'asc'}})}>
              <ArrowDownUp size={14}/>{draft.sort.order==='asc'?'从低到高':'从高到低'}</button></div>
          <div className="etf-buttons"><button aria-pressed={!draft.top} onClick={()=>update({...draft,top:undefined})}>不限数量</button>
            {(Object.keys(scopes) as (keyof typeof scopes)[]).map(by=><button key={by} aria-pressed={draft.top?.by===by} onClick={()=>update({...draft,top:{by,n:draft.top?.n??5},group:by==='index'?false:draft.group})}>{scopes[by]}</button>)}</div>
          {draft.top&&<div className="logic-number">{scopes[draft.top.by]}前 <input aria-label="排名上限" type="number" min={1} max={2000} value={draft.top.n||''} onChange={e=>update({...draft,top:{...draft.top!,n:+e.target.value}})}/> {draft.group?'个方向':'只产品'}</div>}
          <small>连续条件只计算已发布的收盘快照，资料不足的日期保持未知。</small>
        </section>
      </section>
      <Formulas spec={draft} saved={saved} onChange={update}/>
    </div>
    <footer className="logic-preview">
      <div aria-live="polite">{error?<span role="alert">{error}</span>:result?<><b>{result.total} 项入选 · {result.unknown} 只缺数据</b>
        <small>{result.groups.map(g=>g.representative.name).join('、')||'请尝试放宽条件'} {result.warnings.join(' ')}</small></>:<span>{describe(draft.where,draft)}</span>}</div>
      <button disabled={busy} className="button" onClick={()=>void run()}>{busy?'试算中…':'试算条件'}</button>
      <button className="button button--primary" disabled={!result||busy} onClick={()=>result&&apply(result.spec)}><Check size={15}/>应用</button>
    </footer>
    {sort&&<FactorPicker spec={draft} onClose={()=>show(false)} onSelect={field=>{update({...draft,sort:{...draft.sort,field}});show(false);}}/>}
  </Modal>;
}
