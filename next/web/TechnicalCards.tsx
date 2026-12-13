import { useEffect, useState } from 'react';
import type { TechnicalFactors } from '../shared/contracts.ts';
import { api, formatPrice } from './api.ts';
import { ErrorBox, Loading } from './components.tsx';

type IndicatorData = { technical: TechnicalFactors; sessionDate: string };

export default function TechnicalCards({positionId, currency, chartSession}: {
  positionId: string; currency: string; chartSession?: string;
}) {
  const [data, setData] = useState<IndicatorData>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    void api<IndicatorData>(`/positions/${encodeURIComponent(positionId)}/daily-indicators`, { signal })
      .then(result => { if (!request.signal.aborted) setData(result); })
      .catch(error => {
        if (!request.signal.aborted) setError(error.name === 'TimeoutError' ? '读取指标超时。' : error.message);
      });
    return () => request.abort();
  }, [positionId, chartSession, retry]);

  if (error) return <><ErrorBox message={error} /><button type="button" className="button" onClick={() => setRetry(value => value + 1)}>重新读取</button></>;
  if (!data) return <Loading text="正在读取指标…" />;
  const { technical } = data;
  return <div className="technical-cards">
      <article><h4>短期均线</h4><strong>{technical.ema12 === null ? '暂不可用' : formatPrice(technical.ema12)}</strong><small>EMA12 · {currency}</small>{technical.ema12 === null && <p>需要 12 根有效日线。</p>}</article>
      <article><h4>Vegas 通道</h4>{technical.vegas ? <><strong>{formatPrice(technical.vegas.lower)}–{formatPrice(technical.vegas.upper)}</strong><small>{currency}</small><p>EMA144 {formatPrice(technical.ema144)}<br />EMA169 {formatPrice(technical.ema169)}</p></> : <><strong>暂不可用</strong><p>需要 169 根有效日线。</p></>}</article>
      <article><h4>真实波幅</h4><strong>{technical.atr14 === null ? '暂不可用' : formatPrice(technical.atr14)}</strong><small>ATR14 · {currency}</small>{technical.atrPercent !== null ? <p>占收盘价 {Number(technical.atrPercent).toFixed(2)}%，含跳空。</p> : <p>需要 15 根有效日线。</p>}</article>
    </div>;
}
