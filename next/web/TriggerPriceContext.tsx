import { useEffect, useState } from 'react';
import type { TriggerPriceContext, historicalTriggerQuote } from '../shared/trigger-price-context.ts';
import { api, dateTime } from './api.ts';
import { ErrorBox, Loading } from './components.tsx';
import { CloseContextChart } from './PublicationChart.tsx';

const statusText = {
  'missing-quote':'历史记录缺少可核对的触发时间或行情快照。',
  'instrument-unavailable':'这条记录的原标的行情已无法核对。',
  'unsupported-market':'该行情来源暂不支持按触发时刻对照收盘。',
  'no-history':'原标的尚无已保存的收盘日线。',
};

export default function TriggerPriceContextView({eventId,triggerAt,quote}: {
  eventId:string; triggerAt:string; quote:NonNullable<ReturnType<typeof historicalTriggerQuote>>;
}) {
  const [state, setState] = useState<TriggerPriceContext | {error:string} | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]);
    void api<TriggerPriceContext>(`/events/${encodeURIComponent(eventId)}/daily-context`,{signal})
      .then(data=>{if (!controller.signal.aborted) setState(data);})
      .catch((error:Error)=>{
        if (!controller.signal.aborted) setState({error:error.name==='TimeoutError'?'日线读取超时。':error.message});
      });
    return ()=>controller.abort();
  },[eventId,revision]);
  return <>
    <p className="event-trigger-quote">
      <span>触发时的报价 <strong>{quote.price} <small>{quote.currency}</small></strong></span>
      <small>采样 <time dateTime={quote.asOf}>{dateTime(quote.asOf)}</time>{quote.source && ` · ${quote.source}`}</small>
    </p>
    {!state ? <Loading text="正在读取触发前后的日线…"/>
      : 'error' in state ? <><ErrorBox message={state.error}/>
        <button type="button" className="button" onClick={()=>{setState(null);setRevision(value=>value+1);}}>重新读取日线</button></>
      : state.status==='available' ? <CloseContextChart comparison={state.comparison} candles={state.candles} source={state.source}
        referenceAt={triggerAt} kind="trigger"/>
      : <p className="form-note">{state.status==='before-history'
        ? `触发时间早于已保存的收盘日线（最早为 ${state.earliest}）。` : statusText[state.status]}</p>}
  </>;
}
