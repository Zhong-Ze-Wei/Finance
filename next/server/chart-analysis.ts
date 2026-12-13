import { technicalFactors } from './technical-factors.ts';
import { Decimal } from 'decimal.js';
import type { AiClient, Bar, PositionView, Rule } from '../shared/contracts.ts';
import { factorValues } from './domain.ts';
import { hasOpenHolding } from '../shared/holding.ts';
import type { AnalysisFocus, AnalysisHistory } from '../shared/analysis-focus.ts';

const focusInstructions:Record<AnalysisFocus,string>={
  'long-term':'本次重点是超长周期的低买高卖观察，不是日内择时。优先解释120/250日均线与所给历史能支持的趋势，再核对用户观察理由、已有目标价和仍需等待的条件。短期RSI或一根K线只能作为补充，不得据此推翻长期逻辑。低于历史高点或均线不等于估值便宜；未提供净值、估值或基本面时不得声称被低估。没有多年数据时明确不能验证完整长周期。',
  risk:'本次重点是反面证据和持有逻辑的风险复核。优先列出所给数据中与用户观察理由相矛盾的证据、回撤与波动风险、能够检验而非保证的逻辑失效条件。区分已出现的事实与尚未发生的风险情景，不为了凑结论编造利空新闻或基本面。没有持有理由时明确无法验证原买入逻辑。',
  technical:'本次重点是解释已计算技术证据：均线排列、Vegas通道、RSI与ATR分别表示什么、它们在本标的上是否相互支持，以及数据预热或缺失限制。优先使用已给数值，不让指标机械投票，不把技术信号当作确定买卖结论。',
};

/** Keep market evidence and the user's intent, while computing exact indicators
 * on the server instead of spending model tokens recalculating a long OHLC dump. */
export function chartAnalysisInput(view: PositionView, bars: Bar[], rules: Rule[] = [], focus:AnalysisFocus='long-term'): Parameters<AiClient['complete']>[0] & { history: AnalysisHistory } {
  const closed = bars.filter(bar=>!view.quote || bar.time<=view.quote.asOf);
  const sma: Record<string,string|null> = {};
  for (const window of [20,60,120,250]) sma[String(window)] = closed.length >= window ? closed.slice(-window).reduce((sum,bar)=>sum.plus(bar.close),new Decimal(0)).div(window).toSignificantDigits(16).toFixed() : null;
  const held = hasOpenHolding(view);
  const quote = view.quote && {price:view.quote.price,currency:view.quote.currency,asOf:view.quote.asOf,source:view.quote.source,quality:view.quote.quality,changePercent:view.quote.changePercent,changeBasis:view.instrument.market==='crypto'?'rolling24h':'previousClose'};
  const lastClosed=closed.at(-1), factors={...factorValues(closed),...technicalFactors(closed)};
  const quoteToSmaDeviation:Record<string,string|null>={};
  const quoteVsMovingAverages:Record<string,'above'|'below'|'equal'|null>={};
  for(const [window,average] of Object.entries(sma)) {
    quoteToSmaDeviation[window]=quote&&average&&new Decimal(average).gt(0)?new Decimal(quote.price).div(average).minus(1).mul(100).toSignificantDigits(16).toFixed():null;
    quoteVsMovingAverages[window]=quote&&average?new Decimal(quote.price).eq(average)?'equal':new Decimal(quote.price).gt(average)?'above':'below':null;
  }
  const movingAveragesDescending=Object.entries(sma).filter((entry):entry is [string,string]=>entry[1]!==null).map(([window,value])=>({sessions:Number(window),value})).sort((a,b)=>new Decimal(b.value).cmp(a.value)||a.sessions-b.sessions);
  const ordered=[20,60,120,250].map(window=>sma[String(window)]);
  const smaArrangement=ordered.some(value=>value===null)?'insufficient':ordered.slice(1).every((value,index)=>new Decimal(ordered[index]!).gt(value!))?'bullish':ordered.slice(1).every((value,index)=>new Decimal(ordered[index]!).lt(value!))?'bearish':'mixed';
  const firstClosed = closed[0];
  const from = firstClosed?.sessionDate ?? firstClosed?.time.slice(0, 10) ?? null;
  const to = lastClosed?.sessionDate ?? lastClosed?.time.slice(0, 10) ?? null;
  const elapsedDays = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : NaN;
  const history: AnalysisHistory = {
    sessions: closed.length,
    from,
    to,
    calendarDaysInclusive: Number.isInteger(elapsedDays) && elapsedDays >= 0 ? elapsedDays + 1 : null,
  };
  const monthlyCloses = new Map<string, { date: string; close: string }>();
  if (focus === 'long-term') {
    for (const bar of closed) {
      const date = bar.sessionDate ?? bar.time.slice(0, 10);
      monthlyCloses.set(date.slice(0, 7), { date, close: bar.close });
    }
  }
  const context = {
    analysisFocus:focus,
    instrument:{name:view.instrument.name,symbol:view.instrument.symbol,currency:view.instrument.currency,referenceNote:view.instrument.verificationNote},
    holding:held?{status:'held',quantity:view.quantity,averageCost:view.averageCostKnown===false?null:view.averageCost,direction:view.direction,profit:view.profit,profitPercent:view.profitPercent}:{status:view.holdingSummary?'closed':'watch_only',quantity:null,averageCost:null,profit:null},
    observationThesis:view.thesis || null,liveQuote:quote,
    dataBasis:'已收盘日线，未复权；time是数据可用时点，sessionDate是交易日；不含分红、费用或历史交易',
    history,
    lastAvailableCloseByMonth: [...monthlyCloses.values()].slice(-26),
    closedSessionPrice:lastClosed?.close??null,closedSessionDate:lastClosed?.sessionDate??lastClosed?.time.slice(0,10)??null,
    indicators:{basis:'last_closed_session',rsi:factors.rsi,technicalVersion:factors.version,ema:{'12':factors.ema12,'144':factors.ema144,'169':factors.ema169},atr14:factors.atr14,atrPercent:factors.atrPercent,vegas:factors.vegas,closedPriceToSma20DeviationPercent:factors.maDeviation,sma,movingAveragesDescending,smaArrangement},
    quoteToSmaDeviation,quoteVsMovingAverages,
    recentBars:{columns:['sessionDate','open','high','low','close','volume'],rows:closed.slice(-60).map(b=>[b.sessionDate??b.time.slice(0,10),b.open,b.high,b.low,b.close,b.volume??null])},
    configuredRules:rules.filter(rule=>rule.positionId===view.id).map(rule=>({name:rule.name,enabled:rule.enabled,metric:rule.metric,operator:rule.operator,threshold:rule.threshold})),
  };
  return {history,system:focusInstructions[focus]+'\n'+'你是长期价格观察助手。严格区分事实、条件推测和未知，只使用所给行情与已计算指标，不编造新闻或用户交易。holding.status=watch_only 表示仅自选关注：未记录实际持仓、数量成本未知；不得假定已有持仓、盈利、亏损、买入价或建议卖出已有仓位。holding.status=closed 表示已清仓，当前没有仓位。held 才可引用所给持仓数据。liveQuote是带来源时点的最新报价，过期/休市必须明确；closedSessionPrice/Date是上一根已收盘日线，二者可能不同，不能混用。liveQuote.changeBasis=rolling24h 必须写“滚动24小时涨跌”，不能写日内/当日；previousClose 才是相对上一交易日收盘。indicators.basis=last_closed_session：RSI、均线、closedPriceToSma20DeviationPercent依据已收盘日线，其中偏离仅描述closedSessionPrice，不是最新报价。最新报价的均线偏离仅使用quoteToSmaDeviation，最新报价在均线上/下仅使用quoteVsMovingAverages。均线从高到低的数值排序严格按movingAveragesDescending；不得自行调换长短均线次序或把收盘因子套到现价。smaArrangement只有bullish/bearish才可分别称完整多头/空头排列；mixed必须说排列交错，不能因现价低于全部均线就称均线空头排列。单个时点的均线位置不能证明均线斜率或过去持续下跌。configuredRules含启用和暂停的已配置提醒；enabled=false必须说明已暂停，不得说没有配置，也不得声称会发送通知。enabled=true仅表示配置启用，不证明已触发或送达。历史区间由系统展示，正文只解释覆盖范围能支持什么结论。若提供按月摘要，每项是该月样本内最后一根日线的收盘价；当前月或覆盖不全的月份不能视作完整月线。若引用跨度，只使用给定的起止日期或含首尾的自然日数；日线根数不能当作自然日数，不得将其换算成月数或年数。缺失指标不得编造。面向普通用户输出自然中文，禁止在报告中展示 JSON 字段名、内部状态值、代码标识符或数据结构；例如用“仅关注，未记录持仓”“尚未配置提醒”“现价相对均线的偏离”“已收盘价格相对均线的偏离”解释对应信息。SMA、RSI等指标可保留常用缩写。用中文 Markdown 写一份约600–1000字的完整观察报告，按本次重点组织，同时覆盖：价格及来源时点、短中长期趋势与均线/RSI证据、近期K线/波动、与用户已配置价位条件的关系、下一步值得观察的条件与不确定性。缺少配置阈值要说明；新增观察价位只能标为基于所给数据的参考，不声称用户已设定。避免确定性买卖指令或收益承诺；日线未复权，不能据此声称总回报。',prompt:JSON.stringify(context),purpose:`position-chart-v9:${focus}`,maxTokens:4096,reasoning:'off'};
}
