import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps } from 'react';
import type { NewsBrief } from '../shared/news-brief.ts';
import { api } from './api.ts';
import { DeferredPanelBoundary, Loading } from './components.tsx';

const ResearchDesk = lazy(() => import('./ResearchDesk.tsx'));

type Props = Omit<ComponentProps<typeof ResearchDesk>, 'newsItems' | 'newsError' | 'onRetryNews'> & {
  chartReady: boolean;
  active: boolean;
  newsRevision?: string | null;
};

export default function AssetResearchDesk({ chartReady, active, newsRevision, ...desk }: Props) {
  const region = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [opened, setOpened] = useState(false);
  const [items, setItems] = useState<NewsBrief[] | null>(null);
  const [newsError, setNewsError] = useState(false);
  const [retry, setRetry] = useState(0);
  const show = active || opened || (nearViewport && chartReady);
  const shouldLoadNews = desk.newsEnabled && show;

  useEffect(() => {
    const node = region.current;
    if (!node || show || nearViewport) return;
    if (typeof IntersectionObserver === 'undefined') { setNearViewport(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNearViewport(true);
    }, { rootMargin: '100px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nearViewport, show]);

  useEffect(() => {
    if (show && !opened) setOpened(true);
  }, [show, opened]);

  useEffect(() => {
    if (!chartReady || !desk.newsEnabled || show) return;
    // Keep the first chart ahead of news and skip requests during rapid card changes.
    const timer = window.setTimeout(() => setOpened(true), 180);
    return () => window.clearTimeout(timer);
  }, [chartReady, desk.newsEnabled, show]);

  useEffect(() => {
    if (!shouldLoadNews) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    setNewsError(false);
    void api<{ items: NewsBrief[] }>(`/news/brief?view=research&instrumentId=${encodeURIComponent(desk.instrumentId)}`, { signal })
      .then(result => { if (!controller.signal.aborted) setItems(result.items); })
      .catch(() => { if (!controller.signal.aborted) setNewsError(true); });
    return () => controller.abort();
  }, [shouldLoadNews, desk.instrumentId, newsRevision, retry]);

  return <div className="asset-research__desk" ref={region}>
    {show && <DeferredPanelBoundary><Suspense fallback={<Loading text="正在打开研究区…" />}>
      <ResearchDesk {...desk} newsItems={items} newsError={newsError} onRetryNews={() => setRetry(value => value + 1)} />
    </Suspense></DeferredPanelBoundary>}
  </div>;
}
