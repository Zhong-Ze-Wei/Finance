import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { ChartCandlestick, ExternalLink } from 'lucide-react';
import type { NewsArticle, NewsBrief } from '../shared/news-brief.ts';
import { newsHeadline } from '../shared/news-preview.ts';
import { researchNewsMaterialName, type ResearchArticleChart, type ResearchNewsMaterial, type ResearchSource } from '../shared/research.ts';
import { api, dateTime } from './api.ts';
import { DeferredPanelBoundary, ErrorBox, Loading, Modal } from './components.tsx';

const loadNews = () => import('./News.tsx');
const News = lazy(loadNews);
const SavedPublicationChart = lazy(()=>import('./PublicationChart.tsx').then(module=>({default:module.ResearchPublicationChart})));

export type NewsPreview = Pick<NewsBrief, 'id' | 'title'> & Partial<Pick<NewsBrief, 'source' | 'publishedAt'>>;
export type AnswerNewsEvidence = { source:ResearchSource; chart?:ResearchArticleChart };
type Props = Omit<ComponentProps<typeof News>, 'direct'> & {
  articleId?: string;
  backLabel?: string;
  preview?: NewsPreview;
  evidence?: AnswerNewsEvidence;
};

function AnswerNewsMaterial({ material }: { material: ResearchNewsMaterial }) {
  return <section className="answer-news-material" aria-label="本次回答用到的材料">
    <h3>本次回答用到的材料</h3>
    <p className="form-note">{researchNewsMaterialName(material)}
      {material.retrievedAt && <> · 检索于 <time dateTime={material.retrievedAt}>{dateTime(material.retrievedAt)}</time></>}
    </p>
    <a className="news-source-card" href={material.url} target="_blank" rel="noreferrer">
      <span><strong>{material.publisher} · {material.originalUrl ? '打开原文' : '打开出处'}</strong>
        {material.retrievedTitle && <span>{material.retrievedTitle}</span>}</span>
      <ExternalLink size={16} aria-hidden="true" />
    </a>
    {material.excerpt && <blockquote>{material.excerpt}</blockquote>}
  </section>;
}

function DirectNewsDialog({ articleId, backLabel = '返回研究区', preview, evidence, ...view }: Props & { articleId: string }) {
  const { instrumentId, instrumentName, parked, onCloseArchive } = view;
  const [article, setArticle] = useState<NewsArticle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [priceOpen, setPriceOpen] = useState(false);
  const [snapshotOpen,setSnapshotOpen] = useState(false);
  const snapshotPanel = useRef<HTMLElement>(null);
  const snapshotReturn = useRef<{body:HTMLElement;trigger:HTMLButtonElement;scroll:number}|null>(null);
  const savedChart = evidence?.chart?.articleId===articleId ? evidence.chart : undefined;
  useLayoutEffect(()=>{
    const origin=snapshotReturn.current;
    if (!origin) return;
    if (snapshotOpen) {
      origin.body.scrollTop=0;
      snapshotPanel.current?.focus({preventScroll:true});
    } else {
      origin.body.scrollTop=origin.scroll;
      origin.trigger.focus({preventScroll:true});
      snapshotReturn.current=null;
    }
  },[snapshotOpen]);

  useEffect(() => {
    if (!instrumentId) { setError('无法确认这篇报道所属的标的。'); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void loadNews().catch(() => {});
    void api<NewsArticle>(`/news/items/${encodeURIComponent(articleId)}?instrumentId=${encodeURIComponent(instrumentId)}`, { signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (result.item.id !== articleId || !result.item.instrumentIds.includes(instrumentId)) {
          setError('当前标的下找不到这篇报道。');
          return;
        }
        setArticle(result);
      })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [articleId, instrumentId, attempt]);

  const item = article?.item;
  const known = preview?.id === articleId ? preview : undefined;
  const title = evidence?.source.title || known?.title || (item && newsHeadline(item.title, item.source)) || '新闻详情';
  const source = known?.source || item?.source;
  const publishedAt = evidence?.source.date || known?.publishedAt || item?.publishedAt;
  const timestamp = publishedAt ? `发布于 ${dateTime(publishedAt)}`
    : item ? `收录于 ${dateTime(item.receivedAt)}` : '';
  const subtitle = [source, timestamp].filter(Boolean).join(' · ');
  const material = evidence?.source.material;
  const chartTitle = snapshotOpen ? '回答所用日线' : evidence ? '最新发布前后 K 线' : '报道发布前后 K 线';
  const viewingChart = snapshotOpen || priceOpen;
  function close() {
    if (snapshotOpen) setSnapshotOpen(false);
    else if (priceOpen) setPriceOpen(false);
    else onCloseArchive(true);
  }
  return <Modal title={viewingChart ? `${instrumentName} · ${chartTitle}` : title}
    subtitle={viewingChart ? title : subtitle} backLabel={viewingChart ? '返回报道' : backLabel}
    onClose={close} variant="center" className={viewingChart?'modal--news modal--publication-chart':'modal--news'} parked={parked} restoreFocus={false}>
    {snapshotOpen && savedChart && <section ref={snapshotPanel} tabIndex={-1} role="region" aria-label="回答所用日线">
      <Suspense fallback={<Loading text="正在打开回答日线…"/>}><SavedPublicationChart snapshot={savedChart}/></Suspense>
    </section>}
    <div hidden={snapshotOpen}>
      {evidence && !priceOpen && <div className="answer-news-chart">
        {savedChart ? <button type="button" className="button" onClick={event=>{
          const trigger=event.currentTarget,body=trigger.closest<HTMLElement>('.modal__body');
          if (body) snapshotReturn.current={trigger,body,scroll:body.scrollTop};
          setSnapshotOpen(true);
        }}><ChartCandlestick size={16} aria-hidden="true"/>查看回答所用日线</button>
          : <p className="form-note">本次回答未保存这篇报道的发布前后日线。</p>}
      </div>}
      {material && <div hidden={priceOpen}><AnswerNewsMaterial material={material} /></div>}
      {article ? <DeferredPanelBoundary><Suspense fallback={<div role="status"><Loading text="正在打开报道资料…" /></div>}>
        <News {...view} direct={{ article, priceOpen, setPriceOpen, material, answerSource:Boolean(evidence) }} />
      </Suspense></DeferredPanelBoundary> : error ? <>
        <ErrorBox message={error} />
        <button type="button" className="button" onClick={event => {
          if (document.activeElement === event.currentTarget) {
            event.currentTarget.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('.modal__back')?.focus({ preventScroll: true });
          }
          setError(null);
          setAttempt(value => value + 1);
        }}>重新读取</button>
      </> : <div role="status"><Loading text="正在读取报道资料…" /></div>}
    </div>
  </Modal>;
}

export default function NewsDialog({ articleId, instrumentId, backLabel, preview, evidence, ...view }: Props) {
  return articleId
    ? <DirectNewsDialog key={`${instrumentId}:${articleId}`} {...view} instrumentId={instrumentId}
        articleId={articleId} backLabel={backLabel} preview={preview} evidence={evidence} />
    : <News {...view} instrumentId={instrumentId} />;
}
