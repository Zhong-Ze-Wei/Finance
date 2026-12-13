import { AppError } from '../domain.ts';
import { factors,venues,categories,type ETFCategory,type Venue } from '../../shared/discovery.ts';
import { comparisons,type Compare,type Condition,type ScreenSpec } from '../../shared/screen.ts';
import { compile } from './expression.ts';

export function invalid(msg:string):never {throw new AppError(msg,422,'SCREEN_INVALID');}
export function object(value:unknown,allowed:string[]):Record<string,unknown> {
  if(!value || typeof value!=='object'||Array.isArray(value))return invalid('条件格式不正确');
  const extra=Object.keys(value).filter(k=>!allowed.includes(k));
  if(extra.length)invalid('暂不支持字段 '+extra[0].slice(0,50));
  return value as Record<string,unknown>;
}
export function text(value:unknown,max=48,empty=false) {
  if(typeof value!=='string'||value.length>max||(!value.trim() && !empty)||/[\x00-\x1f\x7f]/.test(value))return invalid('文字不能为空或超过限制');
  return value.trim();
}
export function integer(value:unknown,min:number,max:number) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)return invalid('需要 '+min+'–'+max+' 范围内的整数');
  return value;
}
function choices<T extends string>(input:unknown,all:Record<T,string>):T[] {
  if(!Array.isArray(input) || input.length>Object.keys(all).length || input.some(v=>typeof v!=='string'||!Object.hasOwn(all,v)))invalid('市场或类别不在可用范围');
  return [...new Set(input)];
}
export function readSpec(input:unknown):ScreenSpec {
  const v=object(input,['schema','venues','categories','query','where','group','sort','formulas','top']);
  if(v.schema!=='etf/1' || typeof v.group!=='boolean') invalid('请使用 etf/1 格式和明确的分组方式');
  const scope=choices<Venue>(v.venues,venues);
  if(!scope.length) invalid('至少选择一个市场');
  const formulas=v.formulas??[];
  if(!Array.isArray(formulas)||formulas.length>5)invalid('最多组合 5 个自定义因子');
  const defs=formulas.map(f=>{
    const m=object(f,['name','key','formula']);
    return {key:text(m.key,27),name:text(m.name,28),formula:text(m.formula,240)};
  });
  compile(defs);
  function field(k:unknown) {
    if(typeof k!=='string'||(!Object.hasOwn(factors,k) && !defs.some(f=>f.key===k)))return invalid('条件包含了未知指标 '+(typeof k==='string'?k.slice(0,32):''));
    return k;
  }
  let budget=64,work=0;
  function walk(value:unknown,depth:number,window=1):Condition {
    if(--budget<0 || depth>6)invalid('请把条件控制在 64 项、6 层以内');
    const node=object(value,['all','any','not','during','field','op','value']);
    if('field' in node) {
      const atom=object(value,['field','op','value']);
      if(typeof atom.op!=='string' || !Object.hasOwn(comparisons,atom.op))invalid('未知比较方式');
      if(typeof atom.value!=='number' || !Number.isFinite(atom.value)||Math.abs(atom.value)>1e9)invalid('指标阈值无效');
      work+=window;
      if(work>160)invalid('滚动条件过多，请缩短窗口');
      return {field:field(atom.field),op:atom.op as Compare,value:atom.value};
    }
    if(Object.keys(node).length!==1)invalid('一个分组只能包含一种逻辑');
    if('not' in node)return {not:walk(node.not,depth+1,window)};
    if('during' in node) {
      if(window>1)invalid('滚动条件不能嵌套');
      const d=object(node.during,['days','atLeast','where']);
      const days=integer(d.days,2,20);
      return {during:{days,atLeast:integer(d.atLeast,1,days),where:walk(d.where,depth+1,days)}};
    }
    const list='all' in node?node.all:node.any;
    if(!Array.isArray(list)||list.length>48 || (!list.length && (depth>1 || !('all' in node))))invalid('条件分组不能为空');
    const children=list.map(item=>walk(item,depth+1,window));
    return 'all' in node?{all:children}:{any:children};
  }
  const sort=object(v.sort,['field','order']);
  if(sort.order!=='asc' && sort.order!=='desc')invalid('排序无效');
  const result:ScreenSpec={schema:'etf/1',venues:scope,categories:choices<ETFCategory>(v.categories,categories),
    query:text(v.query,60,true),where:walk(v.where,1),group:v.group,sort:{field:field(sort.field),order:sort.order},formulas:defs};
  if(v.top!==undefined) {
    const top=object(v.top,['n','by']);
    if(top.by!=='category' && top.by!=='index' && top.by!=='universe')invalid('排名范围无效');
    result.top={n:integer(top.n,1,2000),by:top.by};
  }
  return result;
}
