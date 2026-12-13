import { ChartCandlestick, ChevronRight } from 'lucide-react';
import { researchNewsMaterialName, type ResearchAnswer, type ResearchArticleChart, type ResearchExternalSource, type ResearchSource } from '../shared/research.ts';
import { dateTime } from './api.ts';
import { externalSourceUrl, orderResearchSources, type ResearchEvidence } from './research-references.ts';

type SourceActions = {
  onOpenChart: (trigger: HTMLButtonElement) => void;
  onOpenReportChart: (trigger: HTMLButtonElement, chart: ResearchArticleChart) => void;
  onOpenNews: (trigger: HTMLButtonElement, source: ResearchSource) => void;
  onOpenExternal: (trigger: HTMLButtonElement, source: ResearchExternalSource) => void;
};

export function sourceHost(url?: string) {
  return externalSourceUrl(url)?.hostname ?? '';
}

function EvidenceRow({ item, onOpenChart, onOpenReportChart, onOpenNews, onOpenExternal }: SourceActions & {item: ResearchEvidence}) {
  const title = item.kind==='chart' ? `${item.chart.from} 至 ${item.chart.to}` : item.source.title;
  const reportChart = item.kind==='news' ? item.reportChart : undefined;
  const host = item.kind==='external' ? sourceHost(item.source.url) : '';
  const meta = item.kind==='chart' ? item.chart.source
    : item.kind==='news' ? [item.source.material && researchNewsMaterialName(item.source.material),item.source.date && dateTime(item.source.date),
      reportChart && reportChart.status!=='available' && '暂无日线对照'].filter(Boolean).join(' · ')
    : [item.source.institution?'机构网站':'', host, host && (item.source.excerpt?.trim()?'有检索摘录':'仅来源链接')].filter(Boolean).join(' · ');
  const body = <><span className="research-source__label">{item.label}</span>
    <span className="research-source__text"><strong>{title}</strong>{meta && <small>{meta}</small>}</span></>;
  if (item.kind==='external') {
    if (!host) return <div className="research-source">{body}</div>;
    return <button type="button" className="research-source" aria-haspopup="dialog" data-research-source={item.label}
      onClick={event=>onOpenExternal(event.currentTarget,item.source)}>
      {body}<ChevronRight size={15} aria-hidden="true"/>
    </button>;
  }
  const articleId = item.kind==='news' ? item.source.articleId : undefined;
  if (articleId || (item.kind==='chart' && item.chart.candles?.length)) {
    const primary = <button type="button" className="research-source" aria-haspopup="dialog"
      onClick={event=>item.kind==='chart' ? onOpenChart(event.currentTarget) : onOpenNews(event.currentTarget,item.source)}>
      {body}<ChevronRight size={15} aria-hidden="true"/>
    </button>;
    return reportChart ? <div className="research-source-pair">
      {primary}
      <button className="button button--ghost research-source-pair__chart" type="button" aria-haspopup="dialog"
        aria-label={`${reportChart.label} · ${title}`} onClick={event=>onOpenReportChart(event.currentTarget,reportChart)}>
        <ChartCandlestick size={15} aria-hidden="true"/>{reportChart.label}
      </button>
    </div> : primary;
  }
  return <div className="research-source">{body}</div>;
}

export default function ResearchSources({answer, referenceLabels, open, otherOpen, onOpen, onOtherOpen, ...actions}: SourceActions & {
  answer: ResearchAnswer; referenceLabels: readonly string[]; open: boolean; otherOpen: boolean;
  onOpen: (open: boolean) => void; onOtherOpen: (open: boolean) => void;
}) {
  const {first,remaining,total,cited} = orderResearchSources(answer,referenceLabels);
  if (!total) return <p className="research-status">暂无可核对的来源。</p>;
  const includesNativeLink = answer.searchProvider==='aiping' && first.some(item=>item.kind==='external');
  return <details className="research-sources" open={open}
    onToggle={event=>{if(event.target===event.currentTarget)onOpen(event.currentTarget.open);}}>
    <summary>{cited?'核对来源':'可查资料'}（{total}）</summary>
    {cited && <p className="research-sources__caption">{includesNativeLink?'正文引用与联网来源':'正文引用'}</p>}
    <ul>{first.map(item=><li key={item.label}><EvidenceRow item={item} {...actions}/></li>)}</ul>
    {remaining.length>0 && <details className="research-sources__more" open={otherOpen}
      onToggle={event=>{if(event.target===event.currentTarget)onOtherOpen(event.currentTarget.open);}}>
      <summary>{cited?'其他资料':'更多资料'}（{remaining.length}）</summary>
      <ul>{remaining.map(item=><li key={item.label}><EvidenceRow item={item} {...actions}/></li>)}</ul>
    </details>}
  </details>;
}
