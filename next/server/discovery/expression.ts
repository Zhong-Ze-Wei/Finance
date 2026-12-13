import { AppError } from '../domain.ts';
import { factors,type Factor,type FactorValues } from '../../shared/discovery.ts';
import type { Formula } from '../../shared/screen.ts';

type Inputs=FactorValues|((key:Factor)=>number|undefined);
type Eval = (row:Inputs,custom:Record<string,number>)=>number|undefined;
type Expr = {unit:string; read:Eval};
const reject=(s:string):never=>{throw new AppError('因子公式 · '+s,422,'FACTOR_INVALID');};
function combine(fn:(values:number[])=>number,args:Expr[],unit:string):Expr {
  return {unit,read:(r,c)=>{
    const numbers:number[]=[];
    for(const a of args) {
      const v=a.read(r,c);
      if(v===undefined || !Number.isFinite(v))return undefined;
      numbers.push(v);
    }
    const result=fn(numbers);
    return Number.isFinite(result) && Math.abs(result)<1e14?result:undefined;
  }};
}
function same(a:string,b:string) {
  if(a && b && a!==b) reject('不能直接把 '+a+' 和 '+b+' 相加或比较');
  return a || b;
}
// A small arithmetic grammar. No eval, property lookups, user-defined functions,
// access to storage or forward references. Earlier formulas form an acyclic graph.
function parse(text:string,custom:Map<string,string>):Expr {
  if(!text || text.length>240)reject('请使用 1–240 个字符');
  const tokens=text.match(/[A-Za-z_]\w*|(?:\d+(?:\.\d*)?|\.\d+)|[^\s]/g)??[];
  if(tokens.length>64)reject('表达式过长');
  let i=0;
  const take=(symbol:string)=>tokens[i]===symbol && !!(++i);
  const expect=(symbol:string)=>{if(!take(symbol))reject('缺少 '+symbol);};
  function primary(depth:number):Expr {
    if(depth>10)reject('括号嵌套太深');
    if(take('(')){const arg=add(depth+1);expect(')');return arg;}
    if(take('-')){const x=primary(depth+1);return combine(([v])=>-v,[x],x.unit);}
    const key=tokens[i++];
    if(!key)return reject('缺少数值或字段');
    if(/^\d|^\./.test(key)){
      const n=Number(key);
      if(!Number.isFinite(n)||n>1e8)reject('数值超出范围');
      return {unit:'',read:()=>n};
    }
    if(take('(')){
      const a=add(depth+1);
      if(key==='abs'){expect(')');return combine(([v])=>Math.abs(v),[a],a.unit);}
      if(key!=='max' && key!=='min')reject('只支持 abs、max、min');
      expect(',');const b=add(depth+1);expect(')');
      return combine(v=>key==='max'?Math.max(...v):Math.min(...v),[a,b],same(a.unit,b.unit));
    }
    if(Object.hasOwn(factors,key))return {unit:factors[key as Factor].unit,read:r=>typeof r==='function'?r(key as Factor):r[key as Factor]};
    if(custom.has(key))return {unit:custom.get(key)!,read:(_r,c)=>c[key]};
    return reject('未知字段或循环依赖 '+key.slice(0,40));
  }
  function mul(depth:number):Expr {
    let a=primary(depth);
    while(tokens[i]==='*'||tokens[i]==='/') {
      const sign=tokens[i++],b=primary(depth);
      if(sign==='*' && a.unit && b.unit)reject('相乘时至少一项应为无量纲数');
      if(sign==='/' && b.unit && a.unit!==b.unit)reject('除法需要同单位或常数分母');
      a=combine(([x,y])=>sign==='*'?x*y:y===0?NaN:x/y,[a,b],sign==='/' && b.unit?'':a.unit || b.unit);
    }
    return a;
  }
  function add(depth:number):Expr {
    let a=mul(depth);
    while(tokens[i]==='+' || tokens[i]==='-') {
      const op=tokens[i++],b=mul(depth);
      a=combine(([x,y])=>op==='+'?x+y:x-y,[a,b],same(a.unit,b.unit));
    }
    return a;
  }
  const expr=add(0);
  if(i!==tokens.length)reject('无法识别 '+tokens[i]);
  return expr;
}
export function compile(formulas:Formula[]) {
  const units=new Map<string,string>(),steps=new Map<string,Expr>();
  for(const {key,formula} of formulas) {
    if(!/^f_[a-z][a-z0-9_]{0,24}$/.test(key) || units.has(key))reject('自定义字段应以 f_ 开头，且不能重复');
    const expr=parse(formula,units);
    steps.set(key,expr);units.set(key,expr.unit);
  }
  return (values:Inputs)=>{
    const result:Record<string,number>={};
    for(const [key,expr] of steps) {
      const v=expr.read(values,result);
      if(v!==undefined)result[key]=+v.toFixed(6);
    }
    return result;
  };
}
