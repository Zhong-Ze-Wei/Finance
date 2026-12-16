import {type DiscoveryRow,type Snapshot} from '../../shared/discovery.ts';
import {type Condition,type Explanation,type ScreenSpec,type ScreenResult,type Candidate,describe,rowKey,valueOf} from '../../shared/screen.ts';
import type { FactorFrame, MarketBook } from './book.ts';
import { compile } from './expression.ts';

export type Tri=boolean|null;
const all=(v:Tri[]):Tri=>v.includes(false)?false:v.includes(null)?null:true;
const any=(v:Tri[]):Tri=>v.includes(true)?true:v.includes(null)?null:false;
type ValueAt=(field:string,offset:number)=>number|undefined;
export function evaluate(condition:Condition,read:ValueAt,trace?:(c:Condition,value:number|undefined,result:Tri)=>void,offset=0):Tri {
  if('all' in condition)return all(condition.all.map(c=>evaluate(c,read,trace,offset)));
  if('any' in condition)return any(condition.any.map(c=>evaluate(c,read,trace,offset)));
  if('not' in condition) {
    const v=evaluate(condition.not,read,trace,offset);
    return v===null?null:!v;
  }
  if('during' in condition) {
    const {where,days,atLeast}=condition.during;
    let matched=0,unknown=0;
    for(let i=0;i<days;i++) {
      const v=evaluate(where,read,undefined,i);
      if(v===true)matched++;
      if(v===null)unknown++;
    }
    const result=matched>=atLeast?true:matched+unknown<atLeast?false:null;
    trace?.(condition,matched,result);
    return result;
  }
  const v=read(condition.field,offset);
  const {value:t,op}=condition;
  const result=v==null || !Number.isFinite(v) ? null
    :op==='gte'?v>=t:op==='gt'?v>t:op==='lte'?v<=t:op==='lt'?v<t:v===t;
  trace?.(condition,v,result);
  return result;
}

function lookback(c:Condition):number {
  if('during' in c)return c.during.days;
  if('not' in c)return lookback(c.not);
  if('field' in c)return 1;
  return Math.max(1,...('all' in c?c.all:c.any).map(lookback));
}
function inScope(r:DiscoveryRow,s:ScreenSpec) {
  if(!s.venues.includes(r.venue) || (s.categories.length && !s.categories.includes(r.category)))return false;
  const haystack=[r.code,r.name,r.benchmark,r.manager].join(' ').toLowerCase();
  return !s.query || s.query.toLowerCase().split(/[、,\s，]+/).filter(Boolean).some(q=>haystack.includes(q));
}
function readHistory(book:MarketBook,snapshot:Snapshot,days:number) {
  const previous=new Map<number,FactorFrame>();
  for(let i=1;i<days;i++) {
    const date=snapshot.info.baseDays.at(-1-i);
    const frame=date && book.priorFrame(date,snapshot.info);
    if(frame)previous.set(i,frame);
  }
  return previous;
}
export type Run = ReturnType<typeof screen>;
export function screen(book:MarketBook,snapshot:Snapshot,spec:ScreenSpec) {
  const calculate=compile(spec.formulas);
  const window=lookback(spec.where);
  const history=readHistory(book,snapshot,window);
  const reasons:string[]=[];
  if(history.size<window-1)reasons.push('连续快照尚未积累到 '+window+' 个交易日，缺报不按零计算。');
  const membership=new Map<string,number>();
  for(const r of snapshot.rows) {
    const k=rowKey(r,true);membership.set(k,(membership.get(k)??0)+1);
  }
  const unknown=new Set<string>();
  const uncertainCodes=new Set<string>();
  const candidates:Candidate[]=[];
  const conditions='all' in spec.where ? spec.where.all:[spec.where];
  const steps=conditions.map(c=>({name:describe(c,spec),matched:0,unknown:0}));
  let eligible=0,unranked=0;
  const withExtras=(r:DiscoveryRow):Candidate=>spec.formulas.length?{...r,custom:calculate(r.values)}:r;
  function reader(row:Candidate):ValueAt {
    const prev=new Map<number,Record<string,number>>();
    return (field,i)=>{
      if(!row.available)return;
      if(!i)return valueOf(row,field);
      const frame=history.get(i);
      if(!frame)return;
      if(!field.startsWith('f_'))return frame.value(row.code,field);
      if(!prev.has(i)){
        if(!frame.has(row.code))return;
        prev.set(i,calculate(key=>frame.value(row.code,key)));
      }
      return prev.get(i)![field];
    };
  }
  for(const product of snapshot.rows) {
    if(!inScope(product,spec))continue;
    eligible++;
    const row=withExtras(product);
    const read=reader(row);
    let pass:Tri=row.available?true:null;
    for(let i=0;i<conditions.length;i++) {
      pass=all([pass,evaluate(conditions[i],read)]);
      if(pass===true)steps[i].matched++;
      else if(pass===null)steps[i].unknown++;
    }
    if(pass===false)continue;
    const rank=valueOf(row,spec.sort.field);
    if(pass===null || rank===undefined) {
      uncertainCodes.add(row.code);
      unknown.add(rowKey(row,spec.group));
      if(pass===true)unranked++;
      continue;
    }
    candidates.push(row);
  }
  if(unranked)reasons.push(unranked+' 只缺排序值，已计入资料不足。');
  const {field,order}=spec.sort;
  candidates.sort((a,b)=>(valueOf(a,field)!-valueOf(b,field)!)*(order==='asc'?1:-1)
    || (b.values.med20??0)-(a.values.med20??0) || a.code.localeCompare(b.code));
  const ranked=new Map<string,number>();
  const groups=new Map<string,Candidate[]>();
  const included=new Set<string>();
  for(const r of candidates) {
    const key=rowKey(r,spec.group);
    const by=spec.top?.by==='index'?rowKey(r,true):spec.top?.by==='category'?r.category:'all';
    const used=ranked.get(by)??0;
    if(spec.top && used>=spec.top.n && !groups.has(key)) continue;
    if(!groups.has(key)) {
      ranked.set(by,used+1);
      groups.set(key,[]);
    }
    groups.get(key)!.push(r);
    included.add(r.code);
  }
  const result=[...groups].map(([key,items])=>({
    key,representative:items[0],count:items.length,related:membership.get(rowKey(items[0],true))??1,also:items.slice(1,4),
  }));
  const incomplete=snapshot.rows.filter(r=>uncertainCodes.has(r.code)).sort((a,b)=>Number(a.available)-Number(b.available)||a.code.localeCompare(b.code)).slice(0,8).map(withExtras);
  function page(runId:string,page:number,size:number,fullGroups=false):ScreenResult {
    const slice=result.slice((page-1)*size,page*size);
    // Include only members that passed this exact run. The research endpoint
    // also lists products that failed, and isn't a substitute for this list.
    const visible=fullGroups?slice.map(g=>({...g,also:groups.get(g.key)!.slice(1)})):slice;
    return {runId,spec,info:snapshot.info,total:result.length,eligible,matched:included.size,unknown:uncertainCodes.size,
      incomplete,steps,warnings:reasons,page,size,groups:visible};
  }
  function explain(code:string):Explanation | undefined {
    const found=snapshot.rows.find(r=>r.code===code);if(!found)return;
    const row=withExtras(found);
    const checks:Explanation['checks']=[];
    const result=evaluate(spec.where,reader(row),(c,v,match)=>checks.push({label:describe(c,spec),value:v??null,result:match}));
    const problems=[...row.issues];
    if(!inScope(row,spec))problems.push('不属于当前市场、分类或关键词');
    if(valueOf(row,spec.sort.field)===undefined)problems.push('缺少排序字段');
    if(spec.top && !included.has(code) && result===true)problems.push('未进入排名范围');
    return {code,available:row.available,included:included.has(code),result:row.available?result:null,unknown:problems,checks};
  }
  return {spec,info:snapshot.info,page,explain,groups:result,unknown,uncertainCodes,included,eligible};
}
