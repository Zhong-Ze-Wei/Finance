import { useEffect, useRef, useState } from 'react';
import { Compass, LoaderCircle, ShieldCheck, Sparkles, Waves } from 'lucide-react';
import ReportMarkdown from './ReportMarkdown.tsx';
import type { PositionView } from '../shared/contracts.ts';
import { analysisFocusOptions, isAnalysisFocus, type AnalysisFocus, type AnalysisHistory, type AnalysisPhase, type AnalysisReport } from '../shared/analysis-focus.ts';
import { supportsExtendedDailyHistory } from '../shared/chart-periods.ts';
import { dateTime, formatPrice } from './api.ts';
import { readChartAnalysis } from './chart-analysis-progress.ts';
import { ErrorBox, Modal } from './components.tsx';

export default function ChartAnalysis({position,onClose}:{position:PositionView;onClose:()=>void}) {
  const [focus,setFocus]=useState<AnalysisFocus>(()=>{try{const saved=localStorage.getItem('finance-analysis-focus');return isAnalysisFocus(saved)?saved:'long-term';}catch{return 'long-term';}});
  const [extendedHistory, setExtendedHistory] = useState(false);
  const canExtend = focus === 'long-term' && supportsExtendedDailyHistory(position.instrument);
  const [result,setResult]=useState<AnalysisReport|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [phase,setPhase]=useState<AnalysisPhase>('history');
  const [draft,setDraft]=useState('');
  const request=useRef(0),controller=useRef<AbortController|null>(null);
  const generateButton=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>()=>{request.current++;controller.current?.abort();},[]);
  function choose(value:AnalysisFocus){setFocus(value);setResult(null);setError(null);try{localStorage.setItem('finance-analysis-focus',value);}catch{}}
  async function generate(){
    if(busy)return;const ticket=++request.current;controller.current?.abort();const active=new AbortController();controller.current=active;setBusy(true);setPhase('history');setError(null);setResult(null);setDraft('');
    try{
      const response=await readChartAnalysis(position.id,{focus, extendedHistory: canExtend && extendedHistory},active.signal,next=>{
        if(ticket===request.current)setPhase(next);
      },text=>{
        if(ticket===request.current)setDraft(current=>current+text);
      });
      if(ticket!==request.current)return;
      if(!response.content?.trim()||response.focus!==focus)throw new Error('分析结果不完整，请重试。');
      setResult(response);
    }catch(error){if(!active.signal.aborted&&ticket===request.current)setError((error as Error).message);}
    finally{if(ticket===request.current){setBusy(false);setDraft('');requestAnimationFrame(()=>{if(ticket===request.current&&document.activeElement===document.body)generateButton.current?.focus();});}}
  }
  return <Modal title={`${position.instrument.name} · AI 观察`} subtitle="基于已收盘日线、你的观察理由与已配置提醒。" wide variant="center" className="modal--analysis" onClose={onClose}>
    <div className="analysis-workspace">
      <div className="analysis-focus" role="group" aria-label="分析重点">{analysisFocusOptions.map((option,index)=>{const Icon=[Compass,ShieldCheck,Waves][index];return <button type="button" key={option.id} disabled={busy} aria-pressed={focus===option.id} onClick={()=>choose(option.id)}><Icon size={21}/><strong>{option.label}</strong><small>{option.description}</small></button>;})}</div>
      {!result&&<div className="analysis-context"><span>{position.holdingEnabled===false?'仅关注，未记录持仓':position.averageCostKnown===false?'已记录持仓，均价待补':'按已记录的数量和成本观察'}</span>{position.quote&&<span>{formatPrice(position.quote.price)} {position.instrument.currency} · 截至 {dateTime(position.quote.asOf)}</span>}<p>{position.thesis||'尚未填写观察理由；分析会说明缺少这一依据，不替你编造买入逻辑。'}</p></div>}
      {canExtend && <label className="checkbox">
        <input type="checkbox" checked={extendedHistory} disabled={busy} onChange={event => {
          setExtendedHistory(event.target.checked);
          setResult(null);
          setError(null);
        }}/>
        <span>加入更早日线</span>
      </label>}
      <ErrorBox message={error}/>
      {busy&&<div className="analysis-waiting" role="status"><LoaderCircle className="spin" size={23}/><div><strong>{draft?'正在生成观察报告':phase==='history'?'正在读取已收盘日线':'正在整理观察报告'}</strong>{!draft&&<p>{phase==='history'?'准备与标的和观察目标对应的行情资料。':'行情资料已准备好，正在读取缓存或等待 AI 分析。'}</p>}</div></div>}
      {busy&&draft&&<p className="analysis-draft">{draft}</p>}
      {result&&<><div className="analysis-report-meta"><span>{analysisFocusOptions.find(option=>option.id===result.focus)?.label}</span><small>{result.model}{result.cached?' · 已缓存结果':''}</small></div><AnalysisCoverage history={result.history}/><ReportMarkdown>{result.content}</ReportMarkdown></>}
      <div className="modal__actions"><button className="button" onClick={onClose}>关闭</button><button ref={generateButton} className="button button--primary" disabled={busy} onClick={()=>void generate()}>{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>} {busy?'分析中…':result?'重新分析':error?'重试分析':'生成观察报告'}</button></div>
    </div>
  </Modal>;
}

function AnalysisCoverage({ history }: { history?: AnalysisHistory }) {
  if (!history) return null;
  return <p className="analysis-coverage">
    {history.from && history.to
      ? <>已收盘日线 · {history.from === history.to ? history.from : `${history.from} 至 ${history.to}`} · {history.sessions} 根{history.calendarDaysInclusive !== null && `，覆盖 ${history.calendarDaysInclusive} 个自然日`}</>
      : '暂无可用的已收盘日线'}
  </p>;
}
