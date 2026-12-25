import { Decimal } from 'decimal.js';
import type { Delivery } from './contracts.ts';
import type { FundView } from './fund.ts';

export interface Benchmark {
  code:string;
  name:string;
  fullName:string;
  alias?:string;
  realtime?:string;
  overseas?:boolean;
  source?:'sina';
}
// Public price indices only. A name match suggests a comparison. It never creates a rule.
export const benchmarks:Benchmark[]=[
  {code:'000001',name:'上证指数',fullName:'上证综合指数',alias:'上证综指',realtime:'sh000001'},
  {code:'399001',name:'深证成指',fullName:'深证成份指数',realtime:'sz399001',source:'sina'},
  {code:'000300',name:'沪深300',fullName:'沪深300指数',realtime:'sh000300'},
  {code:'000905',name:'中证500',fullName:'中证小盘500指数',realtime:'sh000905'},
  {code:'000852',name:'中证1000',fullName:'中证1000指数',realtime:'sh000852'},
  {code:'000510',name:'中证A500',fullName:'中证A500指数',realtime:'sh000510'},
  {code:'000985',name:'中证全指',fullName:'中证全指指数'},
  {code:'000016',name:'上证50',fullName:'上证50指数',realtime:'sh000016'},
  {code:'000688',name:'科创50',fullName:'上证科创板50成份指数',alias:'上证科创板50成份',realtime:'sh000688'},
  {code:'399006',name:'创业板指',fullName:'创业板指数',alias:'创业板',realtime:'sz399006',source:'sina'},
  {code:'399673',name:'创业板50',fullName:'创业板50指数',realtime:'sz399673',source:'sina'},
  {code:'000015',name:'上证红利',fullName:'上证红利指数',realtime:'sh000015'},
  {code:'000922',name:'中证红利',fullName:'中证红利指数'},
  {code:'399986',name:'中证银行',fullName:'中证银行指数',realtime:'sz399986'},
  {code:'399975',name:'证券公司',fullName:'中证全指证券公司指数',alias:'中证全指证券公司',realtime:'sz399975'},
  {code:'H30184',name:'全指半导体',fullName:'中证全指半导体产品与设备指数',alias:'中证全指半导体产品与设备'},
  {code:'H11136',name:'海外中国互联网',fullName:'中证海外中国互联网指数',alias:'中证海外中国互联网',overseas:true},
];
export const benchmark=(code:string)=>benchmarks.find(b=>b.code===code);

export function inferBenchmark(name:string) {
  const normalized=name.replace(/[\s（）()]/g,'').toUpperCase();
  if(/混合|增强|策略|优选|多因子|量化|等权|低波|收益指数|杠杆|反向|美元|港元|香港|港股|沪港深|恒生/.test(normalized))return;
  const matches=benchmarks.filter(item=>[item.alias,item.name,item.fullName].some(label=>{
    if(!label || (item.code==='399975' && label===item.name))return false;
    const index=normalized.lastIndexOf(label);
    if(index<0)return false;
    const tail=normalized.slice(index+label.length);
    return /^(?:指数)?(?:型)?(?:LOF|ETF(?:联接|链接)?(?:基金)?|(?:证券投资)?基金)?(?:QDII)?[A-Z]?$/.test(tail) &&
      /ETF|指数/.test(normalized);
  }));
  return matches.length===1?matches[0]:undefined;
}

export interface IndexClose {day:string;close:string}
export interface IndexPrice {price:string;asOf:string}
export interface IndexTape {
  id:string;
  rows:IndexClose[];
  checkedAt:string;
  stale:boolean;
  trading:boolean;
  waiting?:'lunch'|'close';
  live?:IndexPrice;
}
export interface LevelInput {point:string;direction:'up'|'down';amount?:string}
export interface Level extends LevelInput {
  id:string;
  hit?:IndexPrice & {eventId:string;delivery?:Delivery['status']};
}
export interface IndexPlan {
  id:string;
  generation:string;
  armedAt:string;
  version:number;
  enabled:boolean;
  basis:'close'|'market';
  channelId?:string;
  channelVersion?:number;
  levels:Level[];
  updatedAt:string;
}
export interface IndexBoard {plans:IndexPlan[];tapes:IndexTape[]}
export interface PlanInput {
  version:number;
  basis:IndexPlan['basis'];
  channelId?:string;
  channelVersion?:number;
  levels:LevelInput[];
}
export const levelHit=(price:string,level:LevelInput)=>level.direction==='down'
  ? new Decimal(price).lte(level.point) : new Decimal(price).gte(level.point);
export function reference(tape:IndexTape,basis:IndexPlan['basis'],at=Date.now()):IndexPrice|undefined {
  if(tape.waiting==='close' || (basis==='market' && tape.waiting==='lunch'))return;
  if(basis==='market' && tape.trading) {
    const age=at-Date.parse(tape.live?.asOf??'');
    return age>=-5000 && age<=120_000?tape.live:undefined;
  }
  const row=tape.rows[0];
  if(!row || tape.stale)return;
  return {price:row.close,asOf:row.day};
}

const D=Decimal.clone({precision:64});
// Unit NAVs of different funds cannot be averaged. Express each amount as
// equivalent index exposure, using the close on that fund's exact NAV date.
export function estimateBasis(funds:FundView[],tape:IndexTape) {
  if(!funds.length)return;
  let cost=new D(0),units=new D(0);
  for(const fund of funds) {
    const match=tape.rows.find(row=>row.day===fund.nav.day);
    if(!match || fund.failedAt || fund.needsReview || !fund.totalCost || new D(fund.totalCost).lte(0) ||
      !fund.checkedAt || fund.nav.event || inferBenchmark(fund.name)?.code!==tape.id)return;
    cost=cost.plus(fund.totalCost);
    units=units.plus(new D(fund.value).div(match.close));
  }
  if(!units.gt(0))return;
  const point=cost.div(units).toFixed(2);
  if(!new D(point).gt(0))return;
  return {cost:cost.toFixed(),units:units.toFixed(),point,days:[...new Set(funds.map(f=>f.nav.day))].sort()};
}

export function validLevel(level:LevelInput) {
  return /^\d{1,8}(\.\d{1,2})?$/.test(level.point) && Number(level.point)>0 &&
    (!level.amount || /^\d{1,12}(\.\d{1,2})?$/.test(level.amount) && Number(level.amount)>0);
}
export function trialBasis(basis:ReturnType<typeof estimateBasis>,levels:LevelInput[]) {
  if(!basis)return;
  let cost=new D(basis.cost),units=new D(basis.units);
  for(const level of levels) {
    if(level.direction!=='down'||!level.amount||!validLevel(level))return;
    cost=cost.plus(level.amount);
    units=units.plus(new D(level.amount).div(level.point));
  }
  return cost.div(units).toFixed(2);
}

// Spacing is measured from one reference, not repeatedly compounded.
// Decimal splitting assigns any remaining cents to the last level.
export function ladder(price:string,step:number,count:number,budget:string,direction:LevelInput['direction']='down'):LevelInput[] {
  if(!Number.isInteger(count)||count<1||count>8||!(step>0)||step*count>=100||
    !/^\d{1,8}(\.\d{1,6})?$/.test(price)||Number(price)<=0)return [];
  if(budget && (!/^\d{1,12}(\.\d{1,2})?$/.test(budget)||new D(budget).lt(count/100)))return [];
  const amount=budget?new D(budget).div(count).toDecimalPlaces(2,D.ROUND_DOWN):null;
  const levels=Array.from({length:count},(_,i)=>({
    direction,point:new D(price).times(new D(100).plus(new D(step).times((i+1)*(direction==='down'?-1:1)))).div(100).toFixed(2),
    ...(amount && {amount:i+1<count?amount.toFixed(2):new D(budget).minus(amount.times(i)).toFixed(2)}),
  }));
  return levels.every(validLevel) && new Set(levels.map(l=>l.point)).size===count?levels:[];
}
