import {factors,type Factor,type DiscoveryRow,type MarketInfo,type Venue,type ETFCategory} from './discovery.ts';

export const comparisons={gte:'≥',lte:'≤',eq:'=',gt:'>',lt:'<'} as const;
export type Compare=keyof typeof comparisons;
export type Atom={field:string;op:Compare;value:number};
export type Condition=Atom|{all:Condition[]}|{any:Condition[]}|{not:Condition}|{during:{days:number;atLeast:number;where:Condition}};
export type Formula={key:string;name:string;formula:string};
export type SortBy={field:string;order:'asc'|'desc'};
export type ScreenSpec={
  schema:'etf/1'; venues:Venue[]; categories: ETFCategory[]; query:string; where:Condition;
  group:boolean; sort:SortBy; formulas:Formula[];
  top?:{n:number;by:'universe'|'category'|'index'};
};
export type Template={id:string;title:string;signal:string;spec:ScreenSpec};
export const atom=(field:Factor,op:Compare,value:number):Atom=>({field,op,value});
function preset(id:string,title:string,signal:string,all:Condition[],field:Factor='med20',order:'asc'|'desc'='desc'):Template {
  return {id,title,signal,spec:{schema:'etf/1',venues:['SSE','SZSE'],categories:[],query:'',where:{all},group:true,sort:{field,order},formulas:[]}};
}
export const templates:Template[]=[
  preset('all','全部方向','按近 20 日成交额中位数排序',[]),
  preset('recover','回撤后企稳','回落后连续站上均线',[atom('dd252','lte',-15),atom('above60','gte',2),atom('med20','gte',3000)],'dd252','asc'),
  preset('low','长周期低位','在过去三年处于较低位置',[atom('rank756','lte',25),atom('med20','gte',1000)],'rank756','asc'),
  preset('cost','同指数挑产品','先看持续成交，再看费率',[atom('med20','gte',3000),atom('fee','lte',.3)],'fee','asc'),
  preset('fish','趋势转强','20 日线 · 缓冲 1% · 连续两日确认',[atom('trend','eq',1),atom('turn','gte',0),atom('turn','lte',4)],'turn','asc'),
  preset('grid','区间震荡','观察往返和区间宽度，不预测收益',[atom('efficiency60','lte',20),atom('crosses60','gte',6),atom('range60','gte',8),atom('med20','gte',1000)],'crosses60'),
  preset('regression','回归下沿','与昨日已知通道比较',[atom('z60','lte',-1.5),atom('fit60','gte',25),atom('med20','gte',1000)],'z60','asc'),
];
export const opportunityTemplates=['low','recover','cost'].map(id=>templates.find(t=>t.id===id)!);
export type OpportunityResult=ScreenResult & {counts:Record<string,number>};
export type Candidate = DiscoveryRow & {custom?:Record<string,number>};
export type MatchGroup={key:string;representative:Candidate;count:number;related:number;also:Candidate[]};
export type ScreenResult={
  runId:string;info:MarketInfo;matched:number;unknown:number;eligible:number;total:number;page:number;size:number;
  incomplete?:Candidate[];groups:MatchGroup[];steps:{name:string;matched:number;unknown:number}[];spec:ScreenSpec;warnings:string[];
};
export type Explanation={code:string;available:boolean;included:boolean;result:boolean|null;unknown:string[];checks:{label:string;value:number|null;result:boolean|null}[]};
export type SavedScreen={id:string;name:string;spec:ScreenSpec;version:number;createdAt:string;updatedAt:string};
export function labelOf(key:string,spec:ScreenSpec) {
  return Object.hasOwn(factors,key)?factors[key as Factor].label:spec.formulas.find(x=>x.key===key)?.name??key;
}
export function describe(q:Condition,spec:ScreenSpec):string {
  if('all' in q || 'any' in q){
    const list='all' in q?q.all:q.any;
    return !list.length?'全部产品':list.map(x=>'field' in x?describe(x,spec):'('+describe(x,spec)+')').join('all' in q?' 且 ':' 或 ');
  }
  if('not' in q)return '排除 ('+describe(q.not,spec)+')';
  if('during' in q)return '近 '+q.during.days+' 日中至少 '+q.during.atLeast+' 日满足 '+describe(q.during.where,spec);
  const unit=Object.hasOwn(factors,q.field)?factors[q.field as Factor].unit:'';
  return labelOf(q.field,spec)+' '+comparisons[q.op]+' '+q.value+unit;
}
export function rowKey(r:DiscoveryRow,group:boolean) {
  return group && r.benchmark ? 'index:'+r.benchmark : 'etf:'+r.code;
}
export function valueOf(row:Candidate,key:string) {
  return Object.hasOwn(factors,key) ? row.values[key as Factor]:row.custom?.[key];
}
export function watchInstrument(row:DiscoveryRow) {
  const code=row.code,priceId=(row.venue==='SSE'?'sh':'sz')+code;
  return {id:'cn:'+priceId,name:row.name,symbol:row.venue+':'+code,market:'cn' as const,type:'etf' as const,currency:'CNY',priceSource:'sina' as const,
    priceId,newsKeywords:[row.name,...(row.benchmark?[row.benchmark]:[]),code],verified:true};
}
