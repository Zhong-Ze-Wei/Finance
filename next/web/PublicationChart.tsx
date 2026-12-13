import type { ChartCandle } from '../shared/chart-wire.ts';
import { unpackChartCandles } from '../shared/chart-wire.ts';
import type { CloseComparison, NewsPriceContext, PublicationPriceComparison } from '../shared/news-price-context.ts';
import type { ResearchArticleChart } from '../shared/research.ts';
import { formatPrice } from './api.ts';
import PriceChart from './PriceChart.tsx';

const publicationTime = new Intl.DateTimeFormat('sv-SE', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZoneName:'short',
});
const closeTime = new Intl.DateTimeFormat('zh-CN', {
  month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});

export function publicationPriceUnavailable(report: Exclude<NewsPriceContext,{status:'available'}> | {status:'unsupported-market'}) {
  switch (report.status) {
    case 'missing-publication': return '这篇报道缺少可信的发布时间。';
    case 'no-history': return '当前标的尚无已保存的收盘日线。';
    case 'before-history': return `报道发布时间早于已保存的收盘日线（最早为 ${report.earliest}）。`;
    case 'unsupported-market': return '该行情来源暂不支持按报道发布时间对照收盘。';
  }
}

export default function PublicationChart({comparison,candles,source}: {
  comparison: PublicationPriceComparison; candles: ChartCandle[]; source: string;
}) {
  return <CloseContextChart comparison={comparison} candles={candles} source={source} referenceAt={comparison.publishedAt} kind="publication"/>;
}

export function ResearchPublicationChart({snapshot}: {snapshot:ResearchArticleChart}) {
  return snapshot.status==='available'
    ? <PublicationChart comparison={snapshot.comparison} candles={snapshot.candles} source={snapshot.source}/>
    : <p className="form-note">{publicationPriceUnavailable(snapshot)}</p>;
}

export function CloseContextChart({comparison,candles,source,referenceAt,kind}: {
  comparison: CloseComparison; candles: ChartCandle[]; source:string; referenceAt:string; kind:'publication'|'trigger';
}) {
  const {currency,closeAtOrBefore,closeAfter} = comparison;
  const publication = kind==='publication';
  const before = publication ? '发布时最近收盘' : '截至触发最近收盘';
  const after = publication ? '发布后首次收盘' : '触发后首次收盘';
  return <div className="publication-chart">
    <p className="publication-chart__date">{publication?'报道发布':'规则判定'} <time dateTime={referenceAt}>{publicationTime.format(new Date(referenceAt))}</time></p>
    <dl className="publication-chart__closes">
      {([[before,closeAtOrBefore],[after,closeAfter]] as const).map(([label,bar])=>
        <div key={label}>
          <dt>{label}</dt>
          {bar ? <dd><strong>{formatPrice(bar.close)}</strong> <small>{currency}</small>
            <time dateTime={bar.time}>{closeTime.format(new Date(bar.time))} 收盘</time>
            <span className="publication-chart__session">日线 {bar.session}</span>
          </dd>
            : <dd>{publication?'暂无后续收盘记录':'暂无已保存的后续收盘'}</dd>}
        </div>)}
    </dl>
    <PriceChart bars={unpackChartCandles(candles)} showAllInitially compact rangeControls={false} initialMode="candle"
      contextBoundary={closeAfter ? {nextClose:closeAfter.time,description:`${publication?'发布线':'触发线'}在${before}与${after}之间。`} : undefined}
      showRangeChange={false} label={source}
      initialView={{range:0,viewport:null,activeTime:closeAtOrBefore.time,pinned:true,earlier:{bars:[],exhausted:true}}}/>
  </div>;
}
