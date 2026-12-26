import type { Channel, Dashboard, Delivery, EventRecord, EventView, ReportPeriod, Rule, Bar } from '../shared/contracts.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Check, Mail, BookOpen, ChevronLeft, ChevronRight, RefreshCw, Send, BellRing, CircleAlert, SlidersHorizontal, FlaskConical, ChartCandlestick } from 'lucide-react';
import { api, dateTime, formatNumber, formatPrice, json } from './api.ts';
import { Empty, ErrorBox, Field, Loading, Modal, PriceChart } from './components.tsx';
import { comparisonSymbol, metricLabels, metricUnit, ruleDisplayName } from '../shared/rule-presentation.ts';
import { emptyDeliveryHistory, eventDeliveryRevision, EventDeliveryHistory } from './event-deliveries.ts';
import { notificationPlan, ruleDeliveryStatus } from './channel-selection.ts';
import { LatestRequest } from './request-state.ts';
import { canOpenEmailJsSecurity, EmailJsSecurityLink } from './EmailJsSecurity.tsx';
import { emptyEventHistory, eventQueryKey, EventHistoryReader, type EventQuery } from './event-history.ts';
import { fullReplayWindow, recentReplayWindow, replayDay, replayWindowData, type ReplayWindow } from './replay-window.ts';
import { reportTime, type ReportDraft, type ReportSnapshot } from '../shared/report.ts';
import { ReportContents } from './ReportContents.tsx';
import { acceptedTestAfter, retryReviewMatches, type DeliveryRetryReview } from './delivery-review.ts';
import { historicalTriggerQuote } from '../shared/trigger-price-context.ts';
import TriggerPriceContextView from './TriggerPriceContext.tsx';
import EventChannelDialog from './EventChannelDialog.tsx';
const deliveryNames: Record<Delivery['status'], string> = {pending: '等待发送', sending: '发送中', accepted: '渠道已接受', preview: '仅保存预览', failed: '发送失败', unknown: '结果未知'};

export function NotificationCenter({dashboard,onClose,onOpenEvent,onOpenReport,detailOpen=false,initialMode='inbox',channelId}:{dashboard:Dashboard;onClose?:()=>void;onOpenEvent:(event:EventRecord)=>void;onOpenReport?:()=>void;detailOpen?:boolean;initialMode?:'inbox'|'issues'|'tests';channelId?:string}) {
  const [filter,setFilter]=useState<EventQuery['kind']>(initialMode==='tests'?'test':'activity'), [issues,setIssues]=useState(initialMode==='issues');
  const [view,setView]=useState<NonNullable<EventQuery['view']>>(initialMode==='tests'?'all':'inbox');
  const [cursors,setCursors]=useState<Array<string|null>>([null]), [revision,setRevision]=useState(0);
  const [history,setHistory]=useState(emptyEventHistory);
  const reader=useRef<EventHistoryReader|null>(null), status=useRef<HTMLParagraphElement>(null), focusPage=useRef(false);
  const returnTarget=useRef<HTMLElement|null>(null);
  if (!reader.current) reader.current=new EventHistoryReader(setHistory);
  const cursor=cursors.at(-1)!, key=eventQueryKey({kind:filter,issues,cursor,view,channelId});
  // Refresh this page only when records change, not on every dashboard/quote poll.
  const recordsRevision=dashboard.recordsRevision ?? JSON.stringify([dashboard.recentEventIds ?? dashboard.events.map(e=>e.id),dashboard.deliveries.map(d=>[d.id,d.status,d.attempts])]);
  useEffect(()=>{
    if(detailOpen)return;
    void reader.current!.load({kind:filter,issues,cursor,view,channelId});return()=>reader.current!.cancel();
  },[filter,issues,cursor,view,channelId,revision,recordsRevision,detailOpen]);
  const current=history.key===key?history:{...emptyEventHistory(),loading:true};
  const hasInFlight=current.deliveries.some(delivery=>delivery.status==='pending'||delivery.status==='sending');
  useEffect(()=>{
    if(detailOpen||!hasInFlight)return;
    const timer=window.setInterval(()=>setRevision(value=>value+1),15000);
    return()=>window.clearInterval(timer);
  },[detailOpen,hasInFlight]);
  useEffect(()=>{
    if(history.key!==key || detailOpen)return;
    if(history.loading){
      const active=document.activeElement;
      returnTarget.current=active instanceof HTMLElement && active.closest('.notification-center .event-card')?active:null;
      return;
    }
    if(focusPage.current || returnTarget.current && !returnTarget.current.isConnected && document.activeElement===document.body){focusPage.current=false;status.current?.focus();status.current?.scrollIntoView({block:'nearest'});}
    returnTarget.current=null;
  },[history,key,detailOpen]);
  function changeFilter(kind:EventQuery['kind']) {setFilter(kind);setCursors([null]);}
  function changePage(next:boolean) {
    if(current.loading || next&&!current.nextCursor || !next&&cursors.length===1)return;
    focusPage.current=true;setCursors(previous=>next?[...previous,current.nextCursor]:previous.slice(0,-1));
  }
  const filtersActive = filter!=='activity' && filter!=='test' || view!=='inbox' && initialMode!=='tests';
  const hasPages = cursors.length>1 || Boolean(current.nextCursor);
  const content = <>
    <div className="records-toolbar">
      <button className={`button records-issues ${issues?'is-active':''}`} aria-pressed={issues} onClick={()=>{setIssues(value=>!value);setCursors([null]);}}><CircleAlert size={16}/>需处理</button>
      <div className="records-actions"><button className="button button--icon" aria-label="读取最新记录" disabled={current.loading} onClick={()=>{setCursors([null]);setRevision(value=>value+1);focusPage.current=true;}}><RefreshCw size={16}/></button>{onOpenReport && !issues && <button className="button" onClick={onOpenReport}><BookOpen size={16}/>预览报告</button>}</div>
    </div>
    <details className="records-filters">
      <summary><SlidersHorizontal size={16}/>筛选记录{filtersActive && <small>已筛选</small>}</summary>
      <div className="records-views segmented" role="group" aria-label="阅读状态">{([['inbox','收件箱'],['unread','未读'],['archived','已归档'],['all','全部记录']] as const).map(([id,label])=><button key={id} aria-pressed={view===id} className={view===id?'is-active':''} onClick={()=>{setView(id);setCursors([null]);}}>{label}</button>)}</div>
      {filter!=='test' && <div className="segmented" role="group" aria-label="记录类型">{([['activity','全部'],['rule','规则'],['index','指数点位'],['movement','基金波动'],['report','报告'],['external','接口']] as const).map(([id,name])=><button key={id} aria-pressed={filter===id} className={filter===id?'is-active':''} onClick={()=>changeFilter(id)}>{name}</button>)}</div>}
    </details>
    <p className="records-status" ref={status} tabIndex={-1} role="status">{current.loading?'正在读取记录…':current.error?'读取未完成，请重试'
      : hasPages ? `第 ${cursors.length} 页 · 本页 ${current.events.length} 条` : `${current.events.length} 条记录`}</p>
    {current.error && <div className="records-error"><ErrorBox message={current.error}/><button className="button" disabled={current.loading} onClick={()=>setRevision(value=>value+1)}>重新读取</button></div>}
    {current.loaded && !current.events.length && !current.loading && !current.error && <Empty title={issues?'当前筛选没有需处理的记录':cursors.length>1?'这一页已没有记录':view==='unread'?'没有未读记录':view==='archived'?'没有归档记录':filter==='test'?'暂无连接测试':'暂无记录'} detail={issues?'发送失败或结果未知时，会在这里保留记录供你查看。':cursors.length>1?'可以返回上一页，或读取最新记录。':filter==='test'?'从设置里的通知渠道发送测试后，结果会保存在这里。':'规则触发、接口请求或报告生成后，会在这里保留依据和结果。'}/>}
    <div className="event-list" aria-busy={current.loading}>{current.events.map(event=>{
      const deliveries = current.deliveries.filter(delivery=>delivery.eventId===event.id);
      return <button className="event-card" key={event.id} onClick={click=>{click.currentTarget.focus({preventScroll:true});onOpenEvent(event);}}>
        <span className="event-card__icon" aria-hidden="true">{event.kind==='report'?<BookOpen size={18}/>:event.kind==='test'?<Send size={18}/>:<BellRing size={18}/>}</span>
        <div className="event-card__copy">
          <div><h3>{!current.views?.find(item=>item.id===event.id)?.read && <span className="event-unread" aria-label="未读"/>}{event.title}</h3>
            <time dateTime={event.occurredAt}>{event.kind==='external' && '接口通知 · '}{event.kind==='index' && '指数点位 · '}{event.kind==='movement' && '基金波动 · '}{dateTime(event.occurredAt)}</time></div>
          {!issues && <p>{event.body.slice(0,140)}</p>}
          <div className="tags">{deliveries.map(delivery=>{
            const channel = dashboard.channels.find(channel=>channel.id===delivery.channelId);
            const issue = delivery.status==='failed' || delivery.status==='unknown';
            const laterTest = issue && acceptedTestAfter(channel,dashboard.channelTests?.[delivery.channelId],delivery.lastAttemptAt);
            return <span key={delivery.id} className="event-card__delivery">
              <span className={`badge ${issue?'badge--red':''}`}>{channel?.name||'渠道'} · {deliveryNames[delivery.status]}{delivery.failureHttpStatus && ` · HTTP ${delivery.failureHttpStatus}`}</span>
              {laterTest && <span className="event-card__later-test"><Check size={13} aria-hidden="true"/>
                <span>后续渠道测试已由服务接受 · <time dateTime={laterTest}>{dateTime(laterTest)}</time></span>
              </span>}
            </span>;
          })}{!deliveries.length && <span className="badge">{event.channelIds.length?'投递记录待核对':'仅保存记录'}</span>}</div>
        </div><ChevronRight size={16} aria-hidden="true"/>
      </button>;
    })}</div>
    {hasPages && <nav className="records-pagination" aria-label="记录翻页"><button className="button" disabled={current.loading||cursors.length===1} onClick={()=>changePage(false)}><ChevronLeft size={16}/>上一页</button><span>第 {cursors.length} 页</span><button className="button" disabled={current.loading||!current.nextCursor} onClick={()=>changePage(true)}>下一页<ChevronRight size={16}/></button></nav>}
  </>;
  return onClose ? <Modal title={initialMode==='tests'?'渠道测试历史':'待处理的投递'} backLabel="返回设置" onClose={onClose}
    subtitle={dashboard.channels.find(channel=>channel.id===channelId)?.name}
    suspended={detailOpen} wide variant="center" className="notification-center modal--reminders">{content}</Modal> : content;
}

export function ReportPreview({ dashboard, busy, onClose, onReport }: {
  dashboard: Dashboard; busy: boolean; onClose: () => void; onReport: (period: ReportPeriod) => Promise<boolean>;
}) {
  const [period, setPeriod] = useState<ReportPeriod>(dashboard.settings.reportFrequency ?? 'daily');
  const [draft, setDraft] = useState<ReportDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api<ReportDraft>(`/reports/preview?period=${period}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDraft(result); })
      .catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [period, revision]);
  const channelIds = draft?.channelIds ?? dashboard.settings.reportChannelIds;
  const plan = notificationPlan(dashboard.channels, channelIds);
  const channelStatus = ruleDeliveryStatus(dashboard.channels, channelIds, dashboard.channelTests);
  const timezone = draft?.snapshot?.timezone;
  return <Modal title="持仓报告预览" backLabel="返回触发记录" subtitle={draft && timezone ? `${timezone} · ${reportTime(draft.occurredAt,timezone)}` : undefined}
    onClose={() => { if (!busy) onClose(); }} variant="center" className="modal--report">
    <div className="segmented" role="group" aria-label="报告周期">
      {(['daily', 'weekly'] as const).map(value => <button key={value} disabled={busy} className={period === value ? 'is-active' : ''} aria-pressed={period === value} onClick={() => {
        if (value === period) return;
        setDraft(null);
        setError(null);
        setPeriod(value);
      }}>{value === 'daily' ? '今日' : '本周'}</button>)}
    </div>
    {error ? <><ErrorBox message={error}/><button className="button" onClick={() => { setError(null); setRevision(value => value + 1); }}>重新读取</button></>
      : draft ? <><h3 className="report-preview__title">{draft.title}</h3>
        {draft.snapshot?.version===1 ? <ReportContents snapshot={draft.snapshot}/> : <p className="event-detail__body">{draft.body}</p>}</>
        : <Loading text="正在整理报告…"/>}
    <div className="modal__actions report-preview__actions">
      {draft && <div className="report-preview__delivery" aria-label="报告投递">
        <p>{channelStatus.label}</p>
        {channelStatus.caution.length>0 && <ul>{channelStatus.caution.map(message=><li key={message}>{message}</li>)}</ul>}
      </div>}
      <button className="button" disabled={busy} onClick={onClose}>关闭</button>
      <button className="button button--primary" disabled={busy || !draft} onClick={async () => { if (await onReport(period)) onClose(); }}>
        {busy ? '正在生成…' : plan.sending ? '生成并尝试投递' : '生成并保存'}
      </button>
    </div>
  </Modal>;
}


type EventDetailProps = {eventDetail:EventRecord;dashboard:Dashboard;onClose:()=>void;onRefresh:()=>void;onChannelSaved:(channel:Channel)=>void;notify:(message:string,error?:boolean)=>void;backLabel?:string};

export function RuleTriggerDetail({ruleId, ...detail}: Omit<EventDetailProps,'eventDetail'> & {ruleId:string}) {
  const [result, setResult] = useState<EventRecord | null>();
  const [error,setError] = useState<string | null>(null);
  const [revision,setRevision] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]);
    void api<{event:EventRecord|null}>(`/rules/${encodeURIComponent(ruleId)}/latest-trigger`,{signal})
      .then(({event})=>{if(!controller.signal.aborted)setResult(event);})
      .catch(error=>{if(!controller.signal.aborted)setError(error.name==='TimeoutError'?'触发记录读取超时。':error.message);});
    return ()=>controller.abort();
  },[ruleId,revision]);
  if (result) return <EventDetail {...detail} eventDetail={result}/>;
  return <Modal title="最近一次触发" onClose={detail.onClose} backLabel={detail.backLabel} variant="center" className="modal--delivery-detail">
    {error ? <><ErrorBox message={error}/><button className="button" onClick={()=>{setError(null);setRevision(value=>value+1);}}>重新读取</button></>
      : result === null ? <Empty title="没有保留的触发记录" detail="这条规则的历史回执未保存在当前工作区。"/>
      : <div role="status"><Loading text="正在读取触发记录…"/></div>}
  </Modal>;
}

function triggerReading(event:EventRecord) {
  const {rule, quote, value, threshold} = event.evidence as {
    rule?: Partial<Rule>; quote?: {currency?:string;asOf?:string;source?:string}; value?:unknown; threshold?:unknown;
  };
  const operator = rule?.operator;
  if (!rule?.metric || !Object.hasOwn(metricLabels,rule.metric) || (operator!=='above' && operator!=='below') ||
      typeof value!=='string' || typeof threshold!=='string') return null;
  const comparison = comparisonSymbol({metric:rule.metric,operator});
  const unit = metricUnit(rule.metric,typeof quote?.currency==='string'?quote.currency:'');
  return <section className="event-trigger-reading" aria-label="触发时的行情和条件">
    <dl>
      <div><dt>触发时的{metricLabels[rule.metric]}</dt><dd>{value}{unit && <small>{unit}</small>}</dd></div>
      <div><dt>当时的条件</dt><dd>{comparison} {threshold}{unit && <small>{unit}</small>}</dd></div>
    </dl>
    {typeof quote?.asOf==='string' && Number.isFinite(Date.parse(quote.asOf)) && <p>行情 <time dateTime={quote.asOf} title={quote.asOf}>{dateTime(quote.asOf)}</time>{typeof quote.source==='string' && quote.source && ` · ${quote.source}`}</p>}
  </section>;
}

export function EventDetail({eventDetail,dashboard,onClose,onRefresh,onChannelSaved,notify,backLabel}: EventDetailProps) {
  const [priceOpen,setPriceOpen] = useState(false);
  const pricePanel = useRef<HTMLDivElement>(null);
  const priceReturn = useRef<{trigger:HTMLButtonElement;body:HTMLElement;scroll:number}|null>(null);
  const [openChannelId,setOpenChannelId] = useState<string>();
  const channelReturn = useRef<{trigger:HTMLButtonElement;body:HTMLElement;scroll:number}|null>(null);
  function openChannel(id:string, trigger:HTMLButtonElement) {
    trigger.focus({preventScroll:true});
    const body = trigger.closest<HTMLElement>('.modal__body');
    if (body) channelReturn.current = {trigger,body,scroll:body.scrollTop};
    setOpenChannelId(id);
  }
  function closeChannel() {
    const origin = channelReturn.current, id = openChannelId;
    channelReturn.current = null;
    setOpenChannelId(undefined);
    if (!origin || !id) return;
    requestAnimationFrame(()=>{
      origin.body.scrollTop = origin.scroll;
      const target = origin.trigger.isConnected ? origin.trigger
        : origin.body.querySelector<HTMLElement>(`[data-channel-entry="${CSS.escape(id)}"]`)
          ?? origin.body.querySelector<HTMLElement>('.event-delivery[tabindex]');
      target?.focus({preventScroll:true});
      if (!origin.trigger.isConnected) target?.scrollIntoView({block:'nearest',behavior:'instant'});
    });
  }
  useLayoutEffect(()=>{
    if (priceOpen) {
      if (priceReturn.current) priceReturn.current.body.scrollTop = 0;
      pricePanel.current?.focus({preventScroll:true});
    } else if (priceReturn.current) {
      const {trigger,body,scroll} = priceReturn.current;
      priceReturn.current = null;
      body.scrollTop = scroll;
      trigger.focus({preventScroll:true});
    }
  },[priceOpen]);
  const [busy, setBusy] = useState(''), [revision, setRevision] = useState(0);
  const [viewRevision, setViewRevision] = useState(0);
  const [view,setView]=useState<EventView|null>(null),[viewError,setViewError]=useState<string|null>(null),[viewBusy,setViewBusy]=useState(false);
  const viewGeneration=useRef(0);
  useEffect(()=>{
    const generation=++viewGeneration.current,controller=new AbortController();setView(null);setViewError(null);setViewBusy(false);
    void api<EventView>(`/events/${encodeURIComponent(eventDetail.id)}/view`,{signal:controller.signal}).then(result=>{if(generation===viewGeneration.current)setView(result);}).catch(error=>{if(!controller.signal.aborted&&generation===viewGeneration.current)setViewError((error as Error).message);});
    return()=>{viewGeneration.current++;controller.abort();};
  },[eventDetail.id,viewRevision]);
  async function changeView(change:Partial<Pick<EventView,'read'|'archived'>>,button:HTMLButtonElement) {
    if(!view||viewBusy)return;const generation=viewGeneration.current;setViewBusy(true);setViewError(null);
    try {const result=await api<EventView>(`/events/${encodeURIComponent(eventDetail.id)}/view`,json({...change,version:view.version},'PATCH'));if(generation===viewGeneration.current){setView(result);onRefresh();}}
    catch(error){if(generation===viewGeneration.current)setViewError((error as Error).message);}
    finally{if(generation===viewGeneration.current){setViewBusy(false);requestAnimationFrame(()=>{if(button.isConnected&&document.activeElement===document.body)button.focus();});}}
  }
  const [history, setHistory] = useState(emptyDeliveryHistory);
  const reader = useRef<EventDeliveryHistory | null>(null);
  if (!reader.current) reader.current = new EventDeliveryHistory(setHistory);
  const actionRequest = useRef(new LatestRequest());
  const [retryReview,setRetryReview] = useState<DeliveryRetryReview|null>(null);
  const retryPanel = useRef<HTMLDivElement|null>(null);
  const recentDeliveryRevision = dashboard.recordsRevision ?? eventDeliveryRevision(dashboard.deliveries, eventDetail.id);
  useEffect(() => {
    void reader.current!.load(eventDetail.id);
    return () => reader.current!.cancel();
  }, [eventDetail.id, recentDeliveryRevision, revision]);
  useEffect(() => {
    setBusy('');
    setRetryReview(null);
    return () => actionRequest.current.invalidate();
  }, [eventDetail.id]);
  useEffect(()=>{ if (retryReview) retryPanel.current?.focus({preventScroll:true}); },[retryReview]);
  function cancelRetry(id:string) {
    setRetryReview(null);
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(`[data-retry-delivery="${CSS.escape(id)}"]`)?.focus({preventScroll:true}));
  }
  async function action(review: DeliveryRetryReview) {
    const ticket = actionRequest.current.begin(); setBusy(review.id);
    try {
      const result = await api<Delivery>(`/deliveries/${encodeURIComponent(review.id)}/retry`, json({expected:review}));
      if (!actionRequest.current.isCurrent(ticket)) return;
      setRetryReview(null);
      reader.current!.applyRetryResult(result);
      setRevision(value => value + 1); onRefresh();
      const unresolved = result.status === 'failed' || result.status === 'unknown';
      notify(result.lastError && unresolved ? result.lastError : `本次重试：${deliveryNames[result.status]}`, unresolved);
    } catch (error) {
      if (actionRequest.current.isCurrent(ticket)) {
        setRetryReview(null);setRevision(value=>value+1);onRefresh();
        notify((error as Error).message, true);
      }
    }
    finally { if (actionRequest.current.isCurrent(ticket)) setBusy(''); }
  }
  const current = history.eventId === eventDetail.id ? history : emptyDeliveryHistory();
  const pendingChannels = current.deliveries === null ? dashboard.channels.filter(channel=>eventDetail.channelIds.includes(channel.id)) : [];
  const hasActiveDelivery = current.deliveries?.some(item => item.status === 'pending' || item.status === 'sending');
  useEffect(() => {
    if (!hasActiveDelivery) return;
    const timer = window.setInterval(() => setRevision(value => value + 1), 15_000);
    return () => window.clearInterval(timer);
  }, [hasActiveDelivery, eventDetail.id]);
  const snapshot = eventDetail.kind==='report' ? eventDetail.evidence.snapshot as ReportSnapshot|undefined : undefined;
  const structured = snapshot?.version===1;
  const reading = eventDetail.kind==='rule' ? triggerReading(eventDetail) : null;
  const priceQuote = historicalTriggerQuote(eventDetail);
  const priceTitle = '触发前后 K 线';
  const showingPrice = priceOpen && priceQuote;
  const body = <p className="event-detail__body">{eventDetail.body}</p>;
  const connectionTest = eventDetail.kind === 'test';
  const time = structured ? `${snapshot.timezone} · ${reportTime(eventDetail.occurredAt,snapshot.timezone)}` : dateTime(eventDetail.occurredAt);
  const hasIssue = !connectionTest && current.deliveries?.some(delivery=>delivery.status==='failed'||delivery.status==='unknown');
  const readingActions = <div className="event-reading-actions" aria-label="记录阅读与归档">
    {view ? <>
      <button className="button" disabled={viewBusy} onClick={event=>void changeView({read:!view.read},event.currentTarget)}>{view.read?<Mail size={16}/>:<Check size={16}/>} {view.read?'标为未读':'标为已读'}</button>
      <button className="button" disabled={viewBusy} onClick={event=>void changeView({archived:!view.archived},event.currentTarget)}>{view.archived?<ArchiveRestore size={16}/>:<Archive size={16}/>} {view.archived?'恢复到收件箱':'归档记录'}</button>
      <span role="status">{view.read?'已读':'未读'} · {view.archived?'已归档':'收件箱'}</span>
      {hasIssue && !view.archived && <p className="form-note">归档后从收件箱的待处理中移除，可在「已归档」查看。</p>}
    </>:!viewError&&<span className="muted">正在读取阅读状态…</span>}
  </div>;
  return <><Modal title={showingPrice?priceTitle:eventDetail.title} subtitle={showingPrice?eventDetail.title:time} suspended={Boolean(openChannelId)}
    backLabel={showingPrice?'返回原记录':backLabel} wide={Boolean(structured)} variant="center"
    className={structured?'modal--report':showingPrice?'modal--delivery-detail modal--trigger-chart':'modal--delivery-detail'} onClose={showingPrice?()=>setPriceOpen(false):onClose}>
    {showingPrice && <div ref={pricePanel} tabIndex={-1} className="event-trigger-chart" role="region" aria-label={priceTitle}>
      <TriggerPriceContextView eventId={eventDetail.id} triggerAt={eventDetail.occurredAt} quote={showingPrice}/>
    </div>}
    <div className="event-detail" hidden={Boolean(showingPrice)}>
    {reading}
    {priceQuote && <button type="button" className="text-button event-trigger-chart-link" onClick={event=>{
      const trigger = event.currentTarget, body = trigger.closest<HTMLElement>('.modal__body');
      if (body) priceReturn.current = {trigger,body,scroll:body.scrollTop};
      setPriceOpen(true);
    }}><ChartCandlestick size={16} aria-hidden="true"/>查看触发前后 K 线</button>}
    <section className="event-delivery" aria-label="投递回执" tabIndex={-1}>
    <h3>投递回执</h3>
    {current.error && <ErrorBox message={current.error}/>}
    {current.deliveries === null && !current.error && <Loading text="正在读取投递记录…" />}
    {(current.error || pendingChannels.length>0) && <div className="delivery__actions">
      {current.error && <button type="button" className="button" disabled={current.loading} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={15} />重新读取投递记录</button>}
      {pendingChannels.map(channel=><button type="button" className="button" key={channel.id}
        data-channel-entry={channel.id} aria-haspopup="dialog"
        onClick={event=>openChannel(channel.id,event.currentTarget)}>查看当前渠道 · {channel.name}</button>)}</div>}
    {current.deliveries?.map(delivery => {
      const channel = dashboard.channels.find(item => item.id === delivery.channelId);
      const retryable = delivery.status === 'failed' || delivery.status === 'unknown';
      const obsoleteTest = eventDetail.kind === 'test' && channel && Number.isInteger(eventDetail.evidence.channelVersion) && eventDetail.evidence.channelVersion !== channel.version;
      const attempts = current.attempts.filter(attempt => attempt.deliveryId === delivery.id).sort((a, b) => a.attempts - b.attempts);
      const newerTest = retryable ? acceptedTestAfter(channel,dashboard.channelTests?.[delivery.channelId],attempts.find(attempt=>attempt.attempts===delivery.attempts)?.at) : null;
      const review = retryReview?.id===delivery.id ? retryReview : null;
      const movementDisconnected = eventDetail.kind==='movement' && channel &&
        !dashboard.movement?.fundChannels?.some(c=>c.id===channel.id && c.version===channel.version);
      const canRetry = Boolean(channel?.enabled && !obsoleteTest && !movementDisconnected);
      return <div className="delivery" key={delivery.id}>
        <div className="delivery__heading">
          <strong>{channel?.name || delivery.channelId}</strong>
          <span className={`badge ${delivery.status === 'accepted' || delivery.status === 'preview' ? 'badge--green' : 'badge--amber'}`}>{deliveryNames[delivery.status]}</span>
        </div>
        <p>{delivery.acceptedAt ? `服务回执 ${dateTime(delivery.acceptedAt)} · ` : ''}尝试 {delivery.attempts} 次</p>
        {delivery.lastError && (newerTest ? <p className="delivery__previous-error">本次失败 · {delivery.lastError}</p> : <ErrorBox message={delivery.lastError} />)}
        {newerTest && <p className="delivery__later-test"><Check size={16} />{dateTime(newerTest)}，当前渠道的测试已由服务接受。</p>}
        {!newerTest && !obsoleteTest && canOpenEmailJsSecurity(channel, delivery) && <p><EmailJsSecurityLink /> · 核对非浏览器 API 权限</p>}
        {attempts.length > 0 && delivery.attempts > 1 && <details className="delivery__history">
          <summary>查看历次投递</summary>
          <ol>{attempts.map(attempt => <li key={attempt.id}>
            <strong>第 {attempt.attempts} 次 · {deliveryNames[attempt.status]}</strong> <time dateTime={attempt.at}>{dateTime(attempt.at)}</time>
            {attempt.lastError && <p>{attempt.lastError}</p>}
          </li>)}</ol>
        </details>}
        {delivery.preview && <details><summary>{channel?.kind==='email'?'查看邮件预览':'查看通知预览'}</summary><pre>{delivery.preview}</pre></details>}
        {retryable && channel && <>
          {review ? <div className="delivery__retry" role="group" aria-label="核对重试投递" ref={retryPanel} tabIndex={-1} onKeyDown={event=>{
            if (event.key==='Escape' && !busy) {event.stopPropagation();cancelRetry(delivery.id);}
          }}>
            {canRetry && retryReviewMatches(review,delivery,channel) ? <>
              <p>{dashboard.settings.demoMode || channel.kind==='email' && channel.config.preview!==false
                ? '当前渠道仅生成预览'
                : channel.kind==='email' ? `收件人 ${String(channel.config.to || '请核对渠道设置')}` : `发送到 ${channel.name}`}</p>
              {delivery.status==='unknown' && <p className="form-note">先核对收件箱或目标渠道。这条通知可能已经收到。</p>}
              <div className="delivery__actions"><button className="button" disabled={Boolean(busy)} onClick={()=>cancelRetry(delivery.id)}>取消</button>
                <button className="button button--primary" disabled={Boolean(busy)} onClick={()=>void action(review)}>{busy?'正在重试…':'确认重试'}</button></div>
            </> : <><p className="form-note">渠道配置或投递状态已更新。</p><button className="button" onClick={()=>setRetryReview(null)}>重新核对</button></>}
          </div> : <div className="delivery__actions">
            <button type="button" className={newerTest?'button button--ghost':'button'} disabled={Boolean(busy)} data-channel-entry={channel.id}
              aria-haspopup="dialog" onClick={event=>openChannel(channel.id,event.currentTarget)}>查看当前渠道</button>
            {movementDisconnected ? <span className="small muted">请在基金波动通知中重新确认此渠道。</span> : obsoleteTest ? <span className="small muted">配置已更改，可在当前渠道发起新测试。</span>
              : <button className="button" data-retry-delivery={delivery.id} disabled={Boolean(busy) || !canRetry} onClick={()=>setRetryReview({id:delivery.id,attempts:delivery.attempts,status:delivery.status,channelVersion:channel.version})}><RefreshCw size={15} />重试投递</button>}
          </div>}
        </>}
      </div>;
    })}
    {current.deliveries?.length === 0 && !current.loading && !current.error && <p className="muted">{eventDetail.channelIds.length ? '暂未找到此事件的投递记录。' : '此事件未配置发送渠道，仅保存记录。'}</p>}
    {current.deliveries?.some(item => item.status === 'accepted') && <p className="form-note">服务已受理的消息，请到对应设备、应用或邮箱核对。</p>}
    </section>
    {hasIssue && readingActions}
    {structured ? <ReportContents snapshot={snapshot}/> : reading ? <details className="event-trigger-explanation"><summary>完整触发说明</summary>{body}</details> : body}
    <details className="evidence"><summary>原始记录</summary>{structured && <p className="event-detail__body">{eventDetail.body}</p>}<pre>{JSON.stringify({ id: eventDetail.id, ...eventDetail.evidence }, null, 2)}</pre></details>
    {!hasIssue && readingActions}
    {viewError&&<><ErrorBox message={viewError}/><button className="text-button" onClick={()=>setViewRevision(value=>value+1)}>重新读取状态</button></>}
  </div></Modal>
  {openChannelId && <EventChannelDialog channel={dashboard.channels.find(channel=>channel.id===openChannelId)}
    saved={dashboard.channelTests?.[openChannelId]} demoMode={dashboard.settings.demoMode}
    onClose={closeChannel} onSaved={onChannelSaved} onRefresh={onRefresh}/>}
  </>;
}

export function ReplayModal({ rule, result, canExtend, draft = false, title, initialWindow, onWindowChange, onClose, backLabel }: { rule: Pick<Rule,'id'|'version'|'name'|'metric'|'operator'|'threshold'>; result: unknown; canExtend?: boolean; draft?: boolean; title?: string; initialWindow?: ReplayWindow; onWindowChange?: (window:ReplayWindow)=>void; onClose: () => void; backLabel?:string }) {
  const [focusRequest, setFocusRequest] = useState<{ time: string }>();
  const [extended, setExtended] = useState<unknown>();
  const [window, setWindow] = useState<ReplayWindow>(initialWindow ?? fullReplayWindow);
  const [expanding, setExpanding] = useState(false);
  const [expandError, setExpandError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function extendReplay() {
    if (request.current) return;
    const active = new AbortController();
    request.current = active;
    setExpanding(true);
    setExpandError('');
    try {
      const value = await api('/replays', { ...json({ ruleId: rule.id, version: rule.version, extendedHistory: true }), signal: active.signal });
      if (!active.signal.aborted) {
        setFocusRequest(undefined);
        setExtended(value);
      }
    } catch (error) {
      if (!active.signal.aborted) setExpandError((error as Error).message);
    } finally {
      request.current = null;
      if (!active.signal.aborted) setExpanding(false);
    }
  }
  const data = (extended ?? result) as { events?: Array<Partial<EventRecord> & { time?: string; value?: string }>; points?: Array<Record<string, unknown>>; summary?: { from?: string; to?: string; fromSession?: string; toSession?: string }; bars?: Bar[] };
  const rawPoints: Array<Record<string,unknown> & {time:string;sessionDate?:string}> = (data.points ?? []).flatMap(point => typeof point.time === 'string' ? [{...point,time:point.time,sessionDate:typeof point.sessionDate === 'string' ? point.sessionDate : undefined}] : []);
  const eventTime = (event: NonNullable<typeof data.events>[number]) => event.occurredAt ?? event.time ?? '';
  const {valid,points,events} = replayWindowData(rawPoints,data.events ?? [],eventTime,window);
  const selectedTimes = new Set(points.map(point=>point.time));
  const bars = data.bars ? data.bars.filter(bar=>selectedTimes.has(bar.time)) : points.flatMap(point=>{
    const close=point['price'] ?? point['close'];
    return close != null ? [{time:point.time,sessionDate:point.sessionDate,open:String(close),high:String(close),low:String(close),close:String(close)}] : [];
  });
  const triggerTimes = new Set(events.map(eventTime));
  const sessionDates = new Map(points.map(point=>[point.time,replayDay(point)]));
  const first = rawPoints[0] ? replayDay(rawPoints[0]) : '';
  const last = rawPoints.length ? replayDay(rawPoints.at(-1)!) : '';
  function changeWindow(next: ReplayWindow) {
    setFocusRequest(undefined);
    setWindow(next);
    if (!next.from || !next.to || next.from <= next.to) onWindowChange?.(next);
  }
  const replayReasons = [
    ['insufficient_data', '历史数据不足以计算指标'],
    ['holding_required', '规则需要持仓数量和成本'],
    ['cooldown', '满足触发条件，仍在冷却期'],
    ['once_completed', '再次满足条件，单次规则已触发过'],
  ].map(([reason, label]) => ({
    label,
    count: points.filter(point => point['reason'] === reason).length,
  })).filter(item => item.count > 0);
  return <Modal title={draft ? '草稿历史试跑' : '历史信号回放'} subtitle={title ?? ruleDisplayName(rule)} backLabel={backLabel} wide onClose={onClose}>
    <div className="replay">
      <div className="notice"><FlaskConical size={17}/>回放只复核历史触发，不发送通知，也不计算交易收益。</div>
      {draft && <p className="muted">按历史日线从头计算；草稿未保存，不影响现有规则或今日提醒额度。</p>}
      {rule.metric === 'vegasDeviation' && <p className="notice">仅按日线收盘价重算 Vegas 通道，无法还原盘中突破。</p>}
      {canExtend && !extended && <button className="button button--ghost" disabled={expanding} onClick={() => void extendReplay()}>
        {expanding ? '正在扩展回放…' : '用更早日线重新回放'}
      </button>}
      <ErrorBox message={expandError || null}/>
      {first && last && <section className="replay-window" aria-label="筛选回放日期">
        <div className="replay-window__header">
          <strong>查看日期区间</strong><span>可用：{first} 至 {last}</span>
        </div>
        <div className="replay-window__presets" role="group" aria-label="常用回放区间">
          <button type="button" className="button" onClick={()=>changeWindow(fullReplayWindow)} aria-pressed={!window.from&&!window.to}>全部</button>
          {[30,90].map(days=>{
            const preset=recentReplayWindow(last,days);
            return <button key={days} type="button" className="button" onClick={()=>changeWindow(preset)} aria-pressed={window.from===preset.from&&window.to===preset.to}>最近 {days} 天</button>;
          })}
        </div>
        <div className="form__grid replay-window__dates">
          <Field label="开始日期"><input type="date" value={window.from} onChange={e=>changeWindow({...window,from:e.target.value})}/></Field>
          <Field label="结束日期"><input type="date" value={window.to} onChange={e=>changeWindow({...window,to:e.target.value})}/></Field>
        </div>
        <p>仅筛选可见信号，区间前的指标和规则状态继续沿用。</p>
      </section>}
      {!valid && <ErrorBox message="开始日期不能晚于结束日期。"/>}
      {valid && <p className="muted replay-window__count" role="status">{points.length ? `显示 ${replayDay(points[0])} 至 ${replayDay(points.at(-1)!)} · ${points.length} 根日线` : '所选区间没有可用日线。'}</p>}
      {bars.length > 1 && <PriceChart key={`${extended ? 'extended' : 'standard'}:${window.from}:${window.to}`} showAllInitially
        triggerTimes={triggerTimes} focusRequest={focusRequest} bars={bars}
        closeOnly={!data.bars} label={data.bars ? '回放区间价格' : '回放区间收盘价'}/>}
      <div className="replay__summary">
        <strong>{events.length}<small>次触发</small></strong>
        <span>{metricLabels[rule.metric]} {comparisonSymbol(rule)} {rule.threshold}</span>
      </div>
      {events.length ? <ol className="replay__events">{events.map((event, index) => {
        const time = event.occurredAt ?? event.time ?? '';
        const date = sessionDates.get(time) ?? dateTime(time);
        const value = event.evidence?.value;
        const previous = event.evidence?.previousValue;
        const currency = (event.evidence?.quote as { currency?: string } | undefined)?.currency;
        const money = rule.metric === 'price' || rule.metric === 'profit';
        const unit = money ? (currency ? ` ${currency}` : '') : rule.metric === 'rsi' ? '' : '%';
        const display = (raw: string) => (money ? formatPrice(raw) : formatNumber(raw)) + unit;
        return <li key={index}>
          <div className="replay-event__heading">
            <time>{date}</time>
            {bars.length > 1 && triggerTimes.has(time) && <button className="text-button"
              aria-label={`在图上查看 ${date} 触发`} onClick={() => setFocusRequest({ time })}>在图上查看</button>}
          </div>
          <strong>{event.title || `第 ${index + 1} 次触发`}</strong>
          {typeof value === 'string' ? <>
            <p>{typeof previous === 'string' ? <>{display(previous)} <span aria-hidden="true">→</span><span className="sr-only">变为</span> </> : '首次观察 '}<b>{display(value)}</b></p>
            {event.body && <details><summary>精确触发记录</summary><p>{event.body}</p></details>}
          </> : <p>{event.body || (event.value ? `指标值：${event.value}` : '规则满足触发条件')}</p>}
        </li>;
      })}</ol> : valid && points.length > 0 && <p className="muted">这段历史数据内没有触发事件。</p>}
      {replayReasons.length > 0 && <details className="evidence">
        <summary>查看未触发的原因</summary>
        <ul>{replayReasons.map(({ label, count }) => <li key={label}>{label} · {count} 根日线</li>)}</ul>
      </details>}
      <details className="evidence"><summary>回放范围与计算说明</summary><pre>{JSON.stringify(data.summary || result, null, 2)}</pre></details>
    </div>
  </Modal>;
}
