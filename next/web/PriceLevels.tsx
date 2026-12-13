import { useEffect, useState } from 'react';
import { BellPlus, ChevronRight, RotateCcw } from 'lucide-react';
import type { AlertBudget, PositionView, Rule, RuleState } from '../shared/contracts.ts';
import { priceLevelLabel, type PriceLevelCandidate, type PriceLevelComparison, type PriceLevelOrigin, type PriceLevelResult } from '../shared/price-levels.ts';
import { api, dateTime } from './api.ts';
import { ErrorBox, Loading, Modal } from './components.tsx';
import { matchingPriceRules, priceTargetDistance } from './price-target.ts';
import { ruleStatus } from './rule-status.ts';

const unavailableText = {
  'fund-data':'暂时无法核对当前份额。',
  calendar:'所需交易日历待更新。',
  history:'可核实的日线不足一个完整观察区间。',
};
const periods = [13,26,52] as const;

export default function PriceLevels({position,rules,states,budget,market,updated,onClose,onChoose,onManual,suspended,backLabel}:{
  position:PositionView; rules:readonly Rule[]; states:ReadonlyMap<string,RuleState>; budget?:AlertBudget; market?:Parameters<typeof ruleStatus>[4];
  onClose:()=>void; onChoose:(candidate:PriceLevelCandidate, comparison:PriceLevelComparison|undefined, button:HTMLButtonElement)=>void;
  onManual:(button:HTMLButtonElement)=>void; suspended?:boolean; backLabel?:string; updated?:PriceLevelResult;
}) {
  const [reading,setReading]=useState(0);
  const [result,setResult]=useState<PriceLevelResult|null>(null);
  const [error,setError]=useState('');
  const [selectedWindow,setSelectedWindow]=useState<'overview' | PriceLevelOrigin['weeks']>('overview');
  useEffect(()=>{
    const request=new AbortController();
    setError('');
    setResult(null);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(25_000)]);
    void api<PriceLevelResult>(`/positions/${encodeURIComponent(position.id)}/price-levels`,{signal})
      .then(data=>{if(!request.signal.aborted)setResult(data);})
      .catch(error=>{if(!request.signal.aborted)setError(error.name==='TimeoutError'?'读取历史行情超时，可重新读取。':error.message);});
    return ()=>request.abort();
  },[position.id,reading]);
  useEffect(()=>{
    if (updated) {setResult(updated);setError('');}
  },[updated]);
  const available = result?.windows?.find(window=>window.weeks===selectedWindow);
  const activeWindow = available?.weeks ?? 'overview';
  const candidates = available?.candidates ?? result?.candidates;
  const retry = () => setReading(value=>value+1);
  return <Modal title="参考价位" subtitle={position.instrument.name} suspended={suspended} variant="center" className="modal--price-levels" onClose={onClose} backLabel={backLabel}>
    {error ? <ErrorBox message={error}/>
      : !result ? <Loading text="正在核对已收盘行情…" />
      : !candidates?.length ? <p className="muted">{unavailableText[result.reason ?? 'history']}</p>
      : <>
        {Boolean(result.windows?.length) && <div className="price-levels__windows segmented" role="group" aria-label="参考价位区间">
          <button type="button" aria-pressed={activeWindow==='overview'} className={activeWindow==='overview'?'is-active':''} onClick={()=>setSelectedWindow('overview')}>概览</button>
          {periods.map(weeks=><button key={weeks} type="button" aria-pressed={activeWindow===weeks} className={activeWindow===weeks?'is-active':''}
            disabled={!result.windows?.some(window=>window.weeks===weeks)} onClick={()=>setSelectedWindow(weeks)}>{weeks} 周</button>)}
        </div>}
        {result.comparison && <div className="price-levels__comparison">
          <span>{result.comparison.kind==='quote'?'比较报价':'最近收盘'} <strong>{result.comparison.price} {position.instrument.currency}</strong></span>
          <time dateTime={result.comparison.observedAt}>{result.comparison.kind==='quote'?dateTime(result.comparison.observedAt):result.comparison.observedAt}</time>
        </div>}
        <ul className="price-levels">
          {candidates.map(candidate=>{
            const distance = priceTargetDistance(result.comparison?.price,candidate.price,'基准');
            const matches = matchingPriceRules(rules,{positionId:position.id,metric:'price',operator:candidate.operator,threshold:candidate.price});
            const existing = matches.length===1 ? `已有提醒 · ${ruleStatus(matches[0],states.get(matches[0].id),budget,position.quote?.quality??null,market).label}`
              : matches.length>1 ? `已有 ${matches.length} 条提醒` : '';
            const condition = `${candidate.operator==='above'?'≥':'≤'} ${candidate.price}`;
            return <li key={candidate.price}><button type="button" className="price-levels__candidate" aria-haspopup="dialog"
              aria-label={`${existing?'核对提醒':'设提醒'} · ${priceLevelLabel(candidate)} · ${condition} ${position.instrument.currency}${existing?` · ${existing}`:''}`}
              onClick={event=>{event.currentTarget.focus({preventScroll:true});onChoose(candidate,result.comparison,event.currentTarget);}}>
              <span className="price-levels__value"><strong>{condition}</strong><small>{position.instrument.currency}</small>
                {distance && <small className="price-levels__distance">{distance}</small>}</span>
              <span className="price-levels__source"><strong>{priceLevelLabel(candidate)}</strong><small>{candidate.observedDay} · {candidate.source==='sina'?'新浪行情':'OKX'}</small>
                {existing && <small className="price-levels__existing">{existing}</small>}</span>
              <ChevronRight size={16} aria-hidden="true"/>
            </button></li>;
          })}
        </ul>
        <details className="price-levels__basis"><summary>计算依据</summary><p>取截至 {result.through} 的完整自然周内日线最高价和最低价。
          {position.instrument.type==='etf'?'仅按拆分折算至当前份额，四舍五入至 0.001 元。':''}
          {result.windows && result.windows.length<periods.length?'仅提供资料可核对的完整区间。':''}</p></details>
      </>}
    <div className="price-levels__actions">
      {(error || result?.reason==='fund-data') && <button type="button" className="button" onClick={retry}><RotateCcw size={15}/>重新读取</button>}
      <button type="button" id="price-levels-manual" className="button button--ghost" onClick={event=>{event.currentTarget.focus({preventScroll:true});onManual(event.currentTarget);}}><BellPlus size={16} aria-hidden="true"/>手动设价格提醒</button>
    </div>
  </Modal>;
}
