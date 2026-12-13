import type { AssetTrend } from '../shared/contracts.ts';
import { colorClass, formatPrice, signed } from './api.ts';

function returnOver(values:string[], sessions:number) {
  if (values.length< sessions) return null;
  const first=Number(values.at(-sessions)), last=Number(values.at(-1));
  return first>0 && Number.isFinite(last) ? (last/first-1)*100 : null;
}

export default function AssetMetrics({trend,currency}: {trend?:AssetTrend;currency:string}) {
  if(!trend?.values.length)return null;
  const {values}=trend;
  const prices=values.map(Number).filter(value=>Number.isFinite(value)&&value>0);
  if (!prices.length) return null;
  const low=Math.min(...prices),high=Math.max(...prices),close=prices.at(-1)!;
  const place=high>low?(close-low)/(high-low)*100:50;
  return <dl className="asset-metrics" aria-label="收盘对比">
    {([7,30] as const).map(sessions=>{
      const change=returnOver(values,sessions);
      return <div key={sessions}><dt>{sessions} 次收盘涨跌</dt>
        <dd className={colorClass(change)}>{signed(change)}{change!==null&&'%'}</dd>
      </div>;
    })}
    <div><dt>距近期收盘高点</dt><dd className={colorClass((close/high-1)*100)}>{signed((close/high-1)*100)}%</dd></div>
    <div className="asset-metrics__range"><dt>近 {values.length} 次收盘区间 <small>{currency}</small></dt>
      <dd><span>{formatPrice(low)}</span><i aria-hidden="true"><b style={{left:`${place}%`}} /></i><span>{formatPrice(high)}</span></dd>
    </div>
  </dl>;
}
