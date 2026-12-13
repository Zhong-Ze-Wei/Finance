import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChartNoAxesCombined, CircleAlert, FlaskConical } from 'lucide-react';
import type { PositionView } from '../shared/contracts.ts';
import type { SkippedStrategySignal, StrategyCalendar, StrategyFundCoverage, StrategyGap, StrategySignal } from '../shared/strategy-data.ts';
import { dayMs } from '../shared/mainland-session.ts';
import { api, colorClass, formatNumber, formatPrice, json, signed } from './api.ts';
import { ErrorBox, Field, Modal } from './components.tsx';
import { equityBounds, equityIndexAt } from './strategy-equity.ts';

const factors = [['price','固定价格'],['rsi','RSI（14）'],['maDeviation','偏离 20 日均线']] as const;
type Factor = typeof factors[number][0];
const factorLabel=(metric:Factor)=>factors.find(([id])=>id===metric)?.[1] ?? '固定价格';

type Result = {
  currency:string; symbol:string;
  points:{sessionDate:string;equity:string;benchmark:string;factor:string|null}[];
  trades:{side:'buy'|'sell';signalDay:string;fillDay:string;price:string;fee:string}[];
  skippedSignals?:SkippedStrategySignal[];
  fund?:StrategyFundCoverage;
  summary:{start:string;end:string;endingEquity:string;returnPercent:string;benchmarkReturnPercent:string;maxDrawdownPercent:string;fees:string;heldAtEnd:boolean;pending:StrategySignal|null;metric:Factor;warmupBars:number;unavailableBars:number};
  coverage?:{from:string|null;to:string|null;availableFrom:string;availableTo:string;archiveIncomplete:boolean;missingDays:number;calendar?:StrategyCalendar;calendarChecked?:boolean;startClipped?:boolean;endClipped?:boolean;gaps?:StrategyGap[]};
};
const orderName = (side: StrategySignal['side']) => side === 'buy' ? '买入' : '卖出';

function FundActionNotes({ fund, end, currency }: { fund:StrategyFundCoverage; end:string; currency:string }) {
  if (fund.status==='unsupported') return <p className="strategy-price-basis">该市场按行情源价格回测，暂无独立的拆分和现金分红数据。</p>;
  const hasDividends = fund.actions.some(action=>action.kind==='dividend');
  return <section className="strategy-price-basis" aria-label="ETF 拆分与分红">
    {fund.status==='unavailable' ? <p>暂未读到拆分和分红档案。本次按行情源价格计算。</p>
      : fund.status==='partial' ? <p>拆分或分红档案未完整核验，本次按已取得的记录计算。</p>
      : fund.actions.length===0 && <p>基金档案在实际区间内无拆分或现金分红记录。</p>}
    {fund.actions.length>0 && <p>历史价格按 {end} 的份额单位换算。{hasDividends&&'分红在除息日计入净值，发放日进入现金。'}</p>}
    {(fund.sourceUrl || fund.actions.length>0) && <details>
      <summary>{fund.actions.length ? `拆分与分红明细（${fund.actions.length}）` : '拆分与分红来源'}</summary>
      {fund.actions.length>0 && <ul>{fund.actions.map(action=><li key={`${action.day}:${action.kind}`}>{action.day} · {action.kind==='split'
        ? <>拆分或折算，原份额 ×{action.ratio}{action.suspended?' · 当日停牌':''} · {action.sourceUrl
          ? <a href={action.sourceUrl} target="_blank" rel="noreferrer">基金公告</a>
          : '根据档案和开盘价核对'}</>
        : <>除息，每份 {action.cashPerUnit} {currency} · {action.payDay} 发放</>}</li>)}</ul>}
      {fund.sourceUrl && <a href={fund.sourceUrl} target="_blank" rel="noreferrer">天天基金分红送配档案</a>}
    </details>}
  </section>;
}

function historyStart(years: number) {
  const date = new Date();
  const day = date.getUTCDate();
  date.setUTCFullYear(date.getUTCFullYear() - years);
  if (date.getUTCDate() !== day) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}
function EquityChart({points,trades,gaps,currency,metric,selectedDay,onSelect}:{points:Result['points'];trades:Result['trades'];gaps:StrategyGap[];currency:string;metric:Factor;selectedDay:string|null;onSelect:(day:string)=>void}) {
  const {min,max}=equityBounds(points.flatMap(p=>[Number(p.equity),Number(p.benchmark)]));
  const dates=points.map(point=>Date.parse(point.sessionDate));
  const span=dates.at(-1)!-dates[0];
  const xAt=(time:number)=>12+(time-dates[0])*676/span;
  const x=(i:number)=>xAt(dates[i]);
  const y=(value:string|number)=>152-(Number(value)-min)*132/(max-min);
  const afterGap = new Set(gaps.map(gap=>gap.before));
  const line=(key:'equity'|'benchmark')=>points.map((p,i)=>`${i&&!afterGap.has(p.sessionDate)?'L':'M'}${x(i).toFixed(2)},${y(p[key]).toFixed(2)}`).join(' ');
  const fills=new Map(trades.map(trade=>[trade.fillDay,trade]));
  const selectedIndex=points.findIndex(p=>p.sessionDate===selectedDay);
  const index=selectedIndex<0?points.length-1:selectedIndex;
  const active=points[index], fill=fills.get(active.sessionDate);
  function jump(target:number) {onSelect(points[Math.max(0,Math.min(points.length-1,target))].sessionDate);}
  return <figure className="strategy-equity">
    <div className="strategy-equity__readout" role="status">
      <time dateTime={active.sessionDate}>{active.sessionDate}</time>
      <span>策略净值 <b>{formatNumber(active.equity)} {currency}</b></span>
      <span>同期持有 <b>{formatNumber(active.benchmark)} {currency}</b></span>
      {metric!=='price' && <span>{factorLabel(metric)} <b>{active.factor == null?'数据不足':formatNumber(active.factor)+(metric==='maDeviation'?'%':'')}</b></span>}
      {fill && <span className="strategy-equity__fill">{fill.side==='buy'?'模拟买入':'模拟卖出'} {formatPrice(fill.price)} {currency}</span>}
    </div>
    <svg viewBox="0 0 700 170" role="img" tabIndex={0} aria-label="策略净值与同期买入持有。点击或按左右键查看当日数值；三角形标出模拟成交。"
      onPointerDown={event=>{
        const frame=event.currentTarget.getBoundingClientRect();
        if(frame.width>0) jump(equityIndexAt(((event.clientX-frame.left)/frame.width*700-12)/676,dates));
      }}
      onKeyDown={event=>{
        const next=event.key==='ArrowLeft'?index-1:event.key==='ArrowRight'?index+1:event.key==='Home'?0:event.key==='End'?points.length-1:null;
        if(next!==null){event.preventDefault();jump(next);}
      }}>
      {[20,64,108,152].map(value=><path key={value} d={`M12,${value} H688`} className="strategy-equity__grid"/>)}
      {gaps.map(gap=>{
        const start=xAt(Date.parse(gap.from)-dayMs/2), end=xAt(Date.parse(gap.to)+dayMs/2);
        const width=Math.max(2,end-start);
        return <rect key={gap.before} x={(start+end-width)/2} y={20} width={width} height={132} className="strategy-equity__gap"/>;
      })}
      <path d={line('benchmark')} className="strategy-equity__benchmark"/>
      <path d={line('equity')} className="strategy-equity__line"/>
      {points.map((point,i)=>{
        const isolated = (i === 0 || afterGap.has(point.sessionDate)) &&
          (i === points.length - 1 || afterGap.has(points[i+1].sessionDate));
        if (isolated && !fills.has(point.sessionDate)) return <circle key={point.sessionDate} cx={x(i)} cy={y(point.equity)} r="3" className="strategy-equity__active"/>;
        const trade=fills.get(point.sessionDate);
        if(!trade)return null;
        const a=x(i),b=y(point.equity), tip=trade.side==='buy'?-7:7, base=trade.side==='buy'?5:-5;
        return <polygon key={point.sessionDate} points={`${a},${b+tip} ${a-5},${b+base} ${a+5},${b+base}`} className={`strategy-equity__marker is-${trade.side}`}/>;
      })}
      <path d={`M${x(index)},12 V158`} className="strategy-equity__cursor"/>
      <circle cx={x(index)} cy={y(active.equity)} r="4" className="strategy-equity__active"/>
    </svg>
    <div className="strategy-equity__dates" aria-hidden="true"><span>{points[0].sessionDate}</span><span>{points.at(-1)?.sessionDate}</span></div>
    <figcaption><span>策略净值</span><span>同期买入持有</span>{trades.length>0&&<span className="strategy-equity__legend-trades">△ 买入 · ▽ 卖出</span>}{gaps.length>0&&<span className="strategy-equity__legend-gap">日线缺口</span>}</figcaption>
  </figure>;
}

export default function StrategyBacktest({positions,initialId,onClose}:{positions:PositionView[];initialId?:string;onClose:()=>void}) {
  const available=positions.filter(p=>['etf','crypto'].includes(p.instrument.type)&&p.instrument.priceSource!=='demo');
  const [id,setId]=useState(()=>available.find(p=>p.id===initialId)?.id??available[0]?.id??'');
  const [form,setForm]=useState({buy:'',sell:'',capital:'10000',feeBps:'0',from:'',to:''});
  const [metric,setMetric]=useState<Factor>('price');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null),[result,setResult]=useState<Result|null>(null);
  const [selectedDay,setSelectedDay]=useState<string|null>(null);
  const chartTarget=useRef<HTMLDivElement|null>(null);
  const request=useRef<AbortController|null>(null);
  const resultHeading=useRef<HTMLHeadingElement|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>{if(result){resultHeading.current?.focus({preventScroll:true});resultHeading.current?.scrollIntoView({block:'nearest'});}},[result]);
  const asset=available.find(p=>p.id===id);
  const mainlandEtf = asset?.instrument.type==='etf' && asset.instrument.market==='cn';
  const unit=asset?.instrument.currency;
  const thresholdUnit=metric==='price'?unit:metric==='maDeviation'?'%':'RSI';
  const bounds=metric==='rsi'?{min:0,max:100}:{};
  function change(key:keyof typeof form,value:string) {setResult(null);setError(null);setForm(p=>({...p,[key]:value}));}
  function selectHistory(from: string) {
    setResult(null);
    setError(null);
    setForm(current => ({...current, from, to:''}));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if(!asset||request.current)return;
    const controller=new AbortController();
    request.current=controller;setSelectedDay(null);setBusy(true);setResult(null);setError(null);
    try {
      const data=await api<Result>('/strategy-backtests',{...json({positionId:id,...form,metric}),signal:controller.signal});
      if(!controller.signal.aborted)setResult(data);
    }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
    finally{request.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  const coverage = result?.coverage;
  const missingStart = coverage?.startClipped ?? Boolean(coverage?.from && coverage.from < coverage.availableFrom);
  const missingEnd = coverage?.endClipped ?? Boolean(coverage?.to && coverage.to > coverage.availableTo);
  const gaps = coverage?.gaps ?? [];
  const skipped = result?.skippedSignals ?? [];
  const pending = result?.summary.pending;
  return <Modal title="低买高卖回测" subtitle="用历史日线模拟单标的现货策略。" variant="center" className={`strategy-backtest${result ? ' strategy-backtest--result' : ''}`} onClose={onClose}>
    <div className="strategy-workspace">
    {available.length ? <form className="form" onSubmit={submit} aria-busy={busy}>
      <fieldset className="strategy-backtest__fields" disabled={busy}>
        <legend>回测条件</legend>
        <div className="strategy-assets" role="group" aria-label="选择回测标的">
          {available.map(p=><button type="button" key={p.id} className="button" aria-pressed={id===p.id} onClick={()=>{
            if(id!==p.id){setId(p.id);setForm(v=>({...v,buy:'',sell:''}));setError(null);setResult(null);}
          }}>{p.instrument.name}</button>)}
        </div>
        <div className="strategy-assets" role="group" aria-label="选择信号指标">
          {factors.map(([id,label])=><button type="button" className="button" key={id} aria-pressed={id===metric} onClick={()=>{
            if(id===metric)return;setMetric(id);setForm(current=>({...current,buy:'',sell:''}));setError(null);setResult(null);
          }}>{label}</button>)}
        </div>
        <div className="form__grid">
          <Field label={`买入阈值（${thresholdUnit}）`}><input type="number" step="any" {...bounds} required aria-describedby={mainlandEtf&&metric==='price'?'strategy-threshold-basis':undefined} value={form.buy} onChange={e=>change('buy',e.target.value)}/></Field>
          <Field label={`卖出阈值（${thresholdUnit}）`}><input type="number" step="any" {...bounds} required aria-describedby={mainlandEtf&&metric==='price'?'strategy-threshold-basis':undefined} value={form.sell} onChange={e=>change('sell',e.target.value)}/></Field>
        </div>
        {mainlandEtf&&metric==='price'&&<p className="muted small strategy-threshold-basis" id="strategy-threshold-basis">按本次回测期末的份额单位填价，历史收盘价按已核实拆分换算。</p>}
        <div className="form__grid">
          <Field label={`起始资金（${unit}）`}><input type="number" step="any" required value={form.capital} onChange={e=>change('capital',e.target.value)}/></Field>
          <Field label="每笔手续费（基点）"><input type="number" min="0" max="1000" step="any" required value={form.feeBps} onChange={e=>change('feeBps',e.target.value)}/></Field>
        </div>
        <div className="strategy-assets strategy-history-presets" role="group" aria-label="回测日期范围">
          <button type="button" className="button" aria-pressed={!form.from && !form.to} onClick={() => selectHistory('')}>最近数据</button>
          {[1, 3, 5].map(years => {
            const from = historyStart(years);
            return <button type="button" className="button" key={years} aria-pressed={form.from === from && !form.to} onClick={() => selectHistory(from)}>近 {years} 年</button>;
          })}
        </div>
        <div className="form__grid">
          <Field label="开始日期"><input type="date" value={form.from} onChange={e=>change('from',e.target.value)}/></Field>
          <Field label="结束日期"><input type="date" value={form.to} onChange={e=>change('to',e.target.value)}/></Field>
        </div>
      </fieldset>
      <p className="muted small">收盘达到阈值时产生信号，按下一交易时段开盘模拟成交。遇到已知日线缺口则跳过该笔。满仓买入、卖出清仓，支持小数份额。1 基点 = 0.01%。期末持仓按收盘价计值。</p>
      <ErrorBox message={error}/>
      <button className="button button--primary strategy-run" disabled={busy||!asset}><ChartNoAxesCombined size={16}/>{busy?'正在读取日线并计算…':'运行回测'}</button>
    </form> : <p>先添加一个 ETF 或数字资产关注项。</p>}
    {result&&<section className="strategy-result" aria-label="回测结果">
      <header><h3 ref={resultHeading} tabIndex={-1}>{result.symbol} · 模拟结果</h3><p>实际区间 {result.summary.start} 至 {result.summary.end} · {result.points.length} 根日线 · {factorLabel(result.summary.metric)}</p></header>
      {coverage && (missingStart || missingEnd || coverage.archiveIncomplete || coverage.missingDays > 0 || coverage.calendarChecked === false) && <section className="strategy-coverage" aria-label="数据覆盖">
        <strong><CircleAlert size={15} aria-hidden="true"/>数据覆盖</strong>
        {missingStart && <p>所选起日 {coverage.from}，实际从 {result.summary.start} 开始。</p>}
        {missingEnd && <p>所选截止 {coverage.to}，当前已完成的日线截至 {result.summary.end}。</p>}
        {coverage.archiveIncomplete && <p>本次只读到部分历史日线。</p>}
        {coverage.missingDays > 0 && <p>{coverage.calendar==='mainland'?`有 ${coverage.missingDays} 个沪深开市日缺少日线。`:`实际区间内缺 ${coverage.missingDays} 根日线。`}{skipped.length ? `跳过 ${skipped.length} 个无法确认开盘价的信号。` : '净值和回撤按现有收盘价计算。'}</p>}
        {coverage.calendarChecked === false && <p>{coverage.calendar === 'mainland' ? '沪深开市日仅校验 2021 至 2026 年。其他年份按下一根可用日线成交。' : '该市场按下一根可用日线模拟开盘成交，交易日历未校验。'}</p>}
        {gaps.length>0 && <details>
          <summary>查看缺口{skipped.length>0?'与未成交信号':''}</summary>
          <ul>{gaps.map(gap=><li key={gap.before}>{gap.from}{gap.to!==gap.from?` 至 ${gap.to}`:''} · 缺 {gap.missingDays} 根日线</li>)}</ul>
          {skipped.length>0 && <ul>{skipped.map(signal=><li key={signal.signalDay}>{signal.signalDay} 收盘触发{orderName(signal.side)}，{signal.expectedFillDay} 无开盘数据，未成交。</li>)}</ul>}
        </details>}
      </section>}
      {result.fund ? <FundActionNotes fund={result.fund} end={result.summary.end} currency={result.currency}/>
        : asset?.instrument.type === 'etf' && <p className="strategy-price-basis">本次响应缺少拆分和分红的核验记录。</p>}
      <div className="strategy-metrics strategy-metrics--returns">
        <div><span>策略收益率</span><strong className={colorClass(result.summary.returnPercent)}>{signed(result.summary.returnPercent)}%</strong></div>
        <div><span>同期买入持有</span><strong>{signed(result.summary.benchmarkReturnPercent)}%</strong></div>
      </div>
      <div ref={chartTarget}><EquityChart points={result.points} trades={result.trades} gaps={gaps} currency={result.currency} metric={result.summary.metric} selectedDay={selectedDay} onSelect={setSelectedDay}/></div>
      <dl className="strategy-result__details">
        <div><dt>最大回撤</dt><dd>{formatNumber(result.summary.maxDrawdownPercent)}%</dd></div>
        <div><dt>期末净值</dt><dd>{formatNumber(result.summary.endingEquity)} {result.currency}</dd></div>
        <div><dt>模拟成交</dt><dd>{result.trades.length} 笔</dd></div>
        <div><dt>手续费</dt><dd>{formatNumber(result.summary.fees)} {result.currency}</dd></div>
        <div><dt>期末仓位</dt><dd>{result.summary.heldAtEnd?'持有':'空仓'}</dd></div>
      </dl>
      {pending && <p className="strategy-result__pending">{pending.signalDay} 收盘触发模拟{orderName(pending.side)}，区间内未成交。</p>}
      {result.summary.metric!=='price' && result.summary.unavailableBars>0 && <p className="muted small">{result.summary.unavailableBars} 根日线的指标样本不足，未判定信号。{gaps.length>0?'缺口后重新积累连续日线。':''}</p>}
      {result.trades.length>0&&<details className="evidence"><summary>查看模拟成交</summary><ol className="strategy-trades">{result.trades.map(t=><li key={t.fillDay}>{t.fillDay} · {orderName(t.side)} · 开盘成交价 {formatPrice(t.price)} {result.currency}<small>信号 {t.signalDay} · 手续费 {formatNumber(t.fee)} {result.currency}</small><button type="button" className="text-button" onClick={()=>{setSelectedDay(t.fillDay);chartTarget.current?.querySelector('svg')?.focus({preventScroll:true});chartTarget.current?.scrollIntoView({block:'nearest'});}}>查看当日净值</button></li>)}</ol></details>}
    </section>}
    </div>
    <p className="notice"><FlaskConical size={16}/>仅作历史模拟，不计滑点、涨跌停或最小下单单位，不发送交易或提醒。</p>
  </Modal>;
}
