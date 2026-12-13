import { Decimal } from 'decimal.js';
import type { Bar } from '../shared/contracts.ts';
import { strategyGap, type SkippedStrategySignal, type StrategyCalendar, type StrategyFundAction, type StrategyGap, type StrategySignal } from '../shared/strategy-data.ts';
import { AppError, createRsiAccumulator, decimal, movingAverageDeviation } from './domain.ts';

export function strategyInputs(input: Record<string,unknown>) {
  const metric = input.metric ?? 'price';
  if (metric !== 'price' && metric !== 'rsi' && metric !== 'maDeviation') throw new AppError('回测指标无效');
  const buy = decimal(input.buy,'买入阈值',{positive:metric==='price'}), sell = decimal(input.sell,'卖出阈值',{positive:metric==='price'});
  const capital = decimal(input.capital,'起始资金',{positive:true});
  const feeBps = decimal(input.feeBps ?? '0','手续费',{nonnegative:true});
  if (new Decimal(buy).gte(sell)) throw new AppError(metric==='price'?'买入价必须低于卖出价':'买入阈值必须低于卖出阈值');
  if (metric==='rsi' && (new Decimal(buy).lt(0) || new Decimal(sell).gt(100))) throw new AppError('RSI 阈值须在 0 到 100 之间');
  if (new Decimal(feeBps).gt(1000)) throw new AppError('手续费不能超过 1000 个基点（10%）');
  const date = (value: unknown) => {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AppError('日期格式不正确');
    const ms = Date.parse(value);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,10)!==value) throw new AppError('日期不正确');
    return value;
  };
  const from=date(input.from), to=date(input.to);
  if(from && to && from>to) throw new AppError('开始日期不能晚于结束日期');
  return {metric,buy,sell,capital,feeBps,from,to};
}

export function backtestStrategy(input: ReturnType<typeof strategyInputs>, history: Bar[], calendar: StrategyCalendar = 'observed', fundActions: StrategyFundAction[] = []) {
  const day = (bar:Bar)=>bar.sessionDate || bar.time.slice(0,10);
  const bars=history.filter(bar=>(!input.from || day(bar)>=input.from)&&(!input.to || day(bar)<=input.to));
  if(bars.length<2)throw new AppError('所选区间至少需要两根有效日线',422);
  if(bars.length>5000)throw new AppError('最多支持 5000 根日线');
  const initial=new Decimal(input.capital),feeRate=new Decimal(input.feeBps).div(10000);
  const buy=new Decimal(input.buy), sell=new Decimal(input.sell);
  let cash=initial, units=new Decimal(0), peak=initial, drawdown=new Decimal(0), fees=new Decimal(0);
  let pending: StrategySignal | null = null;
  const skippedSignals: SkippedStrategySignal[] = [];
  const gaps: StrategyGap[] = [];
  const trades: {side:'buy'|'sell';signalDay:string;fillDay:string;price:string;fee:string;units:string}[]=[];
  const points: {time:string;sessionDate:string;equity:string;benchmark:string;factor:string|null}[]=[];
  let rsi = input.metric==='rsi' ? createRsiAccumulator() : null;
  const window: Bar[] = [];
  let warmupBars=0, unavailableBars=0;
  function observe(bar:Bar,close:Decimal):string|null {
    if(input.metric==='price') return close.toFixed();
    if(rsi) {rsi.push(close);return rsi.value();}
    window.push({ ...bar, close:close.toFixed() });
    if(window.length>20)window.shift();
    return movingAverageDeviation(window);
  }
  const buyCostFactor = new Decimal(1).plus(feeRate);
  let benchmarkUnits=initial.div(buyCostFactor).div(decimal(bars[0].open,'开盘价',{positive:true}));
  let benchmarkCash = new Decimal(0), strategyReceivable = new Decimal(0), benchmarkReceivable = new Decimal(0);
  let payments: { day: string; strategy: Decimal; benchmark: Decimal }[] = [];
  let previousDay='';
  const source = input.metric==='price' ? bars : history.filter(bar=>!input.to || day(bar)<=input.to);
  const actions = fundActions.filter(action => action.day > day(source[0]) && action.day <= day(bars.at(-1)!))
    .sort((a,b)=>a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind));
  const suspended = new Set(actions.flatMap(action=>action.kind==='split' && action.suspended ? [action.day] : []));
  let shareScale = actions.reduce((scale,action)=>action.kind==='split'?scale.mul(action.ratio):scale,new Decimal(1));
  let factorNumerator = new Decimal(1), factorDenominator = new Decimal(1), actionIndex = 0;
  for(const bar of source){
    const sessionDate=day(bar);
    if(sessionDate<=previousDay)throw new AppError('回测日线必须按交易日递增且不重复');
    const gap = previousDay ? strategyGap(calendar, previousDay, sessionDate, suspended) : null;
    previousDay=sessionDate;
    if (gap) {
      if (rsi) rsi = createRsiAccumulator();
      window.length = 0;
      factorNumerator = factorDenominator = new Decimal(1);
      if (!points.length) warmupBars = 0;
      else gaps.push(gap);
      if (pending) {
        skippedSignals.push({ ...pending, expectedFillDay: gap.from });
        pending = null;
      }
    }
    const close=new Decimal(decimal(bar.close,'收盘价',{positive:true}));
    // Record entitlement on the ex-date using the shares held before the open.
    // Pay into cash only when the payment date is reached.
    let sessionSplit = new Decimal(1), sessionDividend = new Decimal(0);
    while (actionIndex < actions.length && actions[actionIndex].day <= sessionDate) {
      const action = actions[actionIndex++];
      if (action.kind === 'split') {
        shareScale = shareScale.div(action.ratio);
        sessionSplit = sessionSplit.mul(action.ratio);
        if (points.length) { units = units.mul(action.ratio); benchmarkUnits = benchmarkUnits.mul(action.ratio); }
        continue;
      }
      sessionDividend = sessionDividend.plus(sessionSplit.mul(action.cashPerUnit));
      if (!points.length) continue;
      const strategy = units.mul(action.cashPerUnit), benchmark = benchmarkUnits.mul(action.cashPerUnit);
      strategyReceivable = strategyReceivable.plus(strategy);
      benchmarkReceivable = benchmarkReceivable.plus(benchmark);
      payments.push({day:action.payDay,strategy,benchmark});
    }
    if (!gap && input.metric !== 'price' && (!sessionSplit.eq(1) || !sessionDividend.isZero())) {
      factorNumerator = factorNumerator.mul(close.mul(sessionSplit).plus(sessionDividend));
      factorDenominator = factorDenominator.mul(close);
    }
    if (payments.length) payments = payments.filter(payment => {
      if (payment.day > sessionDate) return true;
      cash = cash.plus(payment.strategy);
      benchmarkCash = benchmarkCash.plus(payment.benchmark);
      strategyReceivable = strategyReceivable.minus(payment.strategy);
      benchmarkReceivable = benchmarkReceivable.minus(payment.benchmark);
      return false;
    });
    const signalClose = input.metric==='price' ? close.div(shareScale) : close.mul(factorNumerator).div(factorDenominator);
    if (input.from && sessionDate < input.from) {
      observe(bar,signalClose);
      warmupBars++;
      continue;
    }
    const open=new Decimal(decimal(bar.open,'开盘价',{positive:true}));
    if(pending){
      const side=pending.side;
      const amount=side==='buy'?cash.div(buyCostFactor).div(open):units;
      const gross=amount.mul(open), fee=gross.mul(feeRate);
      if(side==='buy'){units=amount;cash=new Decimal(0);}
      else {cash=cash.plus(gross.minus(fee));units=new Decimal(0);}
      fees=fees.plus(fee);
      trades.push({side,signalDay:pending.signalDay,fillDay:sessionDate,price:open.toFixed(),fee:fee.toFixed(),units:amount.toFixed()});
      pending=null;
    }
    const equity=cash.plus(units.mul(close)).plus(strategyReceivable);
    peak=Decimal.max(peak,equity);
    drawdown=Decimal.max(drawdown,peak.minus(equity).div(peak).mul(100));
    const factor = observe(bar,signalClose);
    points.push({time:bar.time,sessionDate,equity:equity.toFixed(),benchmark:benchmarkUnits.mul(close).plus(benchmarkCash).plus(benchmarkReceivable).toFixed(),factor});
    if(factor === null) unavailableBars++;
    else if(units.isZero()&&buy.gte(factor))pending={side:'buy',signalDay:sessionDate};
    else if(units.gt(0)&&sell.lte(factor))pending={side:'sell',signalDay:sessionDate};
  }
  const last=points.at(-1)!;
  const percentage=(value:string)=>new Decimal(value).div(initial).minus(1).mul(100).toFixed();
  return {points,trades,gaps,skippedSignals,summary:{start:points[0].sessionDate,end:last.sessionDate,endingEquity:last.equity,returnPercent:percentage(last.equity),
    benchmarkReturnPercent:percentage(last.benchmark),maxDrawdownPercent:drawdown.toFixed(),fees:fees.toFixed(),heldAtEnd:units.gt(0),pending,metric:input.metric,warmupBars,unavailableBars}};
}
