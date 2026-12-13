import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert, History, LoaderCircle, Plus, SlidersHorizontal, TrendingDown, TrendingUp } from 'lucide-react';
import type { AlertBudget, Channel, ChannelTestRecord, Metric, PositionView, Rule, RuleState } from '../shared/contracts.ts';
import { comparisonSymbol, metricLabels, metricUnit, needsHolding, thresholdLimits } from '../shared/rule-presentation.ts';
import { api, ApiError, dateTime, formatPrice, json } from './api.ts';
import ChoiceGroup from './ChoiceGroup.tsx';
import { ErrorBox, Field, Modal } from './components.tsx';
import ChannelPicker from './ChannelPicker.tsx';
import { notificationPlan, ruleDeliveryStatus } from './channel-selection.ts';
import { changeRuleMetric, changeRulePosition, initialRuleDraft, ruleDraftName, rulePresets, selectCreatedChannel } from './rule-draft.ts';
import { ruleStatus } from './rule-status.ts';
import { directionAtReference, fundChartReference, fundChartReminderPrice, matchingPriceRules, matchesReferencePrice, priceConditionMatched, priceTargetDistance, type RulePriceSeed } from './price-target.ts';
import { usesFundShareBasis, type ChartPriceBasis } from '../shared/chart-price-basis.ts';
import { priceLevelLabel, type PriceLevelResult } from '../shared/price-levels.ts';
import { fullReplayWindow, type ReplayWindow } from './replay-window.ts';

const ChannelForm = lazy(()=>import('./ChannelForm.tsx').then(({ChannelForm})=>({default:ChannelForm})));
const ReplayModal = lazy(()=>import('./Records.tsx').then(({ReplayModal})=>({default:ReplayModal})));
const triggerLabels = { once:'仅一次', step:'条件内分步', cross:'重新进入条件时提醒' };

export function RuleForm({ budgets, rule, state, positions, channels, channelTests, positionId, seed, priceRules, manualPrice, directPrice, initialProfitMetric, onClose, onSaved, onChannelSaved, onReferenceRefreshed, backLabel }: {
  budgets?: Record<string,AlertBudget>; rule?: Rule; state?: RuleState; positions: PositionView[]; channels: Channel[]; positionId?: string; seed?: RulePriceSeed;
  channelTests?: Record<string,ChannelTestRecord>;
  priceRules?: { rules: readonly Rule[]; states: ReadonlyMap<string, RuleState>; market: Parameters<typeof ruleStatus>[4] };
  manualPrice?: boolean;
  directPrice?: boolean;
  initialProfitMetric?: 'profit'|'profitPercent';
  onClose: () => void; onSaved: (saved: Rule) => void; onChannelSaved: (channel: Channel) => void;
  onReferenceRefreshed?: (result:PriceLevelResult)=>void;
  backLabel?: string;
}) {
  const chartDraft = !rule && seed?.session;
  const referenceDraft = !rule && Boolean(seed?.candidate);
  const chooseDirection = Boolean(chartDraft || !rule && (manualPrice || directPrice));
  const compactPriceDraft = chooseDirection || referenceDraft;
  const chartPosition = chartDraft ? positions.find(p=>p.id===positionId) : undefined;
  const checkBasis = Boolean(chartPosition && usesFundShareBasis(chartPosition.instrument));
  const basisDay = checkBasis && chartDraft ? chartDraft.slice(0,10) : undefined;
  const rawClose = seed?.threshold;
  const [shareBasis,setShareBasis] = useState<ChartPriceBasis|null>(null);
  const editedThreshold = useRef<string|null>(null);
  const editedDirection = useRef(false);
  const [directionReady,setDirectionReady] = useState(!checkBasis && !directPrice);
  const [directionReference,setDirectionReference] = useState<ReturnType<typeof fundChartReference>>();
  const chartQuote = useRef(chartPosition?.quote);
  chartQuote.current = chartPosition?.quote;
  const [value, setValue] = useState(() => {
    const draft=initialRuleDraft(rule,positionId || positions[0]?.id || '',channels,positions.find(p=>p.id===rule?.positionId),seed);
    if (checkBasis) return {...draft,threshold:'',operator:'below' as const};
    if(!rule && seed?.candidate) return {...draft,mode:'once' as const};
    return !rule && initialProfitMetric ? changeRuleMetric(draft,initialProfitMetric,'above') : draft;
  });
  const [busy, setBusy] = useState(false), [channelOpen, setChannelOpen] = useState(false);
  const [deliveryOpen,setDeliveryOpen] = useState(false);
  const [existingRule, setExistingRule] = useState<Rule>();
  const saving = useRef(false);
  const [trial, setTrial] = useState<{rule:React.ComponentProps<typeof ReplayModal>['rule'];title:string;result:unknown}|null>(null);
  const [trialBusy, setTrialBusy] = useState(false);
  const [trialWindow, setTrialWindow] = useState<ReplayWindow>(fullReplayWindow);
  const trialRequest = useRef<AbortController|null>(null);
  useEffect(()=>()=>trialRequest.current?.abort(),[]);
  useEffect(()=>{
    if (!basisDay || !positionId || !rawClose) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(12_000)]);
    void api<ChartPriceBasis>(`/positions/${encodeURIComponent(positionId)}/chart-price-basis?date=${encodeURIComponent(basisDay)}`,{signal})
      .then(basis=>{
        if (controller.signal.aborted) return;
        const price = fundChartReminderPrice(rawClose,basis);
        const explicit = editedThreshold.current;
        const threshold = explicit ?? price ?? '';
        const reference = fundChartReference(chartQuote.current,basis);
        const operator = editedDirection.current ? undefined : directionAtReference(threshold,reference);
        if (!editedDirection.current) {
          setDirectionReady(Boolean(operator));
          setDirectionReference(operator ? reference : undefined);
        }
        setShareBasis(price ? basis : {status:'unavailable'});
        setValue(previous=>({...previous,threshold,operator:operator ?? previous.operator}));
      }).catch(()=>{
        if (!controller.signal.aborted) setShareBasis({status:'unavailable'});
      });
    return ()=>controller.abort();
  },[basisDay,positionId,rawClose]);
  const [error, setError] = useState<string | null>(null), [changeHint, setChangeHint] = useState('');
  const [levelExpired,setLevelExpired]=useState(false);
  const [reference,setReference]=useState(()=>seed?.candidate ? {candidate:seed.candidate,comparison:seed.comparison} : undefined);
  const [checkingLevel,setCheckingLevel]=useState(false);
  const levelRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>levelRequest.current?.abort(),[]);
  const [metricOptionsOpen, setMetricOptionsOpen] = useState(() => Boolean(rule && !rulePresets.some(preset => preset.metric === rule.metric && preset.operator === rule.operator)));
  const metricOptionsId = useId();
  const position = positions.find(p => p.id === value.positionId), watchOnly = position?.holdingEnabled === false;
  const adjustedPrice = shareBasis?.status==='adjusted' && rawClose ? fundChartReminderPrice(rawClose,shareBasis) : null;
  const fundReference = checkBasis ? fundChartReference(position?.quote,shareBasis) : undefined;
  const visibleReference = directionReference ?? fundReference;
  const closeComparison = visibleReference?.kind==='close' ? visibleReference : undefined;
  const matches = compactPriceDraft && priceRules && directionReady ? matchingPriceRules(priceRules.rules, value) : [];
  const flat = Boolean(position?.holdingSummary && Number(position.quantity)===0);
  const costPending = position?.averageCostKnown===false;
  const zeroCost = Boolean(position && !watchOnly && !flat && !costPending && Number(position.averageCost)===0);
  const status = ruleStatus(value, state, budgets?.[value.positionId], undefined, {noOpenHolding:flat,costPending}), plan = notificationPlan(channels, value.channelIds);
  const delivery = ruleDeliveryStatus(channels,value.channelIds,channelTests);
  const destinationSummary = delivery.destinations.length>1 ? `${delivery.destinations[0]}等 ${delivery.destinations.length} 个渠道`
    : delivery.destinations[0] ?? delivery.label;
  const matchingLevel = value.metric==='price' && value.positionId===positionId && matchesReferencePrice(value.threshold,reference?.candidate.price) ? reference?.candidate : undefined;
  const savedLevel = value.metric==='price' && value.positionId===rule?.positionId && matchesReferencePrice(value.threshold,rule.priceLevel?.price) ? rule.priceLevel : undefined;
  const level = matchingLevel ?? savedLevel;
  const comparison = matchingLevel && (matchingLevel.comparison ?? reference?.comparison);
  const originComparison = comparison || savedLevel?.comparison;
  const priceComparison = comparison ?? (directPrice ? directionReference : closeComparison);
  const distance = value.metric==='price' ? priceTargetDistance(priceComparison?.price ?? position?.quote?.price,value.threshold,
    priceComparison ? priceComparison.kind==='close'?'最近收盘':'快照报价' : '现价') : null;
  const unit = metricUnit(value.metric, position?.instrument.currency), limits = thresholdLimits(value.metric,value.operator);
  const alreadyMatches = directionReady ? priceConditionMatched(priceComparison?.price ?? position?.quote?.price,value) : null;
  const showFirstCheck = !rule && value.metric==='price' && (Boolean(seed?.candidate) || alreadyMatches===true);
  const firstCheck = showFirstCheck && <section className="rule-first-check" aria-label="首次检查行为">
    <label className="checkbox"><input type="checkbox" checked={value.initialTrigger} onChange={e=>setValue(previous=>({...previous,initialTrigger:e.target.checked}))}/><span>首次有效检查已满足条件时也提醒</span></label>
    <p className="rule-first-check__match" data-matched={alreadyMatches===true || undefined} role="status">
      {alreadyMatches===true && (priceComparison ? `${priceComparison.kind==='close'?'最近收盘':'比较报价'}已满足条件，后台会以有效行情重新核对。`
        : position?.quote?.quality==='stale'?'已保存报价满足条件，后台会以有效行情重新核对。':'最新报价已满足条件。')}
      {value.initialTrigger?'首笔有效行情达标就提醒。':value.mode==='step'?'首次检查先建立基线，之后按步长判断。':'首笔有效报价已达标时，等价格离开条件并再次达标后提醒。'}
    </p>
  </section>;
  const canTrial = !!position && directionReady && !!value.threshold.trim() && (value.mode !== 'step' || !!value.stepSize?.trim()) &&
    !['changePercent','absoluteChangePercent'].includes(value.metric);
  const triggerLabel = triggerLabels[value.mode];
  function matchedRuleButton(match: Rule) {
    const status = ruleStatus(match, priceRules?.states.get(match.id), budgets?.[match.positionId], position?.quote?.quality ?? null, priceRules?.market);
    const delivery = ruleDeliveryStatus(channels,match.channelIds,channelTests);
    return <button type="button" key={match.id} className="chart-rule__match" aria-haspopup="dialog"
      aria-label={`编辑已有提醒 ${match.name}，${status.label}`}
      onClick={event=>{event.currentTarget.focus({preventScroll:true});setExistingRule(match);}}>
      <span><strong>{match.name}</strong><small>{status.label} · {triggerLabels[match.mode]} · {delivery.label}</small></span>
      <ChevronRight size={16} aria-hidden="true"/>
    </button>;
  }
  function metric(metric: Metric, operator?: Rule['operator']) {
    if (metric !== value.metric) setChangeHint(value.threshold ? '指标已切换，请按新单位重新填写阈值。' : '');
    setValue(previous => changeRuleMetric(previous, metric, operator)); setError(null);
  }
  function selectChartDirection(operator: Rule['operator']) {
    editedDirection.current = true;
    setDirectionReady(true);
    if (directPrice) setDirectionReference(undefined);
    metric('price',operator);
  }
  function changeThreshold(threshold: string) {
    editedThreshold.current = threshold;
    if (levelExpired && !matchesReferencePrice(threshold,reference?.candidate.price)) setError(null);
    const infer = (checkBasis || directPrice) && !editedDirection.current;
    const comparisonQuote = checkBasis ? fundReference : fundChartReference(position?.quote,null);
    const inferred = infer ? directionAtReference(threshold,comparisonQuote) : undefined;
    if (infer) {
      setDirectionReady(Boolean(inferred));
      setDirectionReference(inferred ? comparisonQuote : undefined);
    }
    setValue(previous=>({...previous,threshold,operator:inferred ?? previous.operator}));
    setChangeHint('');
  }
  function selectPosition(id: string) {
    const target = positions.find(p => p.id === id); if (!target || id === value.positionId) return;
    setTrialWindow(fullReplayWindow);
    setChangeHint(target.holdingEnabled === false && needsHolding(value.metric) ? '此标的仅关注，已改为价格条件，请重新填写阈值。' : '标的已切换，请重新填写阈值。');
    setValue(previous => changeRulePosition(previous, target)); setError(null);
  }
  async function refreshReference() {
    if (!matchingLevel || !position || levelRequest.current) return;
    const request=new AbortController();
    levelRequest.current=request;
    setCheckingLevel(true); setError(null); setChangeHint('');
    try {
      const result=await api<PriceLevelResult>(`/positions/${encodeURIComponent(position.id)}/price-levels`,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(25_000)])});
      if (request.signal.aborted) return;
      onReferenceRefreshed?.(result);
      const latest=[...result.candidates,...(result.windows ?? []).flatMap(window=>window.candidates)].find(candidate=>
        candidate.price===matchingLevel.price && candidate.operator===value.operator && candidate.kind===matchingLevel.kind &&
        candidate.weeks===matchingLevel.weeks && candidate.from===matchingLevel.from && candidate.to===matchingLevel.to &&
        candidate.observedDay===matchingLevel.observedDay && candidate.source===matchingLevel.source && candidate.basis===matchingLevel.basis);
      if (!latest) {
        setError('原参考价位已变化。可返回查看新价位，或按原阈值继续设自定义提醒。');
        return;
      }
      setReference({candidate:latest,comparison:result.comparison});
      setLevelExpired(false);
      setChangeHint('已重新核对参考价位。请确认后保存。');
    } catch (cause) {
      if (!request.signal.aborted) setError((cause as Error).message);
    } finally {
      levelRequest.current=null;
      if (!request.signal.aborted) setCheckingLevel(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (saving.current || trialRequest.current || levelRequest.current || !position || !directionReady || (levelExpired && matchingLevel)) return;
    saving.current = true;
    setBusy(true); setError(null);
    try {
      const saved = await api<Rule>(rule ? `/rules/${rule.id}` : '/rules', json({ ...value, ...(matchingLevel && {levelToken:matchingLevel.token}), name: ruleDraftName(value, position), nameMode: value.name.trim() ? 'custom' : 'auto', ...(rule ? { version: rule.version } : {}) }, rule ? 'PATCH' : 'POST'));
      onSaved(saved); onClose();
    } catch (error) {
      setError((error as Error).message);
      if (error instanceof ApiError && error.code==='PRICE_LEVEL_EXPIRED') setLevelExpired(true);
    }
    finally { saving.current = false; setBusy(false); }
  }
  async function runTrial() {
    if (!canTrial || trialRequest.current || busy) return;
    const active = new AbortController();
    trialRequest.current=active; setTrialBusy(true); setError(null);
    const {positionId,metric,operator,threshold,mode,stepSize,initialTrigger,cooldownMinutes}=value;
    const name = ruleDraftName(value,position);
    try {
      const result = await api('/replays/draft',{...json({positionId,metric,operator,threshold,mode,stepSize,initialTrigger,cooldownMinutes}),signal:active.signal});
      if (!active.signal.aborted) setTrial({rule:{id:'',version:0,name,metric,operator,threshold},title:name,result});
    } catch (error) { if (!active.signal.aborted) setError((error as Error).message); }
    finally { trialRequest.current=null; if (!active.signal.aborted) setTrialBusy(false); }
  }
  const channelPicker = <ChannelPicker channels={channels} selectedIds={value.channelIds}
    onChange={channelIds=>setValue(previous=>({...previous,channelIds}))} label="发送到" onChannelSaved={onChannelSaved}/>;
  const deliveryNotice = delivery.caution.length > 0 &&
    <p className="notice rule-delivery-notice"><CircleAlert size={16} aria-hidden="true"/>{delivery.caution.join('；')}。可在通知渠道中核对。</p>;
  return <>
    <Modal title={rule ? '编辑提醒' : '设置提醒'} backLabel={backLabel} suspended={channelOpen || deliveryOpen || Boolean(trial) || Boolean(existingRule)} variant="center" restoreFocus={!directPrice}
      className={compactPriceDraft ? 'modal--rule modal--chart-rule' : 'modal--rule'} onClose={() => { if (!saving.current) onClose(); }}>
      <form className="form rule-form" onSubmit={submit}>
        <ErrorBox message={error}/>
        {levelExpired && matchingLevel && <div className="rule-level-recovery">
          <button type="button" className="button" disabled={checkingLevel} onClick={()=>void refreshReference()}>{checkingLevel?'正在核对…':'重新核对参考价位'}</button>
          <button type="button" className="text-button" disabled={checkingLevel} onClick={()=>{setReference(undefined);setLevelExpired(false);setError(null);}}>改为自定义价</button>
        </div>}
        {status.kind !== 'limited' && (state?.fired || status.kind === 'paused') && <div className="notice">{status.kind === 'completed' ? '这条一次性提醒已触发。保存修改不会重新开启，请在规则列表中选择“重新监控”。' : status.kind === 'paused' ? '保存后仍为暂停状态。需要在规则列表中启用后才会继续监控。' : '保存后将按当前条件继续监控，之前的冷却时间仍然保留。'}</div>}
        <fieldset className="rule-form__fields" disabled={busy || trialBusy || checkingLevel}>
          <div className="rule-form__asset">
            {compactPriceDraft ? <strong className="rule-form__fixed-asset">{position?.instrument.name}</strong>
              : <details className="asset-chooser"><summary><span><small>观察标的</small><strong>{position?.instrument.name || '选择资产'}</strong></span><span>更换</span></summary><ChoiceGroup label="观察标的" value={value.positionId} onChange={selectPosition} searchable options={positions.map(p=>({value:p.id,label:p.instrument.name,detail:`${p.instrument.symbol} · ${p.instrument.currency}`}))}/></details>}
            {priceComparison ? <p className="rule-form__quote" data-chart-comparison={priceComparison.kind}>{priceComparison.kind==='close'?'最近收盘':'比较报价'} <strong>{referenceDraft?priceComparison.price:formatPrice(priceComparison.price)} <small>{position?.instrument.currency}</small></strong><time dateTime={priceComparison.observedAt}>{priceComparison.kind==='close'?priceComparison.observedAt:dateTime(priceComparison.observedAt)}</time></p>
              : position?.quote && <p className="rule-form__quote">{position.quote.quality === 'stale' ? '已保存报价' : '最新报价'} <strong>{formatPrice(position.quote.price)} <small>{position.instrument.currency}</small></strong><time>{dateTime(position.quote.asOf)}</time></p>}
          </div>
          <section className="rule-form__condition" aria-label="提醒条件">
            {chooseDirection && <div className="segmented chart-rule__directions" role="group" aria-label="价格触发方向">
              <button type="button" className={directionReady&&value.operator==='below'?'is-active':''} aria-pressed={directionReady&&value.operator==='below'} onClick={()=>selectChartDirection('below')}><ArrowDownRight size={16}/>跌至 ≤</button>
              <button type="button" className={directionReady&&value.operator==='above'?'is-active':''} aria-pressed={directionReady&&value.operator==='above'} onClick={()=>selectChartDirection('above')}><ArrowUpRight size={16}/>涨至 ≥</button>
            </div>}
            {!compactPriceDraft && <><div className="rule-presets" role="group" aria-label="常用提醒条件">{rulePresets.map(preset => {
              if (watchOnly && needsHolding(preset.metric)) return null;
              const presetMetric = zeroCost && preset.metric==='profitPercent' ? 'profit' : preset.metric;
              const active=value.metric===presetMetric && value.operator===preset.operator;
              const Icon = preset.metric==='price' ? (preset.operator==='below' ? ArrowDownRight : ArrowUpRight) : (preset.operator==='below' ? TrendingDown : TrendingUp);
              return <button type="button" key={preset.label} aria-pressed={active} disabled={watchOnly && needsHolding(presetMetric)} className={`rule-preset ${active?'is-active':''}`} onClick={()=>{metric(presetMetric,preset.operator);if(preset.threshold && !active) setValue(previous=>({...previous,threshold:preset.threshold!}));setChangeHint('');setMetricOptionsOpen(false);}}><Icon size={19}/><span>{preset.label}</span></button>;
            })}</div>
            <button type="button" className="rule-metric-disclosure" aria-expanded={metricOptionsOpen} aria-controls={metricOptionsId} onClick={()=>setMetricOptionsOpen(open=>!open)}><SlidersHorizontal size={15}/><span>更多指标与比较条件</span><ChevronDown size={15}/></button>
            {metricOptionsOpen && <div id={metricOptionsId} className="rule-metric-options"><ChoiceGroup label="观察指标" value={value.metric} onChange={metric} options={Object.entries(metricLabels).filter(([id])=>!watchOnly||!needsHolding(id as Metric)).map(([id,label])=>({value:id as Metric,label}))}/><ChoiceGroup label="比较条件" value={value.operator} onChange={operator=>setValue(previous=>({...previous,operator}))} options={[{value:'below',label:value.metric==='vegasDeviation'?'低于 <':'低于或等于 ≤'},{value:'above',label:value.metric==='vegasDeviation'?'高于 >':'高于或等于 ≥'}]}/></div>}</>}
            <div className="rule-target-input">
              {!chooseDirection && <div className="rule-target-input__condition"><span>{metricLabels[value.metric]}</span><b>{comparisonSymbol(value)}</b><span>目标值</span></div>}
              <Field label={`阈值${unit?`（${unit}）`:''}`}><input className="rule-threshold" type="number" step="any" min={limits.min} max={limits.max} required value={value.threshold} placeholder="填写触发值" onChange={e=>changeThreshold(e.target.value)}/></Field>
              {chartDraft && <p className="chart-rule__basis">{checkBasis?'原始收盘':'选中收盘'} <strong>{rawClose}</strong> · {chartDraft}</p>}
              {checkBasis && shareBasis?.status!=='same' && <p className="chart-rule__basis" role="status" data-share-basis={shareBasis?.status ?? 'checking'}>
                {shareBasis?.status==='adjusted' ? <>当前份额折算价 <strong>{adjustedPrice}</strong>{shareBasis.sourceUrl && <> · <a href={shareBasis.sourceUrl} target="_blank" rel="noreferrer">查看拆分依据</a></>}</>
                  : shareBasis?.status==='unavailable' ? '暂无法核对拆分，请填写当前每份的提醒价。' : '正在核对份额拆分…'}
              </p>}
              {distance && <p className="rule-target-input__distance">{distance}{!priceComparison && position?.quote?.quality==='stale'?' · 按已保存报价计算':''}</p>}
              {chooseDirection && value.threshold.trim() && !directionReady && <p className="chart-rule__basis" role="status">请选涨至或跌至。</p>}
            </div>
            {matches.length === 1 && <section className="chart-rule__matches" aria-label="同条件提醒">
              <p>同条件已有提醒</p>{matchedRuleButton(matches[0])}
            </section>}
            {matches.length > 1 && <details className="chart-rule__matches">
              <summary>同条件已有 {matches.length} 条提醒</summary>
              {matches.map(matchedRuleButton)}
            </details>}
            {level && <div className="rule-level-evidence">
              <strong>参考价位 · {priceLevelLabel(level)}</strong>
              <span>{level.from} 至 {level.to}</span>
              <span>{level.observedDay} 出现 · {level.source==='sina'?'新浪行情':'OKX'}{level.basis==='split-adjusted'?' · 按当前份额折算':''}</span>
              {!referenceDraft && originComparison && <span>设置时比较{originComparison.kind==='quote'?'报价':'收盘价'} {originComparison.price} {unit} · {originComparison.kind==='quote'?dateTime(originComparison.observedAt):originComparison.observedAt}</span>}
            </div>}
            {referenceDraft && value.threshold && !matchingLevel && <p className="form-note">将按当前阈值保存为自定义提醒。</p>}
            {changeHint && <p className="form-note" role="status">{changeHint}</p>}
            {flat && needsHolding(value.metric) && <p className="form-note">当前未持有。此提醒会等待重新记录持仓。</p>}
            {costPending && needsHolding(value.metric) && <p className="form-note">补填均价后，此规则会从新的有效报价开始检查。</p>}
            {zeroCost && value.metric==='profitPercent' && <p className="form-note">成本为 0，收益率条件将等待可计算的成本。可使用浮盈亏金额条件。</p>}
            {value.metric==='drawdownPercent' && <p className="form-note">相对本次观察以来的最高价格计算回撤；首次检查开始记录高点。</p>}
            {value.metric==='profitDrawdownPercent' && <p className="form-note">相对本阶段最高正利润计算回吐；数量或成本变化后重建基线，尚未盈利时不计算。</p>}
            {['ema12Deviation','ema144Deviation','ma50Deviation','ma200Deviation'].includes(value.metric) && <p className="form-note">按已收盘日线计算。阈值填 0 可观察价格上穿或下穿均线，负值表示收盘在均线下方。</p>}{value.metric==='atrPercent' && <p className="form-note">14期真实波幅占已收盘价格的比例，包含跳空；至少需要15根已收盘日线。</p>}
            {value.metric==='rsi' && <p className="form-note">RSI范围为0–100，使用已收盘日线计算。</p>}
            {value.metric==='vegasDeviation' && <p className="form-note">当前报价相对已收盘日线 EMA144/169 通道：上方为正，下方为负，通道内为0。设 &gt; 0 表示向上突破，&lt; 0 表示向下突破；等于阈值不触发。至少需要169根有效日线；回放只能复核每日收盘，不能还原盘中突破。</p>}
            {['changePercent','absoluteChangePercent'].includes(value.metric) && <p className="form-note">{position?.instrument.market==='crypto'?'使用行情源的滚动24小时涨跌幅。':'使用行情源相对上一交易日收盘的涨跌幅。'}{value.metric==='absoluteChangePercent'?'取绝对值，上涨和下跌都可触发；它不是ATR或统计波动率。':'下跌阈值请填负数，例如 ≤ -5%。'}缺少涨跌幅时跳过检查；现有日线不能回放此条件。</p>}
            {value.metric==='maDeviation' && <p className="form-note">相对20日均线的偏离比例，负数表示低于均线。</p>}
          </section>
          {!chartDraft && firstCheck}
          <section className="rule-form__delivery" aria-label="通知方式">
            {!compactPriceDraft && <div className="rule-form__heading"><h3>发送到</h3><button type="button" className="button button--ghost" onClick={()=>setChannelOpen(true)}><Plus size={15}/>添加渠道</button></div>}
            {channelPicker}
            {compactPriceDraft && <button type="button" className="text-button chart-rule__add-channel" onClick={()=>setChannelOpen(true)}><Plus size={15}/>添加渠道</button>}
            {deliveryNotice}
          </section>
          {chartDraft && firstCheck}
          <details className="form-advanced rule-advanced"><summary><span>触发与更多设置<small>{triggerLabel} · {value.initialTrigger?'首次符合也提醒':'首次只建立基线'}</small></span><ChevronDown size={16}/></summary>
            <div className="form__grid"><ChoiceGroup label="触发方式" value={value.mode} onChange={mode=>setValue(previous=>({...previous,mode}))} options={[{value:'once',label:'提醒一次',detail:'触发后停止'},{value:'cross',label:'每次穿越',detail:'从条件外进入时提醒'},...(value.metric==='price'?[{value:'step' as const,label:'价格分步',detail:'条件内按价格变动提醒'}]:[])]}/>{value.mode==='step' && <Field label={`价格步长（${unit}）`} hint="相对上次提醒价，向上或向下变动达到步长且满足条件时提醒。"><input type="number" step="any" min="0.000000000000000001" required value={value.stepSize || ''} onChange={e=>setValue(previous=>({...previous,stepSize:e.target.value}))}/></Field>}{value.mode!=='once' && <Field label="冷却时间（分钟）" hint={value.mode==='step'?'两次提醒的最小间隔；冷却期间不移动上次提醒价。':'两次提醒的最小间隔；冷却结束后需再次进入条件。'}><input type="number" min="0" max="525600" required value={value.cooldownMinutes} onChange={e=>setValue(previous=>({...previous,cooldownMinutes:Number(e.target.value)}))}/></Field>}</div>
            {!showFirstCheck && <label className="checkbox"><input type="checkbox" checked={value.initialTrigger} onChange={e=>setValue(previous=>({...previous,initialTrigger:e.target.checked}))}/><span>首次有效检查已满足条件时也提醒</span></label>}
            <Field label="规则名称（可选）" hint="留空会根据标的和条件生成。"><input value={value.name} onChange={e=>setValue(previous=>({...previous,name:e.target.value}))} maxLength={120} placeholder="例如：进入我的长期买入区间"/></Field>
            {chartDraft && <button type="button" className="button button--ghost" disabled={!canTrial} onClick={() => void runTrial()}>{trialBusy?<LoaderCircle className="spin" size={16}/>:<History size={16}/>}历史试跑</button>}
          </details>
          {status.kind==='limited' && <p className="notice">今日额度已满（{budgets?.[value.positionId]?.used}/{budgets?.[value.positionId]?.limit}）。按 {budgets?.[value.positionId]?.timezone} 计日，次日有新行情时恢复。</p>}
          <p className="form-note rule-form__plan">{plan.description}</p>
        </fieldset>
        <div className="modal__actions rule-form__actions">
          {compactPriceDraft ? <button type="button" className="chart-rule__delivery-summary" aria-haspopup="dialog" disabled={busy||trialBusy||checkingLevel}
            aria-label={`通知方式，${delivery.label}`} title={delivery.label} onClick={event=>{event.currentTarget.focus({preventScroll:true});setDeliveryOpen(true);}}>
            <span><small>{plan.sending?'触发后尝试发送':'触发后'}</small><strong>{destinationSummary}</strong></span><ChevronRight size={14} aria-hidden="true"/>
          </button> : <button type="button" className="button button--ghost" disabled={busy || trialBusy || !canTrial} onClick={() => void runTrial()}>{trialBusy?<LoaderCircle className="spin" size={16}/>:<History size={16}/>}历史试跑</button>}
          <button type="button" className="button rule-form__cancel" disabled={busy} onClick={onClose}>取消</button>
          <button className="button button--primary" disabled={busy||trialBusy||checkingLevel||!position||!value.threshold.trim()||!directionReady||Boolean(levelExpired&&matchingLevel)}>
            {busy?<LoaderCircle className="spin" size={17}/>:<Check size={17}/>} {rule?'保存修改':(referenceDraft||manualPrice||directPrice)&&matches.length?'另建提醒':plan.sending?'开启提醒':plan.preview?'保存，仅预览':'保存，仅记录'}
          </button>
        </div>
      </form>
    </Modal>
    {existingRule && <RuleForm key={existingRule.id} budgets={budgets} rule={existingRule} state={priceRules?.states.get(existingRule.id)}
      positions={positions} channels={channels} channelTests={channelTests} backLabel="返回提醒草稿"
      onClose={()=>setExistingRule(undefined)} onSaved={saved=>{onSaved(saved);onClose();}} onChannelSaved={onChannelSaved}/>}
    <Suspense fallback={<div className="workspace-opening" role="status"><LoaderCircle className="spin" size={16}/>正在打开…</div>}>
      {deliveryOpen && <Modal title="通知方式" backLabel="返回提醒草稿" suspended={channelOpen} variant="center" onClose={()=>setDeliveryOpen(false)}>
        {channelPicker}
        {deliveryNotice}
        <p className="form-note">{plan.description}</p>
        <button type="button" className="button button--ghost" onClick={event=>{event.currentTarget.focus({preventScroll:true});setChannelOpen(true);}}><Plus size={15}/>添加渠道</button>
      </Modal>}
      {channelOpen && <ChannelForm backLabel={deliveryOpen?'返回通知方式':'返回提醒草稿'} onClose={()=>setChannelOpen(false)} onSaved={channel=>{onChannelSaved(channel);setValue(previous=>selectCreatedChannel(previous,channel));}}/>}
      {trial && <ReplayModal {...trial} draft backLabel="返回提醒草稿" initialWindow={trialWindow} onWindowChange={setTrialWindow} onClose={()=>setTrial(null)}/>}
    </Suspense>
  </>;
}
