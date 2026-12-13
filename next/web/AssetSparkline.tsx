import { useId } from 'react';
import type { AssetTrend } from '../shared/contracts.ts';
import { signed } from './api.ts';

export default function AssetSparkline({ trend }: { trend: AssetTrend }) {
  const gradient = useId();
  const values = trend.values.map(Number), low = Math.min(...values), high = Math.max(...values), span = high - low || 1;
  const points = values.map((value, index) => `${index * 240 / (values.length - 1)},${46 - (value - low) * 38 / span}`).join(' ');
  const direction = values.at(-1)! >= values[0] ? 'positive' : 'negative';
  return <span className={`asset-sparkline is-${direction}`} title={`已保存日线：${trend.from} 至 ${trend.to}`}><svg viewBox="0 0 240 54" preserveAspectRatio="none" role="img" aria-label={`${trend.from} 至 ${trend.to} 的 ${values.length} 条已保存日线，收盘从 ${trend.values[0]} 到 ${trend.values.at(-1)}`}><defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="currentColor" stopOpacity=".15" /><stop offset="100%" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs><polygon points={`0,54 ${points} 240,54`} fill={`url(#${gradient})`} /><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>{values.length===30 && <span>30 次收盘 <b>{signed((values.at(-1)!/values[0]-1)*100)}%</b></span>}</span>;
}
