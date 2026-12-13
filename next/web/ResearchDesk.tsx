import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ArrowUpRight, ChevronDown, LoaderCircle, Sparkles } from 'lucide-react';
import type { NewsBrief } from '../shared/news-brief.ts';
import type { AnswerNewsEvidence, NewsPreview } from './NewsDialog.tsx';
import { MAX_RESEARCH_ARTICLES, type ResearchAnswer, type ResearchArticleChart, type ResearchExternalSource, type ResearchSource } from '../shared/research.ts';
import { unpackChartCandles } from '../shared/chart-wire.ts';
import { api, json } from './api.ts';
import { ErrorBox, Modal, PriceChart } from './components.tsx';
import ReportMarkdown, { preloadReportMarkdown, type ReportCitation } from './ReportMarkdown.tsx';
import { researchSessionKey, type ResearchSessionState, type ResearchSessions } from './research-sessions.ts';
import { sourceHost } from './ResearchSources.tsx';
import RecentStudy from './RecentStudy.tsx';
import type {Bar} from '../shared/contracts.ts';
import ResearchNews from './ResearchNews.tsx';
import PublicationChart, { ResearchPublicationChart } from './PublicationChart.tsx';
import { focusResearchCitation, matchingResearchCitations } from './research-citation-focus.ts';
import { researchAnswerLayout } from './research-answer-layout.ts';
import { externalSourceUrl, publicationSnapshot } from './research-references.ts';

const generalQuestion = '目前有哪些证据，需要继续核实什么？';
function suggestedQuestion(articleCount: number, useDailySelection: boolean, newsEnabled: boolean) {
  if (articleCount>1) return '逐篇核对报道与发布前后的日线，有哪些证据与缺口？';
  if (articleCount===1) return useDailySelection ? '这篇报道与所选日线能怎样对照？' : '这篇报道发布前后的价格有什么变化？';
  if (useDailySelection) return newsEnabled ? '所选日线的价格变化与哪些报道对得上？' : '所选日线和前后交易日的价格有什么变化？';
  return newsEnabled ? '最近的报道和价格变化怎样对应？' : '近期已收盘日线显示了哪些变化？';
}

type EvidenceDetail =
  | {kind:'chart'; chart:NonNullable<ResearchAnswer['chart']>}
  | {kind:'report-chart'; report:ResearchArticleChart}
  | {kind:'external'; source:ResearchExternalSource & {url:string}};
type EvidenceDialog = EvidenceDetail & {trigger:HTMLButtonElement; index:number; triggerTop:number; answer:ResearchSessionState['answer']};

export default function ResearchDesk({positionId,instrumentId,studyBars,name,newsEnabled,newsItems:items,newsError,onRetryNews,aiEnabled,searchEnabled,dailySelection,onOpenNews,onSettings,focusFromNews,sessions}: {
  positionId:string; instrumentId:string; studyBars?:Bar[]; name:string; newsEnabled:boolean; aiEnabled:boolean;
  newsItems:NewsBrief[]|null; newsError:boolean; onRetryNews:()=>void;
  searchEnabled:boolean; dailySelection?: { time:string; date?:string };
  onOpenNews:(trigger:HTMLButtonElement,articleId?:string,backLabel?:string,resumeReading?:boolean,evidence?:AnswerNewsEvidence,preview?:NewsPreview)=>void; onSettings:()=>void;
  focusFromNews?: true | HTMLButtonElement;
  sessions: ResearchSessions;
}) {
  const key = researchSessionKey(positionId,instrumentId);
  const subscribe = useCallback((listener:()=>void)=>sessions.subscribe(key,listener),[sessions,key]);
  const read = useCallback(()=>sessions.read(key),[sessions,key]);
  const session = useSyncExternalStore(subscribe,read);
  const {question,articles,answer,history,pendingQuestion,busy,error,showAllNews} = session;
  const layout = useMemo(()=>answer && researchAnswerLayout(answer.data.content),[answer]);
  const online = session.online ?? searchEnabled;
  const includeSelection = Boolean(dailySelection && session.omittedDailySelection!==dailySelection.time);
  const anchor = includeSelection && dailySelection?.date ? dailySelection.time : undefined;
  const waitingForSelection = includeSelection && !dailySelection?.date;
  function update(patch:Partial<ResearchSessionState>) { sessions.update(key,patch); }
  const [hitLimit,setHitLimit] = useState(false);
  const [evidence,setEvidence] = useState<EvidenceDialog|null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const attachment = useRef<HTMLElement>(null);
  const qaPanel = useRef<HTMLElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const resultContent = useRef<HTMLElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const showLatestTurn = useCallback(()=>{
    const node = conversation.current;
    if (node) node.scrollTop = node.scrollHeight;
  },[]);
  useLayoutEffect(showLatestTurn,[answer,pendingQuestion,showLatestTurn]);
  function focusQuestion() {
    const disclosure = attachment.current?.closest('details');
    if (disclosure) disclosure.open = false;
    (attachment.current ?? qaPanel.current)?.focus({preventScroll:true});
    qaPanel.current?.scrollIntoView({block:'start',behavior:'instant'});
  }
  useLayoutEffect(()=>{
    if (!focusFromNews) return;
    if (focusFromNews!==true && focusFromNews.isConnected) {
      focusFromNews.focus({preventScroll:true});
      focusFromNews.scrollIntoView({block:'nearest',behavior:'instant'});
    } else focusQuestion();
  },[focusFromNews]);
  const selected = newsEnabled ? articles : [];
  const basisQuestion = suggestedQuestion(selected.length,Boolean(anchor),newsEnabled);
  function useQuestion(value:string) {
    if (sessions.read(key).question.trim()) return;
    update({question:value});
    input.current?.focus({preventScroll:true});
    input.current?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
  function ask(event:FormEvent) {
    event.preventDefault();
    const query = question.trim();
    if (busy || !aiEnabled || !query || waitingForSelection) return;
    const payload = json({question:query,articleIds:selected.map(item=>item.id),online:searchEnabled&&online,anchor,previous:answer && {question:answer.question,answer:(layout?.conclusion ?? answer.data.content).slice(0,1600)}});
    if (sessions.ask(key,query,signal=>api<ResearchAnswer>(`/positions/${encodeURIComponent(positionId)}/research/ask`,{...payload,signal}))) {
      void preloadReportMarkdown().catch(()=>{});
    }
  }
  const chart=answer?.data.chart;
  const openEvidence = useCallback((trigger:HTMLButtonElement,detail:EvidenceDetail)=>{
    const root = resultContent.current;
    if (!root) return;
    const index = matchingResearchCitations(trigger,root).indexOf(trigger);
    trigger.focus({preventScroll:true});
    setEvidence({...detail,trigger,index,triggerTop:trigger.getBoundingClientRect().top,answer});
  },[answer]);
  const openChart = useCallback((trigger:HTMLButtonElement)=>{
    if (chart?.candles?.length) openEvidence(trigger,{kind:'chart',chart});
  },[chart,openEvidence]);
  const openReportChart = useCallback((trigger:HTMLButtonElement,report:ResearchArticleChart)=>{
    openEvidence(trigger,{kind:'report-chart',report});
  },[openEvidence]);
  const openExternal = useCallback((trigger:HTMLButtonElement,source:ResearchExternalSource)=>{
    if (source.url && externalSourceUrl(source.url)) openEvidence(trigger,{kind:'external',source:{...source,url:source.url}});
  },[openEvidence]);
  function closeEvidence() {
    if (!evidence) return;
    setEvidence(null);
    requestAnimationFrame(()=>{
      const root = resultContent.current;
      if (!root) return;
      let target: HTMLButtonElement|undefined;
      const sourceLabel = evidence.trigger.dataset.researchSource;
      if (sessions.read(key).answer===evidence.answer) {
        if (root.contains(evidence.trigger)) target = evidence.trigger;
        else if (sourceLabel) target = Array.from(root.querySelectorAll<HTMLButtonElement>('button[data-research-source]'))
          .find(button=>button.dataset.researchSource===sourceLabel);
        else if (evidence.index>=0) target = matchingResearchCitations(evidence.trigger,root)[evidence.index];
      }
      if (target) {
        if (sourceLabel) {
          for (const section of root.querySelectorAll<HTMLDetailsElement>('.research-sources, .research-sources__more')) {
            if (section.contains(target) && !section.open) section.open = true;
          }
        }
        focusResearchCitation(target,evidence.triggerTop);
      } else {
        resultHeading.current?.focus({preventScroll:true});
        resultHeading.current?.scrollIntoView({block:'nearest',behavior:'instant'});
      }
    });
  }
  const openAnswerNews = useCallback((trigger:HTMLButtonElement,source:ResearchSource)=>{
    if (!answer || !source.articleId) return;
    onOpenNews(trigger,source.articleId,'返回回答',false,{source,chart:publicationSnapshot(answer.data,source)});
  },[answer,onOpenNews]);
  const citations = useMemo(()=>{
    const result=new Map<string,ReportCitation>();
    for (const source of answer?.data.news??[]) {
      if (source.articleId) result.set(source.label,{title:source.title,onOpen:trigger=>openAnswerNews(trigger,source)});
    }
    for (const source of answer?.data.external??[]) {
      if (externalSourceUrl(source.url) && /^联网\d+$/.test(source.label)) {
        result.set(source.label,{title:source.title,onOpen:trigger=>openExternal(trigger,source)});
      }
    }
    if (chart?.candles?.length) result.set('日线',{title:`${chart.source} · ${chart.from} 至 ${chart.to}`,onOpen:openChart});
    for (const report of answer?.data.articleCharts??[]) {
      result.set(report.label,{title:report.title,onOpen:trigger=>openReportChart(trigger,report)});
    }
    return result;
  },[answer,chart,openAnswerNews,openChart,openExternal,openReportChart]);
  const chartEvidence = evidence?.kind==='chart' ? evidence.chart : null;
  const reportEvidence = evidence?.kind==='report-chart' ? evidence.report : null;
  const externalEvidence = evidence?.kind==='external' ? evidence.source : null;
  return <div className="research-desk">
    <section ref={qaPanel} tabIndex={-1} className="research-qa panel" aria-label="AI 问答">
      <header className="research-panel-heading"><h3><Sparkles size={18}/>{aiEnabled?'AI 问答助手':'行情复盘'}</h3></header>
      {(history.length > 0 || answer || pendingQuestion) && <div className="research-conversation" ref={conversation} tabIndex={0} role="region" aria-label="对话记录">
        {history.map((turn,index) => <article className="research-answer" key={index}>
          <h4>{turn.question}</h4>
          <ReportMarkdown>{turn.answer}</ReportMarkdown>
        </article>)}
        {answer && <article ref={resultContent} className="research-answer" aria-live="polite">
          <h4 ref={resultHeading} tabIndex={-1}>{answer.question}</h4>
          <ReportMarkdown citations={citations} onRendered={showLatestTurn}>{layout?.conclusion ?? answer.data.content}</ReportMarkdown>
          {layout?.details && <ReportMarkdown citations={citations} onRendered={showLatestTurn}>{layout.details}</ReportMarkdown>}
          {answer.data.external.some(source=>source.url && !citations.has(source.label) && externalSourceUrl(source.url)) &&
            <div className="research-inline-links">{answer.data.external.map(source=>
              source.url && !citations.has(source.label) && externalSourceUrl(source.url) &&
                <button key={source.label} type="button" className="text-button" data-research-source={source.label}
                  onClick={event=>openExternal(event.currentTarget,source)}>{sourceHost(source.url)}<ArrowUpRight size={13}/></button>)}</div>}
        </article>}
        {pendingQuestion && <article className="research-answer"><h4>{pendingQuestion}</h4><p role="status">正在回答…</p></article>}
      </div>}
      <ErrorBox message={error}/>
      {aiEnabled ? <form onSubmit={ask} className="research-question" aria-busy={busy}>
        {selected.length>0 && <details className="research-attachment">
          <summary ref={attachment}>已选 {selected.length} 篇报道<ChevronDown size={16} aria-hidden="true"/></summary>
          <ul>{selected.map(item=><li key={item.id} className="research-attachment__row">
            <span>{item.title}</span>
            <div className="research-attachment__actions">
              <button type="button" className="text-button" aria-haspopup="dialog" aria-label={`查看报道 ${item.title}`} onClick={event=>onOpenNews(event.currentTarget,item.id,'返回问答',true,undefined,items?.find(value=>value.id===item.id) ?? item)}>查看</button>
              <button type="button" className="text-button" aria-label={`移除报道 ${item.title}`} onClick={()=>{
                const target = selected.length>1 ? attachment.current : qaPanel.current;
                target?.focus({preventScroll:true});
                update({articles:articles.filter(article=>article.id!==item.id)});
                setHitLimit(false);
                target?.scrollIntoView({block:selected.length>1?'nearest':'start',behavior:'instant'});
              }}>移除</button>
            </div>
          </li>)}</ul>
        </details>}
        <textarea id="asset-research-question" ref={input} aria-label="关于当前标的的问题" rows={2} maxLength={600} value={question} onChange={event=>update({question:event.target.value})} placeholder={`问问 ${name} 的新闻、价格走势或第三方资料`} />
        <div className="research-question__actions">
          {dailySelection && <label className="research-evidence-switch research-question__anchor">
            <input type="checkbox" checked={includeSelection}
              aria-label={dailySelection.date ? `纳入日线 ${dailySelection.date}` : '纳入所选日线（暂不可用）'}
              onChange={event=>update({omittedDailySelection:event.target.checked ? undefined : dailySelection.time})}/>
            <span aria-live="polite">{dailySelection.date
              ? <>日线 <time dateTime={dailySelection.date}>{dailySelection.date}</time></>
              : '所选日线暂不可用'}</span>
          </label>}
          {searchEnabled && <label className="research-evidence-switch">
            <input type="checkbox" checked={online} onChange={event=>update({online:event.target.checked})}/>联网查资料
          </label>}
          <button className="button button--primary research-question__submit" disabled={busy||!question.trim()||waitingForSelection}>
            {busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>} {busy?'回答中…':'发送'}
          </button>
        </div>
        {!answer && !pendingQuestion && !question.trim() && <div className="research-suggestions" aria-label="问题建议">
          <button className="button button--ghost" type="button" onClick={()=>useQuestion(basisQuestion)}>{basisQuestion}</button>
          <button className="button button--ghost" type="button" onClick={()=>useQuestion(generalQuestion)}>{generalQuestion}</button>
        </div>}
      </form> : <>
        {studyBars && <RecentStudy mode="shortcuts" positionId={positionId} bars={studyBars}/>}
        <button className="button" onClick={onSettings}>配置 AI</button>
      </>}
    </section>
    <ResearchNews name={name} items={items}
      alternative={studyBars && <RecentStudy mode="events" positionId={positionId} bars={studyBars}/>} enabled={newsEnabled} error={newsError} expanded={showAllNews}
      aiEnabled={aiEnabled} selectedIds={selected.map(item=>item.id)} limitReached={hitLimit && selected.length>=MAX_RESEARCH_ARTICLES}
      onExpandedChange={expanded=>update({showAllNews:expanded})} onOpenArchive={onOpenNews}
      onOpenArticle={(trigger,item)=>onOpenNews(trigger,item.id,undefined,false,undefined,item)}
      onAttach={item=>setHitLimit(sessions.toggleArticle(key,item)==='limit')}
      onGoToResearch={focusQuestion} onRetry={onRetryNews}/>
    {chartEvidence?.candles && <Modal title={`${name} · 回答所用日线`}
      subtitle={`${chartEvidence.source} · ${chartEvidence.from} 至 ${chartEvidence.to} · ${chartEvidence.sessions} 根`}
      backLabel="返回回答" onClose={closeEvidence} restoreFocus={false} variant="center" wide className="modal--research-chart">
      {chartEvidence.publication ? <PublicationChart comparison={chartEvidence.publication} candles={chartEvidence.candles} source={chartEvidence.source}/>
        : <PriceChart bars={unpackChartCandles(chartEvidence.candles)} showAllInitially compact rangeControls={false} initialMode="candle" label=""
          initialView={chartEvidence.anchor ? {range:0,viewport:null,activeTime:chartEvidence.anchor,pinned:true,earlier:{bars:[],exhausted:true}} : undefined}/>}
    </Modal>}
    {reportEvidence && <Modal title={`${name} · ${reportEvidence.label}`}
      subtitle={`${reportEvidence.newsLabel} · ${reportEvidence.title}`}
      backLabel="返回回答" onClose={closeEvidence} restoreFocus={false} variant="center"
      className={reportEvidence.status==='available'?'modal--research-chart':'modal--news'} wide={reportEvidence.status==='available'}>
      <ResearchPublicationChart snapshot={reportEvidence}/>
    </Modal>}
    {externalEvidence && <Modal title={externalEvidence.title}
      subtitle={`${externalEvidence.label} · ${sourceHost(externalEvidence.url)}${externalEvidence.institution?' · 机构网站':''}`}
      backLabel="返回回答" onClose={closeEvidence} restoreFocus={false} variant="center" className="modal--news">
      <section className="answer-news-material external-evidence" aria-labelledby="external-evidence-heading">
        <div className="external-evidence__header">
          <h3 id="external-evidence-heading">{externalEvidence.excerpt?.trim()?'本次问答使用的检索摘录':'本次回执仅提供来源链接'}</h3>
          <a className="button button--ghost external-evidence__link" href={externalEvidence.url} target="_blank" rel="noopener noreferrer">
            打开原文<ArrowUpRight size={16} aria-hidden="true"/>
          </a>
        </div>
        {externalEvidence.excerpt?.trim() && <blockquote>{externalEvidence.excerpt}</blockquote>}
      </section>
    </Modal>}
  </div>;
}
