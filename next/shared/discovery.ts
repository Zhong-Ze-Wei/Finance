export const categories = {broad:'宽基',sector:'行业主题',style:'红利与风格',other:'其他'} as const;
export const venues = {SSE:'沪市',SZSE:'深市'} as const;
export type ETFCategory = keyof typeof categories;
export type Venue = keyof typeof venues;

// Percentages are percentage points throughout the UI, API and scheduler.
export const factorGroups = ['价格位置','趋势','波动与网格','回归通道','流动性','产品','指数'] as const;
const f = (label:string,unit:string,group:number,help:string) => ({label,unit,group,help});
export const factors = {
  price:f('收盘价','元',0,'当日未复权成交收盘价，价格提醒使用此口径。'),
  dd60:f('60 日回撤','%',0,'距近 60 个交易日最高收盘的变化，峰值为 0。'),
  dd252:f('一年回撤','%',0,'距近 252 个交易日最高收盘的变化。回撤超过 15% 等价于 ≤ −15%。'),
  dd756:f('三年回撤','%',0,'距近 756 个交易日最高收盘的变化。'),
  dd1260:f('五年回撤','%',0,'距近 1260 个交易日最高收盘的变化。'),
  rank252:f('一年价格分位','%',0,'最近 252 日低于当前价格的比例，平价计半。数值小表示价格位置低。'),
  rank756:f('三年价格分位','%',0,'在 756 日收盘价中的历史分位，与估值分位不同。'),
  rank1260:f('五年价格分位','%',0,'在 1260 日收盘价中的历史分位。'),
  rank2520:f('十年价格分位','%',0,'需 2520 根可比较日线，上市不足时保持未知。'),
  worst252:f('一年最大回撤','%',0,'过去 252 个收盘中，从任意前高到之后低点的最大跌幅，负数。'),
  ret1:f('当日涨跌','%',1,'与上一交易日收盘比较。'),
  ret5:f('5 日涨跌','%',1,'与 5 个交易日前的收盘比较。'),
  ret20:f('20 日涨跌','%',1,'与 20 个交易日前的收盘比较。'),
  ret60:f('60 日涨跌','%',1,'与 60 个交易日前的收盘比较。'),
  ret120:f('120 日涨跌','%',1,'与 120 个交易日前的收盘比较。'),
  ret252:f('一年涨跌','%',1,'与 252 个交易日前的收盘比较。'),
  ma20:f('距 20 日线','%',1,'收盘相对 20 日收盘均值的偏离。'),
  ma60:f('距 60 日线','%',1,'收盘相对 60 日收盘均值的偏离。'),
  ma120:f('距 120 日线','%',1,'收盘相对 120 日收盘均值的偏离。'),
  ma250:f('距 250 日线','%',1,'收盘相对 250 日收盘均值的偏离。'),
  above20:f('站上 20 日线','天',1,'截至当前连续收在 20 日线以上的天数，最多计 250 天。'),
  above60:f('站上 60 日线','天',1,'截至当前连续收在 60 日线以上的天数，最多计 250 天。'),
  trend:f('趋势开关','',1,'连续两日高于 20 日均线 1% 为强（1），低于 1% 为弱（−1），缓冲区保留上次状态。'),
  turn:f('转强至今','天',1,'从弱切换至强后经过的交易日数，切换当日为 0。当前弱或没有确认切换时不满足。'),
  rsi14:f('RSI 14','',1,'14 日 Wilder 相对强弱指标，范围 0 到 100。'),
  vol20:f('20 日波动率','%',2,'收盘对数收益样本标准差 × √252，年化。'),
  vol60:f('60 日波动率','%',2,'60 个收盘对数收益样本标准差 × √252。'),
  vol252:f('一年波动率','%',2,'252 个收盘对数收益样本标准差 × √252。'),
  atr14:f('14 日真实振幅','%',2,'近 14 日真实波幅的简单均值占当前收盘的比例。'),
  range60:f('60 日区间宽度','%',2,'60 日最高收盘相对最低收盘的涨幅。'),
  efficiency60:f('60 日方向效率','%',2,'净位移绝对值除以逐日绝对位移之和。低值表示往返多。'),
  crosses60:f('60 日穿越中线','次',2,'近 60 个收盘对该区间中位数的方向切换次数，恰好在中线时保持前侧。'),
  z60:f('60 日回归偏离','σ',3,'用前 60 日对数价格拟合趋势，今天相对外推值的残差，单位为拟合残差标准差。'),
  z120:f('120 日回归偏离','σ',3,'用前 120 日拟合，不含当日。偏离大不承诺后续反转。'),
  z250:f('250 日回归偏离','σ',3,'用前 250 日拟合，观察中长期通道。'),
  slope60:f('60 日回归斜率','%',3,'前 60 日对数价格回归斜率换算为每 20 日变动率。'),
  fit60:f('60 日拟合度','%',3,'前 60 日趋势回归的 R²，以百分数表示。'),
  amount:f('当日成交额','万元',4,'交易所当日场内成交金额，单位万元。'),
  med20:f('20 日成交额中位数','万元',4,'最近 20 个交易日成交额的中位数，减少偶发放量的影响。'),
  ratio20:f('成交额倍率','倍',4,'当日成交额与此前 20 日成交额中位数之比。'),
  fee:f('管理费＋托管费','%',5,'基金档案内两项年费率之和，不含交易摩擦。'),
  aum:f('披露规模','亿元',5,'档案中最近一次披露的净资产规模，披露期见详情。'),
  shares:f('场内份额','亿份',5,'交易所公布的当日份额，缺报保持未知。'),
  shares5:f('5 日份额变化','%',5,'与 5 个交易日前可对比份额相比，拆分、缺报和不可比期间跳过。'),
  age:f('交易历史','天',5,'截至快照的有效日线根数。'),
  indexDD:f('指数一年回撤','%',6,'已确定映射的跟踪指数近 252 日回撤，缺少基准历史时保持未知。'),
  index60:f('指数 60 日涨跌','%',6,'实际价格指数的 60 日涨跌。'),
  excess60:f('相对指数 60 日','%',6,'基金前复权价格变化减价格指数变化，包含分红和口径差异。'),
  tracking60:f('相对指数波动','%',6,'过去 60 日基金与价格指数日收益差的年化波动，仅用于比较。'),
};
export type Factor = keyof typeof factors;
export type FactorValues = Partial<Record<Factor, number>>;
export const factorIds = Object.keys(factors) as Factor[];
export type DiscoveryRow = {
  code:string; name:string; venue:Venue; category:ETFCategory; benchmark?:string; indexId?:string;
  manager?:string; aumDay?:string; first?:string; last?:string; signalSince?:string;
  notice?:string; issues:string[]; trail:number[]; values:FactorValues; available:boolean; comparable:number;
};
export type MarketInfo = {
  id:string; day:string; publishedAt:string; revision:number; universe:number; coverage:number;
  venues:Record<Venue,{total:number;priced:number;listed:number}>; complete:boolean;
  adjusted:number; mapped:number; relative?:number; actions:number; calendarFrom:string; calendarTo:string;
  baseDays:string[]; problems:string[];
};
export type Snapshot = { info:MarketInfo; rows:DiscoveryRow[] };
export type RefreshStatus = {
  phase:'idle'|'loading'|'ready'|'partial'|'error';
  updatedAt:string; startedAt?:string; nextAttempt?:string; note?:string; completed?:number; expected?:number;
};
export function formatFactor(key: Factor, value?: number) {
  if (value == null || !Number.isFinite(value)) return '暂无';
  if (key==='trend') return value>0?'偏强':'偏弱';
  if (key==='turn' && value<0) return '未转强';
  if (key==='turn' && value===0) return '今日转强';
  const unit=factors[key].unit;
  if (unit==='万元' && value>=10000) return (value/10000).toFixed(2)+' 亿';
  return value.toLocaleString('zh-CN',{maximumFractionDigits:unit==='元'?3:2})+unit;
}
