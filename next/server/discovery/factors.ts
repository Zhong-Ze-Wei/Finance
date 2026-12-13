import { tradingNotice } from './disclosures.ts';
import type { DiscoveryRow,ETFCategory,FactorValues } from '../../shared/discovery.ts';
import { knownFundSuspensions } from '../strategy-fund-actions.ts';
import type { Packet } from './feed.ts';
import type { Daily,Listing } from './sources.ts';

const wide = /^(?:中证(?:A(?:50|100|500)|100|200|500|700|800|1000|2000|全指)|沪深300|上证(?:50|180|380|综合|科创板(?:50|100|200|综合))|深证(?:100|成份|综合)|创业板(?:50|综合)?|科创(?:50|100|200)|中证科创创业50|国证(?:2000|A指)|北证50)(?:指数|成份指数|综指|ETF|$)/i;
export function classify(name:string,index?:string): ETFCategory {
  const text=(index || name).replace(/[\s·]/g,'');
  if(/红利|低波|价值|成长|质量|动量|等权|股息|基本面|央企|ESG|现金流|高贝塔|稳健|策略/i.test(text)) return 'style';
  if (wide.test(text)) return 'broad';
  return index ? 'sector' : 'other';
}
const exact:Record<string,string>={
  '沪深300指数':'sh000300','上证综合指数':'sh000001','上证指数':'sh000001','中证500指数':'sh000905',
  '中证1000指数':'sh000852','创业板指数':'sz399006','创业板指':'sz399006','深证成份指数':'sz399001',
  '上证50指数':'sh000016','上证180指数':'sh000010','深证100指数(价格)':'sz399330',
  '上证科创板50成份指数':'sh000688','中证A500指数':'sh000510','中证全指指数':'sh000985',
  // SZSE directory, 2026-12-11. Join the exact profile benchmark of a listed
  // member to the exchange index code. Prefer the Shanghai quote for dual codes.
  '细分有色':'sh000811',
  '细分机械':'sh000812',
  '细分化工':'sh000813',
  '细分食品':'sh000815',
  '中证国有企业红利指数':'sh000824',
  '中证中央企业红利指数':'sh000825',
  '中证央企结构调整指数':'sh000860',
  '中证央企创新驱动指数':'sh000861',
  '中证A100指数':'sh000903',
  '中证800指数':'sh000906',
  '沪深300金融地产指数':'sh000914',
  '沪深300成长指数':'sh000918',
  '中证红利指数':'sh000922',
  '中证能源指数':'sh000928',
  '中证主要消费指数':'sh000932',
  '中证医药卫生指数':'sh000933',
  '中证金融地产指数':'sh000934',
  '中证通信服务指数':'sh000936',
  '中证内地新能源主题指数':'sh000941',
  '中证内地地产主题指数':'sh000948',
  '中证农业主题指数':'sh000949',
  '中证内地低碳经济主题指数':'sh000977',
  '中证全指能源指数':'sh000986',
  '中证全指原材料指数':'sh000987',
  '中证全指可选消费指数':'sh000989',
  '中证全指医药卫生指数':'sh000991',
  '中证全指金融地产指数':'sh000992',
  '中证全指信息技术指数':'sh000993',
  '中证全指公用事业指数':'sh000995',
  '深证成份指数(价格)':'sz399001',
  '中小企业100指数':'sz399005',
  '创业板指数(价格)':'sz399006',
  '深证300价格':'sz399007',
  '创业板300':'sz399012',
  '创业板200指数':'sz399019',
  '创业板综合指数':'sz399102',
  '创业板软件指数':'sz399264',
  '创业板新能源指数':'sz399266',
  '创业板医药卫生指数':'sz399275',
  '创业板科技指数':'sz399276',
  '深圳物联网50指数':'sz399285',
  '国证创业板中盘精选88指数':'sz399291',
  '创业板大盘指数':'sz399293',
  '创业板低波价值指数':'sz399295',
  '创业板动量成长指数':'sz399296',
  '国证2000指数':'sz399303',
  '深证红利指数':'sz399324',
  '深证成长40指数':'sz399326',
  '深证300价值指数':'sz399348',
  '国证在线消费指数':'sz399361',
  '国证民企领先100指数':'sz399362',
  '国证粮食产业指数':'sz399365',
  '国证大盘成长指数':'sz399372',
  '国证大盘价值指数':'sz399373',
  '国证ESG300指数':'sz399378',
  '国证通信指数':'sz399389',
  '国证有色金属行业指数':'sz399395',
  '国证食品饮料行业指数':'sz399396',
  '国证交通运输行业指数':'sz399433',
  '国证证券龙头指数':'sz399437',
  '国证绿色电力指数':'sz399438',
  '国证石油天然气指数':'sz399439',
  '国证生物医药指数':'sz399441',
  '央视财经50指数':'sz399550',
  '深证电子信息传媒产业50指数':'sz399610',
  '中小创业企业400指数':'sz399624',
  '创业板成长指数':'sz399667',
  '创业板50指数':'sz399673',
  '深证基本面60指数':'sz399701',
  '深证基本面120指数':'sz399702',
  '深证主板50指数':'sz399750',
  '中证新能源指数':'sz399808',
  '深证50指数':'sz399850',
  '中证800地产指数':'sz399965',
  '中证传媒指数':'sz399971',
  '中证全指证券公司指数':'sz399975',
  '中证新能源汽车指数':'sz399976',
  '中证银行指数':'sz399986',
  '中证医疗指数':'sz399989',
  '中证信息安全主题指数':'sz399994',
};
export const benchmarkIds = [...new Set(Object.values(exact))];
export function benchmarkId(benchmark?:string) {
  return benchmark && Object.hasOwn(exact,benchmark) ? exact[benchmark] : undefined;
}
// Mainland CSI benchmarks 300/500/A100 can be quoted under dual codes.
export function matchesListing(expected:string|undefined,listed:string|undefined) {
  if(!expected||!listed||expected.slice(2)===listed)return true;
  return (expected==='sh000300' && listed==='399300') || (expected==='sh000905' && listed==='399905') ||
    (expected==='sh000903' && listed==='399903');
}
function sum(a:number[]) { return a.reduce((x,y)=>x+y,0); }
function median(prices:number[]) {
  const a=prices.slice().sort((x,y)=>x-y);
  return (a[Math.floor((a.length-1)/2)] + a[Math.floor(a.length/2)])/2;
}
const change=(a:number,b:number)=>(a/b-1)*100;
function std(values:number[]) {
  const mean=sum(values)/values.length;
  return Math.sqrt(sum(values.map(v=>(v-mean)**2))/(values.length-1));
}
function regression(prices:number[],n:number) {
  const y=prices.slice(-n-1,-1).map(v=>Math.log(v)),x0=(n-1)/2,y0=sum(y)/n;
  let num=0,den=0,total=0;
  for(let i=0;i<n;i++) {
    num+=(i-x0)*(y[i]-y0);den+=(i-x0)**2;total+=(y[i]-y0)**2;
  }
  const beta=num/den;
  const sigma=Math.sqrt(Math.max(0,total-num*beta)/(n-2));
  return {slope:100*Math.expm1(beta*20),fit:total>1e-14?Math.min(100,100*num*beta/total):undefined,
    z:sigma>1e-9 ? (Math.log(prices.at(-1)!)-y0-(n-x0)*beta)/sigma : undefined};
}
function rsi(a:number[]) {
  let gain=0,loss=0;
  for(let i=1;i<a.length;i++) {
    const d=a[i]-a[i-1];
    gain=(i>14?gain*13/14:gain)+Math.max(0,d)/14;
    loss=(i>14?loss*13/14:loss)+Math.max(0,-d)/14;
  }
  return gain+loss>0 ? 100*gain/(gain+loss) : 50;
}
function trendState(a:number[],span:number) {
  let total=0,above=0,side=0,transition=-1,prior=0,pending=0;
  for(let i=0;i<a.length;i++) {
    total+=a[i]-(i>=span?a[i-span]:0);
    if(i+1<span) continue;
    above=a[i]>total/span+1e-10 ? above+1 : 0;
    const flag=a[i]>1.01*total/span+1e-10 ? 1 : a[i]<.99*total/span-1e-10 ? -1 : 0;
    if (flag && pending===flag && flag!==side) {prior=side;side=flag;transition=i;}
    pending=flag;
  }
  return {avg:total/span,above:Math.min(250,above),side,turn:side===1 && prior===-1?a.length-1-transition:-1};
}
export function priceFactors(closes:number[], daily:Daily[]=[]) {
  const v:FactorValues={};
  const close=closes.at(-1)!;
  const length=closes.length;
  if(!length) return v;
  for(const n of [60,252,756,1260,2520] as const) if(length>=n) {
    const period=closes.slice(-n);
    if(n!==2520) v[('dd'+n) as 'dd60']=change(close,Math.max(...period));
    if(n!==60) v[('rank'+n) as 'rank252']=period.reduce((s,x)=>s+(x<close?1:x===close?.5:0),0)*100/n;
    if(n===252) {
      let peak=period[0],worst=0;
      for(const p of period) {peak=Math.max(peak,p);worst=Math.min(worst,change(p,peak));}
      v.worst252=worst;
    }
  }
  for(const n of [1,5,20,60,120,252] as const)
    if(length>n) v[('ret'+n) as 'ret1']=change(close,closes.at(-n-1)!);
  for(const n of [20,60,120,250] as const) if(length>=n) {
    const trend=trendState(n===20?closes:closes.slice(-n-250),n);
    v[('ma'+n) as 'ma20']=change(close,trend.avg);
    if(n===20 || n===60) v[n===20?'above20':'above60']=trend.above;
    if(n===20 && length>=21 && trend.side) {
      v.trend=trend.side;
      v.turn=trend.turn;
    }
  }
  if (length>=15) v.rsi14=rsi(closes);
  if (length>=15 && daily.length>=14) {
    const prior=closes.slice(-15,-1);
    const ranges=daily.slice(-14).map((r,i)=>{
      const k=closes.at(i-14)!/r.close;
      return Math.max(r.high*k,prior[i])-Math.min(r.low*k,prior[i]);
    });
    v.atr14=100*sum(ranges)/14/close;
  }
  for(const n of [20,60,252] as const) if(length>n) {
    const values=closes.slice(-n-1);
    v[('vol'+n) as 'vol20']=std(values.slice(1).map((x,i)=>Math.log(x/values[i])))*Math.sqrt(252)*100;
  }
  if(length>=60) {
    const vals=closes.slice(-60),mid=median(vals);
    let path=0,side=0,count=0;
    for(let i=0;i<vals.length;i++) {
      if(i>0) path+=Math.abs(vals[i]-vals[i-1]);
      const now=Math.sign(vals[i]-mid);
      if(now && side && side!==now) count++;
      if(now) side=now;
    }
    v.crosses60=count;
    v.range60=change(Math.max(...vals),Math.min(...vals));
    if(path>0) v.efficiency60=100*Math.abs(vals.at(-1)!-vals[0])/path;
  }
  for(const n of [60,120,250] as const) if(length>n) {
    const {slope,fit,z}=regression(closes,n);
    v[('z'+n) as 'z60']=z;
    if(n===60) { v.slope60=slope;v.fit60=fit; }
  }
  return v;
}
export type Basis = { calendar: string[]; day:string; benchmarks:Map<string,Daily[]>; priorShares?: Map<string,number> };
// Never bridge an unknown trading day or an unconfirmed split. Older data
// remains viewable on the raw chart but cannot manufacture a signal here.
export function aligned(rows:Daily[],calendar:string[],suspended?:Set<string>) {
  let i=rows.length-1,j=calendar.length-1;
  for(;i>=0 && j>=0;j--) {
    if (suspended?.has(calendar[j]) && rows[i].day!==calendar[j]) continue;
    if (rows[i].day!==calendar[j]) break;
    i--;
  }
  return rows.slice(i+1);
}
export function product(f:Listing,p:Packet,b:Basis): DiscoveryRow {
  const meta=p.profile?.value;
  const benchmark=meta?.benchmark;
  const expected=benchmarkId(benchmark);
  const listed=f.indexCode?.match(/^(\d{6})(?:\s|$)/)?.[1];
  const indexId=matchesListing(expected,listed)?expected:undefined;
  const history=p.history?.value.rows.filter(r=>r.day<=b.day && (!meta?.established || r.day>=meta.established)) ?? [];
  const last=history.at(-1);
  const available=last?.day===b.day;
  const row:DiscoveryRow={code:f.code,name:meta?.name || f.name,venue:f.venue,benchmark,indexId,
    manager:meta?.manager || f.manager,category:classify(f.name,benchmark),aumDay:meta?.aumDay,first:history[0]?.day,
    last:last?.day,available,values:{},issues:[],trail:[],comparable:0};
  if (p.adjusted?.value.source==='sohu') row.issues.push('备选行情按除权参考衔接，自 2021 年起');
  if (!available || !last) {
    const halt=tradingNotice(f.code,b.day,last?.day);
    row.issues.push(halt?halt.day+' 起停牌':last?'今日行情未齐':'缺少历史行情');
    if(halt)row.notice=halt.url;
    return row;
  }
  const v=row.values;
  v.price=last.close;v.amount=last.amount/10000;v.age=history.length;
  v.fee=meta?.fee;
  if(meta?.aumDay && meta.aumDay<=b.day) v.aum=meta.aum;
  if(!benchmark) row.issues.push('未确认跟踪指数，单独展示');
  if(expected&&!indexId) row.issues.push('指数代码与目录不符，暂停相对比较');
  if(!p.actions || p.actions.value.incomplete) row.issues.push('分红拆分资料不全');
  if(f.shareDay===b.day && f.shares) {
    v.shares=f.shares/1e8;
    const past=b.priorShares?.get(f.code);
    if(past && p.actions && !p.actions.value.incomplete && !p.actions.value.splits.some(s=>s.reported>=(b.calendar.at(-7) || ''))) {
      const delta=change(f.shares,past);
      if(Math.abs(delta)<45) v.shares5=delta;
    }
  }
  const suspension=knownFundSuspensions(f.code);
  const raw=aligned(history,b.calendar,suspension);
  if(raw.length>=20) v.med20=median(raw.slice(-20).map(r=>r.amount))/10000;
  if(raw.length>=21) v.ratio20=last.amount/median(raw.slice(-21,-1).map(r=>r.amount));
  const adjusted=aligned((p.adjusted?.value.rows ?? []).filter(r=>r.day<=b.day && (!meta?.established || r.day>=meta.established)),b.calendar,suspension);
  if (!adjusted.length || Math.abs(adjusted.at(-1)!.close-last.close)>.00051) {
    row.issues.push('价格口径待核对');return row;
  }
  let start=Math.max(0,adjusted.length-raw.length);
  for(let i=adjusted.length-1;i>start;i--) {
    if(Math.abs(change(adjusted[i].close,adjusted[i-1].close))>22) {
      start=i;row.issues.push('异常跳变前的价格不参与计算');break;
    }
  }
  const daily=adjusted.slice(start);
  const closes=daily.map(r=>r.close);
  if(closes.length<Math.min(history.length,2520)) row.issues.push('只用连续可比区间计算');
  row.comparable=closes.length;
  row.trail=closes.slice(-60);
  Object.assign(v,priceFactors(closes,daily));
  if(v.turn!==undefined && v.turn>=0) row.signalSince=daily.at(-1-v.turn)?.day;
  const idx=indexId && b.benchmarks.get(indexId);
  if(idx && idx.at(-1)?.day===b.day) {
    if(idx.length>=252) v.indexDD=change(idx.at(-1)!.close,Math.max(...idx.slice(-252).map(r=>r.close)));
    if(idx.length>=61) {
      const points=idx.slice(-61);
      v.index60=change(points.at(-1)!.close,points[0].close);
      if(v.ret60!==undefined && points.every((q,i)=>q.day===daily.at(i-61)?.day)) {
        v.excess60=v.ret60-v.index60;
        v.tracking60=std(points.slice(1).map((q,i)=>change(closes.at(i-60)!,closes.at(i-61)!)-change(q.close,points[i].close)))*Math.sqrt(252);
      }
    }
  }
  for(const k of Object.keys(v) as (keyof FactorValues)[]) {
    const value=v[k];
    if(value==null || !Number.isFinite(value)) delete v[k];
    else v[k]=+value.toFixed(6);
  }
  return row;
}
