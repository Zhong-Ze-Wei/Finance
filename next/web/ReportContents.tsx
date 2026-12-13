import { ExternalLink } from 'lucide-react';
import { useId } from 'react';
import { reportTime, type ReportAsset, type ReportSnapshot } from '../shared/report.ts';
import { colorClass, formatPrice, signed } from './api.ts';

function ReportAssetCard({ asset, timezone }: {asset:ReportAsset; timezone:string}) {
  const { quote, holding, comparison } = asset;
  return <li className="report-asset">
    <div className="report-asset__label"><strong>{asset.name}</strong><small>{asset.symbol}</small></div>
    <div className="report-asset__value">
      {quote ? <><strong>{formatPrice(quote.price)}</strong> <small>{quote.currency}</small></> : <small>暂无行情</small>}
    </div>
    {holding && <p className="report-asset__holding"><span>{holding.marketValue!=null?`市值 ${formatPrice(holding.marketValue)} ${asset.currency}`:holding.marketValue===null?'市值暂无行情':`数量 ${holding.quantity}`}</span><span className={colorClass(holding.profit)}>
      {holding.averageCostKnown===false?'均价待补':holding.profit!==null ? `浮盈亏 ${signed(holding.profit)} ${asset.currency}${holding.profitPercent!==null ? `（${signed(holding.profitPercent)}%）` : ''}` : '浮盈亏暂无行情'}
    </span></p>}
    {asset.realizedProfit!==undefined && <p className="report-asset__holding">{!holding && <span>当前未持有</span>}<span className={colorClass(asset.realizedProfit)}>记账以来已实现 {signed(asset.realizedProfit)} {asset.currency}</span></p>}
    {comparison ? <p className={`report-asset__change ${colorClass(comparison.value)}`}>
      {comparison.kind==='price' ? '报价' : '浮盈亏'} {signed(comparison.value)}{comparison.kind==='price' ? '%' : ` ${asset.currency}`}
    </p> : asset.carriedQuote && <p className="report-asset__change">沿用上次报价</p>}
    {quote && <p className="report-asset__time"><time dateTime={quote.asOf}>{reportTime(quote.asOf,timezone)}</time>
      {quote.quality==='stale' && <span> · 最近可用</span>}
    </p>}
  </li>;
}

export function ReportContents({ snapshot }: {snapshot:ReportSnapshot}) {
  const heading = useId();
  const { assets, timezone, comparedAt, triggerCount, triggers, news } = snapshot;
  const visible = assets.filter(asset=>!asset.hidden);
  const hidden = assets.filter(asset=>asset.hidden);
  const assetList = (items:ReportAsset[]) => <ul className="report-asset-list">{items.map(asset=>
    <ReportAssetCard key={asset.id} asset={asset} timezone={timezone}/>,
  )}</ul>;
  return <div className="report-contents">
    <section aria-labelledby={heading} className="report-positions">
      <h3 id={heading}>{assets.some(asset=>asset.holding || asset.realizedProfit!==undefined) ? '价格与持仓' : '关注价格'}</h3>
      {comparedAt && <p className="report-note">变化对照 <time dateTime={comparedAt}>{reportTime(comparedAt,timezone)}</time> 的报告</p>}
      {visible.length>0 && assetList(visible)}
      {hidden.length>0 && <details className="report-hidden">
        <summary>看板隐藏的标的（{hidden.length}）</summary>
        {assetList(hidden)}
      </details>}
      {!assets.length && <p className="report-note">暂无关注或持仓</p>}
    </section>
    <div className="report-observations">
      <section aria-label="规则触发">
        <header><h3>规则触发</h3>{triggerCount>0 && <span>{triggerCount} 条</span>}</header>
        {triggers.length ? <>
          <ul className="report-observations__list">{triggers.map(trigger=>
            <li key={trigger.id}><time dateTime={trigger.at}>{reportTime(trigger.at,timezone,snapshot.period==='weekly')}</time><strong>{trigger.title}</strong></li>,
          )}</ul>
          {triggerCount>triggers.length && <p className="report-note">另有 {triggerCount-triggers.length} 条可在提醒记录查看。</p>}
        </> : <p className="report-note">截至生成时暂无规则触发。</p>}
      </section>
      {news && <section aria-label="本期相关新闻">
        <header><h3>本期相关新闻</h3></header>
        {news.length ? <ul className="report-observations__list">{news.map(item=>
          <li key={item.id}>
            <time dateTime={item.publishedAt}>{reportTime(item.publishedAt,timezone)}</time>
            <strong>{item.title}</strong><p>{item.summary}</p>
            <a href={item.url} target="_blank" rel="noreferrer noopener">{item.source} <ExternalLink size={13} aria-hidden="true"/></a>
          </li>,
        )}</ul> : <p className="report-note">本期暂无已分析新闻。</p>}
      </section>}
    </div>
  </div>;
}
