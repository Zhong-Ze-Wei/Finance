import { filterNews, compareNews, type NewsSort, type NewsImpact } from './news-filters.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChartCandlestick, ChevronRight, ExternalLink, LoaderCircle, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react';
import ReportMarkdown from './ReportMarkdown.tsx';
import type { Dashboard, NewsItem } from '../shared/contracts.ts';
import type { NewsTopic } from '../shared/news-topics.ts';
import { api, dateTime, json } from './api.ts';
import ChoiceGroup from './ChoiceGroup.tsx';
import { Empty, ErrorBox, Loading, Modal } from './components.tsx';
import { runNewsDetailAnalysis, type NewsDetailAnalysisState } from './news-analysis.ts';
import { groupNewsItems, bundleSimilarHeadlines, groupedNewsSources } from '../shared/news-groups.ts';
import type { NewsArticle } from '../shared/news-brief.ts';
import { supportsNewsPriceContext } from '../shared/news-price-context.ts';
import { MAX_RESEARCH_ARTICLES, type ResearchArticle, type ResearchNewsMaterial } from '../shared/research.ts';
import { newsHeadline, newsPreview } from '../shared/news-preview.ts';
import NewsTopics from './NewsTopics.tsx';
import NewsPriceContextView from './NewsPriceContext.tsx';

type NewsPayload = { items: NewsItem[]; nextCursor: string | null; status?: { lastError?: string | null; fetched?: number; analyzed?: number; running?: boolean } };
type DirectView = {
  article: NewsArticle;
  priceOpen: boolean;
  setPriceOpen: (open: boolean) => void;
  material?: ResearchNewsMaterial;
  answerSource?: boolean;
};

export default function News({ instrumentId, instrumentName, dashboard, onSettings, notify, onCloseArchive, parked=false, attachedIds=[], onToggleArticle, onGoToResearch, onReturnToQuestion, direct }: {
  instrumentId?:string; instrumentName?:string; dashboard: Dashboard; onSettings: (tab:'ai'|'news') => void; notify: (text: string, error?: boolean) => void; onCloseArchive:(restoreFocus:boolean)=>void;
  parked?: boolean; attachedIds?: readonly string[];
  onToggleArticle?: (article: ResearchArticle) => 'added'|'removed'|'limit'; onGoToResearch?: (articleId?: string) => void;
  onReturnToQuestion?: () => void;
  direct?: DirectView;
}) {
  const enabled = dashboard.settings.news.enabled;
  const archive = !direct;
  const evidenceMaterial = direct?.material;
  const [page,setPage]=useState<{query:string; result:NewsPayload}|null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState('');
  const [filters, setFilters] = useState(false), [sentiment, setSentiment] = useState('all'), [search, setSearch] = useState(''), [fromDate, setFromDate] = useState('');
  const [hitAttachmentLimit,setHitAttachmentLimit]=useState(false);
  const [scope,setScope]=useState<'asset'|'topics'>(instrumentId?'asset':'topics');
  const [topicId,setTopicId]=useState('all');
  const [topics,setTopics]=useState<NewsTopic[]|null>(null),[topicError,setTopicError]=useState<string|null>(null),[topicRevision,setTopicRevision]=useState(0);
  const [toDate,setToDate]=useState(''),[impact,setImpact]=useState<NewsImpact>('all'),[sort,setSort]=useState<NewsSort>('newest');
  const [selected, setSelected] = useState<NewsItem | null>(() => direct?.article.item ?? null), [deepAnalysis, setDeepAnalysis] = useState<(NewsDetailAnalysisState & { mode: 'research' | 'deep' }) | null>(null);
  const reading = useRef(false);
  reading.current = Boolean(selected) || parked;
  const [visibleCount, setVisibleCount] = useState(3);
  const newsList = useRef<HTMLDivElement>(null), pendingReveal = useRef<number | null>(null);
  const detailContent = useRef<HTMLDivElement>(null);
  const [archivePriceOpen, setArchivePriceOpen] = useState(false);
  const priceOpen = direct?.priceOpen ?? archivePriceOpen;
  const setPriceOpen = direct?.setPriceOpen ?? setArchivePriceOpen;
  const priceTrigger = useRef<HTMLButtonElement>(null);
  const pricePanel = useRef<HTMLDivElement>(null);
  const detailScroll = useRef<number|null>(null);
  const wasParked = useRef(parked);
  useLayoutEffect(() => {
    if (archive && wasParked.current && !parked && !onReturnToQuestion) {
      closeDetail();
      setArchivePriceOpen(false);
    }
    wasParked.current = parked;
  }, [archive, parked, onReturnToQuestion]);
  useLayoutEffect(()=>{
    const body = detailContent.current?.closest<HTMLElement>('.modal__body');
    if (!body) return;
    if (priceOpen) {
      body.scrollTop = 0;
      pricePanel.current?.focus({preventScroll:true});
    } else if (detailScroll.current!==null) {
      body.scrollTop = detailScroll.current;
      detailScroll.current = null;
      priceTrigger.current?.focus({preventScroll:true});
    }
  },[priceOpen]);
  const deepAction = useRef<HTMLButtonElement>(null);
  const modalIntent = useRef(0);
  const mounted = useRef(true), request = useRef(0), controller = useRef<AbortController | null>(null);
  const [loading,setLoading] = useState(false);
  const expanded = useRef(false);
  const viewTopics=archive&&scope==='topics';
  const selectedTopic=topics?.find(topic=>topic.id===topicId);
  const scopeTopicId=selectedTopic?.id??'all';
  const topicIds=useMemo(()=>viewTopics?(selectedTopic?[selectedTopic.id]:(topics??[]).map(topic=>topic.id)):undefined,[viewTopics,selectedTopic,topics]);
  const query = new URLSearchParams({...(viewTopics?{topicId:scopeTopicId}:{instrumentId:instrumentId??''}),search,sentiment,fromDate,toDate,impact,sort,limit:'40'}).toString();
  const requestKey=query+(topicIds?.join(',')??'');
  const data=page?.query===requestKey?page.result:null;
  const queryRef = useRef(requestKey); queryRef.current=requestKey;
  const load = useCallback(async (cursor?:string) => {
    const version = ++request.current; controller.current?.abort(); const current = new AbortController(); controller.current = current;
    setLoading(true);
    try { const result = await api<NewsPayload>(`/news/archive?${query}${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`, { signal: current.signal }); if (mounted.current && version === request.current && queryRef.current===requestKey) {
      setPage(previous=>({query:requestKey,result:cursor&&previous?.query===requestKey?{...result,items:[...new Map([...previous.result.items,...result.items].map(item=>[item.id,item])).values()]}:result})); setError(null);
      return result;
    } return undefined; }
    catch (e) { if (mounted.current && !current.signal.aborted && version === request.current) setError((e as Error).message); return undefined; }
    finally {if(mounted.current && version===request.current)setLoading(false);}
  }, [query,requestKey]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); request.current++; }; }, []);
  useEffect(()=>{
    if(!archive)return;
    const active=new AbortController();setTopicError(null);
    void api<{topics:NewsTopic[]}>('/news/topics',{signal:active.signal}).then(result=>{if(!active.signal.aborted)setTopics(result.topics);})
      .catch(error=>{if(!active.signal.aborted)setTopicError(error.message);});
    return ()=>active.abort();
  },[archive,topicRevision]);
  useEffect(() => { setVisibleCount(3); }, [requestKey]);
  useEffect(() => {
    if (pendingReveal.current === null) return;
    newsList.current?.querySelectorAll<HTMLButtonElement>('h4 button')[pendingReveal.current]?.focus();
    pendingReveal.current = null;
  }, [visibleCount]);
  useEffect(() => {
    controller.current?.abort(); request.current++; setPage(null);setError(null);expanded.current=false;
    if(!archive||(!viewTopics&&!instrumentId)||(viewTopics&&!topicIds?.length))return;
    const debounce = setTimeout(()=>void load(),250);
    const timer = setInterval(() => {if(!expanded.current && !reading.current)void load();}, 30000);
    return () => { clearTimeout(debounce);clearInterval(timer);controller.current?.abort();request.current++; };
  }, [enabled, archive, load, dashboard.settings.timezone,viewTopics,instrumentId,topicIds?.length]);
  async function refresh() {
    const started=requestKey;
    setBusy('refresh'); setError(null);
    try {
      const refreshed=await api<NewsPayload>('/news/refresh',json(viewTopics?{topicId:scopeTopicId}:{instrumentId}));
      if(!mounted.current||queryRef.current!==started)return;
      const result = await load(); if (!result || !mounted.current) return;
      if (refreshed.status?.lastError) setError(refreshed.status.lastError);
      else notify(`已更新${viewTopics?'主题新闻':instrumentName+'的新闻'}，收录 ${refreshed.status?.fetched ?? 0} 条。`);
    } catch (e) { if (mounted.current&&queryRef.current===started) setError((e as Error).message); } finally { if (mounted.current) setBusy(''); }
  }
  async function analyze(item: NewsItem, isDeep: boolean, research = false) {
    if (isDeep && selected?.id !== item.id) { modalIntent.current++; setSelected(item); setDeepAnalysis(null); }
    const intent = modalIntent.current; setBusy(item.id); setError(null);
    try {
      if (isDeep) {
        const mode = research ? 'research' : 'deep';
        await runNewsDetailAnalysis(item.id,
          () => api<{ content: string; sources?: Array<{ title: string; url: string }> }>(`/news/${item.id}/${mode}`, json({})),
          () => mounted.current && intent === modalIntent.current, state => {
            if (!research && state.status === 'success' && document.activeElement === deepAction.current) detailContent.current?.focus();
            setDeepAnalysis({ ...state, mode });
          });
        return;
      } else {const updated=await api<NewsItem>(`/news/${item.id}/analyze`, json({}));if(mounted.current)setSelected(current=>current?.id===item.id?updated:current);}
      if (!mounted.current||queryRef.current!==requestKey) return;
      const latest = await load(); if (latest && mounted.current) setSelected(current => current?.id === item.id ? latest.items.find(value => value.id === item.id) || current : current);
    } catch (e) { if (mounted.current&&queryRef.current===requestKey) setError((e as Error).message); } finally { if (mounted.current) setBusy(''); }
  }
  function openDetail(item: NewsItem, trigger?: HTMLButtonElement) {
    trigger?.focus({preventScroll:true});
    modalIntent.current++;
    setSelected(item);
    setDeepAnalysis(null);
  }
  function closeDetail() {
    modalIntent.current++; setSelected(null); setDeepAnalysis(null);
  }
  const detailAnalysis = deepAnalysis?.itemId === selected?.id ? deepAnalysis : null;
  const deep = detailAnalysis?.status === 'success' ? detailAnalysis.content : '';
  const searchSources = detailAnalysis?.status === 'success' ? detailAnalysis.sources ?? [] : [];
  const deepError = detailAnalysis?.status === 'error' ? detailAnalysis.message : null;
  const researchPending = detailAnalysis?.mode === 'research' && detailAnalysis.status === 'pending';
  const deepPending = detailAnalysis?.mode === 'deep' && detailAnalysis.status === 'pending';
  const timezone=dashboard.settings.timezone;
  const items=useMemo(()=>filterNews(data?.items||[],{instrumentId,topicIds,search,sentiment,fromDate,toDate,impact,sort,timezone}),[data?.items,instrumentId,topicIds,search,sentiment,fromDate,toDate,impact,sort,timezone]);
  const groups=useMemo(()=>new Map([...bundleSimilarHeadlines(groupNewsItems(items))].sort((a,b)=>compareNews(a[1][0],b[1][0],sort))),[items,sort]);
  const filtered=Boolean(search||fromDate||toDate||sentiment!=='all'||impact!=='all');
  function clearFilters(){setSearch('');setFromDate('');setToDate('');setSentiment('all');setImpact('all');}

  const selectedGroup = selected ? [...groups.entries()].find(([,reports]) => reports.some(item => item.id === selected.id)) : undefined;
  const multipleAssets = (selected?.instrumentIds.length ?? 0) > 1;
  const selectedReports = selectedGroup?.[1] || (selected ? [selected] : []);
  const alternateReports = direct?.article.related ?? groupedNewsSources(selectedReports).filter(item => item.url !== selected?.url);
  const originalHeadline = selected ? newsHeadline(selected.title, selected.source) : '';
  const detailTitle = direct ? originalHeadline : selected?.analysis?.title || originalHeadline;
  const detailSummary = selected && (selected.analysis?.summary || newsPreview(selected.title, selected.content, selected.source));
  const canAnalyze = enabled && dashboard.settings.ai.enabled;
  const canResearch = canAnalyze && dashboard.settings.ai.baseUrl === 'https://aiping.cn/api/v1';
  const canAttach = canAnalyze && !dashboard.settings.demoMode && !viewTopics && Boolean(instrumentId && onToggleArticle);
  const scopedArticle = !viewTopics && !!instrumentId && selected?.instrumentIds.includes(instrumentId);
  const contextInstrument = scopedArticle ? dashboard.positions.find(position=>position.instrumentId===instrumentId)?.instrument : undefined;
  const canViewPrice = contextInstrument && !dashboard.settings.demoMode && !!selected?.publishedAt && supportsNewsPriceContext(contextInstrument);
  const showGo = canAttach && attachedIds.length>0 && onGoToResearch;
  const attachmentLimit = hitAttachmentLimit && attachedIds.length>=MAX_RESEARCH_ARTICLES;
  function toggleAttachment(item: NewsItem) {
    setHitAttachmentLimit(onToggleArticle?.({id:item.id,title:newsHeadline(item.title,item.source)})==='limit');
  }
  function closeArchive(restoreFocus=true) {
    onCloseArchive(restoreFocus);
  }
  function changeScope(next:'asset'|'topics') {setScope(next);setFilters(false);clearFilters();setSort('newest');}
  const topicEmpty=viewTopics&&topics?.length===0;
  const topicLoading=viewTopics&&!topics;
  const detail = selected && <>
      {priceOpen && instrumentId && <div className="news-price-context" ref={pricePanel} tabIndex={-1}
        role="region" aria-label={`${instrumentName} 报道发布前后 K 线`}>
        <NewsPriceContextView key={selected.id} instrumentId={instrumentId} articleId={selected.id}/>
      </div>}
      <div className="news-detail" ref={detailContent} tabIndex={-1} hidden={priceOpen}><ErrorBox message={deepError} />
      {(canViewPrice || (canAttach && scopedArticle)) && <div className="news-detail__ask">
        {canAttach && scopedArticle && <>
        <button type="button" className="button" aria-pressed={attachedIds.includes(selected.id)} onClick={()=>toggleAttachment(selected)}>
          {attachedIds.includes(selected.id)?'已加入问答':'加入问答'}
        </button>
        {showGo && <button type="button" className="button button--primary" onClick={event=>{
          event.currentTarget.focus({preventScroll:true});
          onGoToResearch(selected.id);
        }}>去问答（{attachedIds.length}）<ChevronRight size={15}/></button>}
        {attachmentLimit && <p className="form-note" role="status">最多加入 {MAX_RESEARCH_ARTICLES} 篇报道，移除一篇后可继续添加。</p>}
        </>}
        {canViewPrice && <button type="button" className="button button--ghost news-detail__price" ref={priceTrigger} onClick={()=>{
          detailScroll.current = detailContent.current?.closest<HTMLElement>('.modal__body')?.scrollTop ?? 0;
          setPriceOpen(true);
        }}><ChartCandlestick size={16}/>{direct?.answerSource?'查看最新对照':'看发布前后 K 线'}</button>}
      </div>}
      {deep ? <ReportMarkdown>{deep}</ReportMarkdown> : !evidenceMaterial && <>
        {detailSummary && <p>{detailSummary}</p>}
        {selected.analysis?.facts.length ? <section><h3>报道要点</h3><ul>{selected.analysis.facts.map((fact, index) => <li key={index}>{fact}</li>)}</ul></section> : null}
        {selected.analysis?.reason && <section><h3>{viewTopics?'与关注主题的关系':multipleAssets?'与关注标的的关系':`与${instrumentName}的关系`}</h3><p>{selected.analysis.reason}</p></section>}
      </>}
      {((selected.analysis&&!evidenceMaterial) || deep) && <p className="form-note">{multipleAssets ? '这篇报道涉及多个标的，AI 判断基于整篇材料。' : 'AI 判断基于已取得的新闻材料，请结合来源核对。'}</p>}
      {evidenceMaterial?.url!==selected.url && <section aria-label={evidenceMaterial?'订阅链接':'原始报道'}>
        <h3>{evidenceMaterial?'订阅链接':'原始报道'}</h3>
        {!detailSummary && !deep && <p className="form-note">订阅源仅提供标题。</p>}
        <a className="news-source-card" href={selected.url} target="_blank" rel="noreferrer noopener">
          <span><strong>{selected.source} · {evidenceMaterial?'打开订阅链接':'阅读原文'}</strong>{detailTitle !== originalHeadline && <span>{originalHeadline}</span>}</span><ExternalLink size={16} />
        </a>
      </section>}
      {searchSources.length > 0 && <section aria-label="检索来源">
      <h3>检索来源</h3>
      <ul className="news-source-list">{searchSources.map((source, index) => <li key={`${source.url}:${index}`}>
        <a className="news-source-card" href={source.url} target="_blank" rel="noreferrer noopener">
          <span><strong>{source.title || new URL(source.url).hostname}</strong><span>{new URL(source.url).hostname}</span></span><ExternalLink size={16} />
        </a>
      </li>)}</ul>
      </section>}
      {alternateReports.length > 0 && <section aria-label="其他来源记录">
        <h3>其他来源记录</h3>
        {(direct?.article.similarHeadlines || selectedGroup?.[0].startsWith('headline:')) && <p className="form-note">标题相似，待核实是否为同一事件。</p>}
        <ul className="news-source-list">{alternateReports.map(item => {
          const headline = item.title && newsHeadline(item.title,item.source);
          return <li key={item.url}><a className="news-source-card" href={item.url} target="_blank" rel="noreferrer noopener">
            <span><strong>{item.source}</strong>{headline && headline !== originalHeadline && <span>{headline}</span>}</span><ExternalLink size={16} />
          </a></li>;
        })}</ul>
      </section>}
      {(canResearch || (!deep && canAnalyze)) && <div className="modal__actions">
        {canResearch && <button className="button" aria-disabled={Boolean(busy)} onClick={() => { if (!busy) void analyze(selected,true,true); }}>{researchPending ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>}
          {researchPending ? '正在联网核实…' : deepError && detailAnalysis?.mode === 'research' ? '重试联网核实' : '联网核实'}</button>}
        {!deep && canAnalyze && <button ref={deepAction} className="button" aria-disabled={Boolean(busy)} onClick={() => { if (!busy) void analyze(selected, true); }}>{deepPending ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}
          {deepPending ? '正在深度分析…' : deepError && detailAnalysis?.mode === 'deep' ? '重试深度分析' : '深度分析'}</button>}
      </div>}
      </div>
  </>;
  if (direct) return detail;

  return <section className="news-standalone" aria-label={instrumentName?`${instrumentName}相关新闻`:'新闻'}>
    <Modal title={viewTopics?'新闻档案':`${instrumentName} · 新闻档案`} onClose={closeArchive} suspended={Boolean(selected)} parked={parked} variant="center" className="modal--news-archive">
      <div className="news-archive__top">
        {instrumentId&&<div className="segmented" role="group" aria-label="新闻范围"><button aria-pressed={!viewTopics} className={!viewTopics?'is-active':''} onClick={()=>changeScope('asset')}>当前标的</button><button aria-pressed={viewTopics} className={viewTopics?'is-active':''} onClick={()=>changeScope('topics')}>我的主题</button></div>}
        {!topicEmpty&&!topicLoading&&<div className="asset-news__actions"><button className="button" aria-label="筛选新闻" aria-expanded={filters} onClick={()=>setFilters(value=>!value)}><SlidersHorizontal size={16}/>筛选</button>
        {enabled&&<button className="button" disabled={Boolean(busy)} onClick={()=>void refresh()}><RefreshCw className={busy==='refresh'?'spin':''} size={16}/>更新新闻</button>}
        {showGo && <button type="button" className="button button--primary" onClick={()=>onGoToResearch()}>去问答（{attachedIds.length}）<ChevronRight size={15}/></button>}</div>}
      </div>
      {viewTopics&&topics&&<NewsTopics topics={topics} selected={scopeTopicId} onSelect={id=>setTopicId(id)}
        onAdd={topic=>{setTopics(previous=>[...(previous??[]),topic]);setTopicId(topic.id);setFilters(false);clearFilters();}}
        onRemove={id=>{setTopics(previous=>(previous??[]).filter(topic=>topic.id!==id));setTopicId(current=>current===id?'all':current);}}
        onReload={()=>setTopicRevision(version=>version+1)}/>}
      {!enabled&&<p className="form-note" role="status">新闻已关闭，当前显示已保存报道。 <button type="button" className="text-button" onClick={()=>{closeArchive(false);onSettings('news');}}>新闻设置</button></p>}
      <ErrorBox message={error}/>
      {filters&&!topicEmpty&&!topicLoading && <div className="news-filters"><input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索标题或来源" aria-label="搜索新闻" />{<ChoiceGroup label="筛选新闻判断" value={sentiment} onChange={setSentiment} options={[{value:'all',label:'全部'},{value:'bullish',label:'利好'},{value:'bearish',label:'利空'},{value:'neutral',label:'中性'}]}/>}<label>从<input type="date" value={fromDate} onInput={e=>setFromDate(e.currentTarget.value)} onChange={e=>setFromDate(e.target.value)} aria-label="新闻起始日期" /></label><label>至（含当天）<input type="date" value={toDate} onInput={e=>setToDate(e.currentTarget.value)} onChange={e=>setToDate(e.target.value)} aria-label="新闻结束日期" /></label><ChoiceGroup label="影响筛选" value={impact} onChange={setImpact} options={[{value:'all',label:'全部'},{value:'strong',label:'较强影响',detail:'AI强度 ≥ 3/5'},{value:'unreviewed',label:'尚未分析'}]}/><ChoiceGroup label="新闻排序" value={sort} onChange={setSort} options={[{value:'newest',label:'最新在前'},{value:'oldest',label:'最早在前'},{value:'importance',label:'关注价值',detail:'AI评分高的在前'}]}/><p className="form-note">检索全部已保存报道，按页加载；日期按 {dashboard.settings.timezone}；AI评分是判断，未分析不等于影响低。</p>{fromDate&&toDate&&fromDate>toDate&&<p className="form-note" role="alert">起始日期不能晚于结束日期。</p>}{filtered&&items.length>0&&<button className="text-button" onClick={clearFilters}>清除筛选</button>}</div>}
      {topicLoading ? topicError ? <><ErrorBox message={topicError}/><button className="button" onClick={()=>setTopicRevision(value=>value+1)}>重新读取主题</button></> : <Loading text="正在读取主题…" />
      : topicEmpty ? <Empty title="还没有关注主题" detail="添加想长期追踪的关键词。"/>
      : !data ? error ? <button className="button" onClick={() => void load()}><RefreshCw size={16} />重试新闻</button> : <Loading text="正在读取新闻…" /> : !items.length ? <><Empty title={filtered ? '没有符合筛选条件的新闻' : '暂无相关新闻'} detail={filtered ? impact==='strong' ? '当前范围没有已分析且强度达到3/5的报道；未分析不代表影响低。' : '试试扩大日期范围，或清除条件查询全部已保存报道。' : enabled ? '更新新闻后，会在这里显示已取得的报道。' : '当前范围没有已保存的报道。'} />{(filtered) && <button className="button" onClick={clearFilters}>清除筛选</button>}</> : <div className="news-feed"><div className="news-list" ref={newsList}>{[...groups.entries()].slice(0, visibleCount).map(([id, reports]) => {
        const item = reports[0], analysis = item.analysis;
        // Keep the title, summary, date and original link on the same report,
        // including when a filter excludes later developments in this event.
        const title = analysis?.title || newsHeadline(item.title,item.source);
        const preview = newsPreview(analysis?.title || item.title, analysis?.summary || item.content, item.source);
        const sourceCount = groupedNewsSources(reports).length;
        const sentiment = item.instrumentIds.length === 1 ? analysis?.sentiment : undefined;
        return <article className="news-item" key={id}><div className="news-item__meta"><span>{item.source}</span><time>{dateTime(item.publishedAt || item.receivedAt)}</time>{sentiment && <span className={`badge badge--${sentiment === 'bullish' ? 'green' : sentiment === 'bearish' ? 'red' : 'neutral'}`}>{sentiment === 'bullish' ? '利好' : sentiment === 'bearish' ? '利空' : '中性'}</span>}</div><h4><button onClick={event=>openDetail(item,event.currentTarget)}>{title}</button></h4>{preview && <p className="news-item__summary">{preview}</p>}{sourceCount > 1 && <button className="news-item__sources text-button" onClick={event=>openDetail(item,event.currentTarget)}>{sourceCount} 条来源记录<ChevronRight size={14} /></button>}{item.status === 'failed' && <p className="news-item__error">上次分析未完成，可重新分析。</p>}<div className="news-item__actions"><a className="button button--icon" aria-label={`打开原文：${title}`} title="打开原文" href={item.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={16} /></a>{enabled && dashboard.settings.ai.enabled && <button className="button button--ghost" disabled={Boolean(busy)} onClick={event=>{event.currentTarget.focus({preventScroll:true});void analyze(item, Boolean(analysis));}}>{busy === item.id ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{analysis ? '深度分析' : 'AI 分析'}</button>}</div></article>;
      })}</div><div className="news-list__footer">{(visibleCount < groups.size || data.nextCursor) && <button className="button" disabled={loading} onClick={async () => { expanded.current=true; const previousCount=visibleCount; if(visibleCount>=groups.size && data.nextCursor){const result=await load(data.nextCursor);if(!result)return;} pendingReveal.current=previousCount;setVisibleCount(count=>count+4); }}>{loading?<><LoaderCircle className="spin" size={15}/>正在读取…</>:'查看更多新闻'}</button>}</div></div>}
      {enabled && !dashboard.settings.ai.enabled && <div className="asset-news__ai-note"><span>AI 分析未开启</span><button className="text-button" onClick={()=>{closeArchive(false);onSettings('ai');}}>配置 AI</button></div>}
    </Modal>
    {selected && <Modal title={priceOpen ? `${instrumentName} · 报道发布前后 K 线` : detailTitle}
      subtitle={priceOpen ? detailTitle : `${selected.source} · ${selected.publishedAt ? '发布于' : '收录于'} ${dateTime(selected.publishedAt || selected.receivedAt)}`}
      backLabel={priceOpen ? '返回报道' : onReturnToQuestion ? '返回问答' : '返回新闻档案'} variant="center" className="modal--news"
      parked={parked} onClose={priceOpen ? () => setPriceOpen(false) : onReturnToQuestion ?? closeDetail}>
      {detail}
    </Modal>}
  </section>;
}
