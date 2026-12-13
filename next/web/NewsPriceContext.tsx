import { useEffect, useState } from 'react';
import type { NewsPriceContext } from '../shared/news-price-context.ts';
import { api } from './api.ts';
import { ErrorBox, Loading } from './components.tsx';
import PublicationChart, { publicationPriceUnavailable } from './PublicationChart.tsx';

export default function NewsPriceContextView({instrumentId,articleId}: {instrumentId:string; articleId:string}) {
  const [state, setState] = useState<NewsPriceContext | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal,AbortSignal.timeout(12_000)]);
    const path = `/news/items/${encodeURIComponent(articleId)}/daily-context?instrumentId=${encodeURIComponent(instrumentId)}`;
    void api<NewsPriceContext>(path,{signal}).then(result=>{
      if (!request.signal.aborted) setState(result);
    }).catch(error=>{
      if (!request.signal.aborted) setState({error:error.message});
    });
    return () => request.abort();
  },[instrumentId,articleId,attempt]);
  if (!state) return <Loading text="正在读取发布前后的日线…"/>;
  if ('error' in state) return <><ErrorBox message={state.error}/>
    <button type="button" className="button" onClick={()=>{setState(null);setAttempt(value=>value+1);}}>重新读取日线</button></>;
  if (state.status!=='available') return <p>{publicationPriceUnavailable(state)}</p>;
  return <PublicationChart comparison={state.comparison} candles={state.candles} source={state.source}/>;
}
