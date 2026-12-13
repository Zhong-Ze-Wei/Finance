import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';
import type { NewsBrief } from '../shared/news-brief.ts';
import { MAX_RESEARCH_ARTICLES } from '../shared/research.ts';
import { dateTime } from './api.ts';
import { researchVisibleTop } from './research-citation-focus.ts';

const narrowNews = '(max-width: 640px)';
const shortNews = '(max-width: 640px) and (max-height: 560px)';

function newsPreviewLimit(aiEnabled: boolean) {
  if (aiEnabled && window.matchMedia(shortNews).matches) return 1;
  return window.matchMedia(narrowNews).matches ? 4 : 8;
}

type Props = {
  name: string;
  alternative?: ReactNode;
  items: NewsBrief[] | null;
  enabled: boolean;
  error: boolean;
  expanded: boolean;
  selectedIds: readonly string[];
  aiEnabled: boolean;
  limitReached: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onOpenArchive: (trigger: HTMLButtonElement) => void;
  onOpenArticle: (trigger: HTMLButtonElement, item: NewsBrief) => void;
  onAttach: (item: NewsBrief) => void;
  onGoToResearch: () => void;
  onRetry: () => void;
};

function revealNewsControl(control: HTMLButtonElement | null | undefined) {
  if (!control) return;
  control.focus({ preventScroll: true });
  const box = control.getBoundingClientRect();
  if (box.top < researchVisibleTop(control) || box.bottom > window.innerHeight) {
    control.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}

export default function ResearchNews({
  name, items, alternative, enabled, error, expanded, selectedIds, aiEnabled, limitReached,
  onExpandedChange, onOpenArchive, onOpenArticle, onAttach, onGoToResearch, onRetry,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const previousScroll = useRef<number | null>(null);
  const pendingDisclosure = useRef(false);
  const listId = useId();
  const [limit, setLimit] = useState(() => newsPreviewLimit(aiEnabled));
  const hasItems = enabled && Boolean(items?.length);
  const canExpand = enabled && (items?.length ?? 0) > limit;
  const canAsk = aiEnabled && selectedIds.length > 0;

  useEffect(() => {
    const layouts = [window.matchMedia(narrowNews), window.matchMedia(shortNews)];
    const update = () => setLimit(newsPreviewLimit(aiEnabled));
    update();
    layouts.forEach(layout => layout.addEventListener('change', update));
    return () => layouts.forEach(layout => layout.removeEventListener('change', update));
  }, [aiEnabled]);

  useLayoutEffect(() => {
    const node = panel.current;
    const chart = node?.closest('.asset-market-reading')?.querySelector('.asset-market-chart');
    if (!node || !chart || expanded || !hasItems) return;
    const update = () => {
      const height = chart.getBoundingClientRect().height + node.getBoundingClientRect().height;
      node.toggleAttribute('data-pin-news', height + 32 <= window.innerHeight);
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(node);
    resize.observe(chart);
    window.addEventListener('resize', update);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', update);
      node.removeAttribute('data-pin-news');
    };
  }, [expanded, hasItems]);

  useLayoutEffect(() => {
    if (!pendingDisclosure.current) return;
    pendingDisclosure.current = false;
    if (expanded) {
      revealNewsControl(list.current?.children[limit]?.querySelector<HTMLButtonElement>('.research-news-item'));
    } else {
      if (previousScroll.current !== null) window.scrollTo({ top: previousScroll.current, behavior: 'instant' });
      previousScroll.current = null;
      revealNewsControl(toggle.current);
    }
  }, [expanded, limit]);

  return <section className="research-news panel" data-short-preview={limit === 1 && !expanded || undefined} ref={panel} aria-label={`${name}相关新闻`}>
    <header className="research-panel-heading">
      <h3>{name}新闻</h3>
      <button type="button" className="text-button" aria-haspopup="dialog" onClick={event => onOpenArchive(event.currentTarget)}>
        新闻档案<ChevronRight size={15} aria-hidden="true" />
      </button>
    </header>
    {enabled && items?.length ? <ul className="research-news-list" id={listId} ref={list}>
      {items.slice(0, expanded ? items.length : limit).map(item => {
        const attached = selectedIds.includes(item.id);
        return <li key={item.id}>
          <button type="button" className="research-news-item" aria-haspopup="dialog" onClick={event => onOpenArticle(event.currentTarget, item)}>
            <strong>{item.title}</strong>
            <small>{item.sector && <span>板块动态 · </span>}{item.source} · <time dateTime={item.publishedAt}>{dateTime(item.publishedAt)}</time></small>
          </button>
          {aiEnabled && <button type="button" className="text-button research-quote-news" aria-pressed={attached}
            aria-label={`加入问答 ${item.title}`} onClick={() => onAttach(item)}>{attached ? '已加入' : '加入'}</button>}
        </li>;
      })}
    </ul> : error && enabled ? <button type="button" className="text-button" onClick={onRetry}>重试读取新闻</button>
      : <p className="research-status" role="status">{!enabled ? '新闻模块已关闭。' : items ? '近期暂无符合条件的报道。' : '正在读取近期报道…'}</p>}
    {(!enabled || (items?.length===0&&!error))&&alternative}
    {(canExpand || canAsk) && <div className="research-news__actions">
      {canExpand && <button type="button" className="text-button research-more" ref={toggle} aria-expanded={expanded}
        aria-controls={listId} onClick={() => {
          if (!expanded) previousScroll.current = window.scrollY;
          pendingDisclosure.current = true;
          onExpandedChange(!expanded);
        }}>
        {expanded ? '收起报道' : `更多新闻 · ${(items?.length ?? 0) - limit} 条`}
        {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
      </button>}
      {canAsk && <button type="button" className="text-button research-news__go" onClick={onGoToResearch}>
        去问答（{selectedIds.length}）<ChevronRight size={15} aria-hidden="true" />
      </button>}
    </div>}
    {limitReached && <p className="form-note" role="status">最多加入 {MAX_RESEARCH_ARTICLES} 篇报道，移除一篇后可继续添加。</p>}
  </section>;
}
