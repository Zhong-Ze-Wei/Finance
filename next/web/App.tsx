import { ChannelAccess } from './channel-access.ts';
import PortfolioHome from './PortfolioHome.tsx';
import { configureUsage,track } from './usage.ts';
import {chartPeriods, supportsExtendedDailyHistory, type BarInterval} from '../shared/chart-periods.ts';
import { mainlandSinaSession } from '../shared/mainland-session.ts';
import { unpackChartCandles, type ChartCandle } from '../shared/chart-wire.ts';
import { HoldingOverview, holdingAmount } from './HoldingValue.tsx';
import { canRecordHolding, hasOpenHolding, valueHolding } from '../shared/holding.ts';
import PriceTargets from './PriceTargets.tsx';
import type { ChartView } from './PriceChart.tsx';
import { barDate } from './chart-data.ts';
import { hasPriceLevels, type PriceLevelResult } from '../shared/price-levels.ts';
import { isChartPriceTarget, nearestMonitoredPriceTarget, priceAlertFromClose, type RulePriceSeed } from './price-target.ts';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Wallet, Compass, Banknote, Bell, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LayoutGrid, LoaderCircle, Pencil, Plus, RefreshCw, Settings2, Sparkles, Trash2, X, History, ChartNoAxesCombined, Newspaper, Palette, ArrowUpRight, Radio, ArrowDownRight, ArrowLeftRight, FlaskConical, Search } from 'lucide-react';
import type { AppSettings, AssetTrend, Bar, Channel, Dashboard, EventRecord, Instrument, Position, PositionView, Rule, RuleState } from '../shared/contracts.ts';
import { api, ApiError, colorClass, dateTime, formatPrice, json, setToken, signed } from './api.ts';
import { DeferredPanelBoundary, Empty, ErrorBox, Field, Loading, Modal, PriceChart, Toggle } from './components.tsx';
import { cardRuleStatus } from './rule-status.ts';
import { comparisonSymbol, ruleDisplayName } from '../shared/rule-presentation.ts';
import { visibleIds, selectedVisibleId, nearbyVisibleId, type BoardPreferences } from './board.ts';
import type { SettingsTab } from './Settings.tsx';
import { LatestRequest } from './request-state.ts';
import { ResearchSessions, researchSessionKey } from './research-sessions.ts';
import AssetFilters, { CompactAssetFilters } from './AssetFilters.tsx';
import AssetResearchDesk from './AssetResearchDesk.tsx';
import { saveLocalTheme, ThemePicker, useTheme } from './Theme.tsx';
import AssetSparkline from './AssetSparkline.tsx';
import AssetMetrics from './AssetMetrics.tsx';
import { assetCategory, categoryLabel, type AssetCategory } from './asset-categories.ts';
import { monitoringHealth } from './scheduler-status.ts';
import { cardQuoteStatus, scheduledQuotePause, type QuoteHealth } from './quote-session.ts';
import { notificationDeliveryNotice } from './channel-selection.ts';
import Login from './Login.tsx';
import type { AccountViewer, ThemeId } from '../shared/accounts.ts';
import NewsDialog, { type AnswerNewsEvidence, type NewsPreview } from './NewsDialog.tsx';
import { useMarketPage } from './useMarketPage.ts';
import { useAnimatedGrid } from './useAnimatedGrid.ts';
import { useReadingChart } from './useReadingChart.ts';
import { keepResearchTargetVisible, matchingResearchCitations } from './research-citation-focus.ts';
import { announceSessionChange, expectedWorkspace, forgetWorkspaceHint, invitationInUrl, sessionChangeKey, sessionChangedEvent, setExpectedWorkspace, workspacePreference } from './workspace-session.ts';

const ChartAnalysis = lazy(()=>import('./ChartAnalysis.tsx'));
const TechnicalCards = lazy(()=>import('./TechnicalCards.tsx'));
const BoardManager = lazy(()=>import('./Board.tsx'));
const AssetNavigator = lazy(()=>import('./AssetNavigator.tsx'));
const RuleInventory = lazy(()=>import('./RuleInventory.tsx'));
const RuleList = lazy(()=>import('./RuleList.tsx'));
const RuleDeliveryEditor = lazy(()=>import('./RuleDeliveryEditor.tsx'));
const StrategyBacktest = lazy(()=>import('./StrategyBacktest.tsx'));
const PriceLevels = lazy(()=>import('./PriceLevels.tsx'));
const HoldingLedger = lazy(()=>import('./HoldingLedger.tsx'));
const CompanyResearch = lazy(()=>import('./CompanyResearch.tsx'));
const loadSettings = () => import('./Settings.tsx');
const ImportHoldings = lazy(()=>import('./ImportHoldings.tsx'));
const loadPositionForm = () => import('./forms.tsx');
const loadRuleForm = () => import('./RuleForm.tsx');
const Settings = lazy(loadSettings);
const PositionForm = lazy(()=>loadPositionForm().then(({PositionForm})=>({default:PositionForm})));
const RuleForm = lazy(()=>loadRuleForm().then(({RuleForm})=>({default:RuleForm})));
const NotificationCenter = lazy(()=>import('./Records.tsx').then(({NotificationCenter})=>({default:NotificationCenter})));
const ReportPreview = lazy(()=>import('./Records.tsx').then(({ReportPreview})=>({default:ReportPreview})));
const EventDetail = lazy(()=>import('./Records.tsx').then(({EventDetail})=>({default:EventDetail})));
const RuleTriggerDetail = lazy(()=>import('./Records.tsx').then(({RuleTriggerDetail})=>({default:RuleTriggerDetail})));
const ReplayModal = lazy(()=>import('./Records.tsx').then(({ReplayModal})=>({default:ReplayModal})));

const SELECTION_KEY = 'observer-selected-asset';
const CHART_CACHE_SIZE = 16;
type ChartData = { bars: Bar[]; basis?: string; cachedAt?: string; refreshError?: string; refreshPending?: boolean };
type ChartResponse = Omit<ChartData,'bars'> & ({ candles: ChartCandle[] } | { bars: Bar[] }) & { prefix?: boolean };
type ChartPreview = ChartData & { tailRevision?: string };
type DialogOrigin = { trigger:HTMLButtonElement; scrollTop:number };
type RequestedRuleDraft = { positionId:string; seed?:RulePriceSeed; initialProfitMetric?:'profit'|'profitPercent'; fromPriceLevels?:boolean; priceOrigin?:DialogOrigin };
type PositionEditor = { defaultAccount?:string; position?:PositionView; holdingEditor?:boolean; origin?:DialogOrigin };
type NewsArchiveLaunch = {
  trigger: HTMLButtonElement; instrument?: Pick<Instrument, 'id'|'name'>; articleId?: string; backLabel?:string;
  launchId?: number; positionId?: string; parked?: boolean; resumeArticleId?: string; returnTrigger?: HTMLButtonElement; evidence?:AnswerNewsEvidence; preview?:NewsPreview;
  citationIndex?: number;
};
type EventDetailSelection = {event: EventRecord} | {ruleId:string; trigger:HTMLButtonElement; fromRules:boolean};
type ChartState = { key: string; data: ChartData | null; error: string | null; loading: boolean };
type ChartCacheEntry = { data: ChartData; revision:number; fetchedAt:number };
type StartupDashboard = Dashboard & {
  authenticationRequired?: boolean;
  initialChart?: { positionId: string; data: ChartResponse; current?: boolean; partial?: boolean; tailRevision?: string };
  dailyPreviews?: Record<string, { candles: ChartCandle[]; cachedAt: string }>;
};
function readChartData(response: ChartResponse): ChartData {
  if ('bars' in response) return response;
  const {candles, ...metadata} = response;
  return {...metadata, bars:unpackChartCandles(candles)};
}
function readChartError(data?: ChartData) {
  return data?.refreshError ? `${data.refreshError}${data.cachedAt ? ` 保存于 ${dateTime(data.cachedAt)}` : ''}` : null;
}
const loadDiscovery=()=>import('./discovery/Discovery.tsx');
const Discovery=lazy(loadDiscovery);
function rememberedSelection() { try { return localStorage.getItem(workspacePreference(SELECTION_KEY)); } catch { return null; } }
function rememberedDailyRange() {
  try {
    const range = localStorage.getItem(workspacePreference('finance-chart-daily-range'));
    if (range && ['365', '1096', '1826', '3652'].includes(range)) return '0';
    if (range && ['0', '30', '90', '180'].includes(range)) return range;
  } catch { /* The chart uses its default window when storage is unavailable. */ }
  return '90';
}

function DailyIndicators({position, chartSession}: {position: PositionView; chartSession?: string}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="button button--ghost chart-indicators" aria-haspopup="dialog"
      aria-label="技术指标" title="技术指标" onClick={()=>setOpen(true)}>
      <ChartNoAxesCombined size={16} aria-hidden="true"/><span>技术指标</span>
    </button>
    {open && <Modal title="技术指标" variant="center" wide className="modal--chart-indicators" onClose={()=>setOpen(false)}>
      <DeferredPanelBoundary><Suspense fallback={<Loading text="正在读取指标…" />}>
        <TechnicalCards positionId={position.id} currency={position.instrument.currency} chartSession={chartSession} />
      </Suspense></DeferredPanelBoundary>
    </Modal>}
  </>;
}

function AssetCard({ position, selected, onSelect, trend, marketLabel, reminder, target }: { position: PositionView; selected: boolean; onSelect: () => void; trend?: AssetTrend; marketLabel: ReturnType<typeof cardQuoteStatus>; reminder: ReturnType<typeof cardRuleStatus>; target: ReturnType<typeof nearestMonitoredPriceTarget> }) {
  const quote = position.quote, holding = hasOpenHolding(position);
  const fullPrice = formatPrice(quote?.price);
  const cardPrice = fullPrice.length > 11 && quote ? Number(quote.price).toExponential(4) : fullPrice;
  let reminderLabel = reminder?.label;
  let reminderDescription = reminder?.description;
  if (target) {
    const symbol = comparisonSymbol(target.rule);
    const [whole, fraction] = target.rule.threshold.split('.');
    const decimals = fraction?.replace(/0+$/,'');
    const threshold = whole.replace(/\B(?=(\d{3})+(?!\d))/g,',') + (decimals ? `.${decimals}` : '');
    const exact = /^[0-9]+(?:\.[0-9]+)?$/.test(target.rule.threshold) && threshold.length<=9;
    const targetLabel = exact ? `${symbol}${threshold}` : target.rule.operator==='above' ? '上限' : '下限';
    const distance = target.distance.length<=8 ? target.distance : '>9999%';
    reminderLabel = target.matched ? '价格已达阈值' : `距${targetLabel} ${distance}`;
    const condition = `${symbol} ${target.rule.threshold} ${position.instrument.currency}`;
    reminderDescription = `${target.matched ? `报价已满足价格条件 ${condition}` : `距价格目标 ${condition} 还差 ${target.distance}`}。${reminder?.description ?? ''}`;
  }
  return <button className={`asset-card asset-category--${assetCategory(position.instrument)} ${selected ? 'asset-card--selected' : ''}`} data-layout-id={position.id} aria-pressed={selected} onClick={onSelect}>
    <span className="asset-card__top"><span className="asset-card__emblem" aria-hidden="true">{position.instrument.name.slice(0,1)}</span><span className="asset-card__name" title={position.instrument.name}>{position.instrument.name}</span><span className="asset-card__category">{categoryLabel(position.instrument)}</span></span>
    <span className="asset-card__meta"><span className="asset-card__symbol" title={target ? position.instrument.symbol : undefined}>{position.instrument.symbol}</span>
      {reminder && <span className={`asset-card__reminder asset-card__reminder--${reminder.scheduled?'scheduled':reminder.kind}${target?' asset-card__reminder--target':''}`}
        title={reminderDescription} data-monitor-state={reminder.kind} data-target-threshold={target?.rule.threshold} data-target-matched={target?.matched}>
        <Bell size={12} aria-hidden="true"/><span aria-hidden="true">{reminderLabel}</span><span className="sr-only">{reminderDescription}</span>
      </span>}</span>
    <span className={`asset-card__price ${cardPrice.length > 8 ? 'asset-card__price--long' : ''}`} title={fullPrice}><span key={cardPrice} className="price-update">{cardPrice}</span><small>{position.instrument.currency}</small></span>
    <span className={`asset-card__change ${colorClass(quote?.changePercent)}`}>{quote?.changePercent != null && (Number(quote.changePercent)>=0?<ArrowUpRight size={14}/>:<ArrowDownRight size={14}/>)}{signed(quote?.changePercent)}{quote?.changePercent != null && <>%<small>{position.instrument.market === 'crypto' ? '24h' : '较前收'}</small></>}</span>
    {holding && <span className="asset-card__holding">市值 <b>{position.marketValue===null?'—':`${holdingAmount(position.marketValue)} ${position.instrument.currency}`}</b></span>}
    {trend && <AssetSparkline trend={trend} />}
    {marketLabel && <span className={`asset-card__status${marketLabel.tone === 'muted' ? ' asset-card__status--scheduled' : ''}`} title={quote ? `报价截至 ${dateTime(quote.asOf)}` : undefined}>{marketLabel.label}{quote && quote.quality !== 'demo' && <time dateTime={quote.asOf}>{dateTime(quote.asOf)}</time>}</span>}
  </button>;
}

function section() {
  if(location.hash==='#discover')return 'discover';
  return !location.hash || location.hash==='#holdings' ? 'holdings' : 'market';
}

export default function App() {
  const [page,setPage]=useState(section);
  const discover=page==='discover', home=page==='holdings', watching=page==='market';
  const [accountFilter,setAccountFilter]=useState('');
  const [currencyFilter,setCurrencyFilter]=useState('');
  const [movementOpen,setMovementOpen]=useState(false);
  const [importing,setImporting]=useState<{id?:string;toTrade?:()=>void}|null>(null);
  useEffect(()=>{
    const follow=()=>{setPage(section());setMovementOpen(false);setImporting(null);window.scrollTo({top:0,behavior:'instant'});};
    window.addEventListener('hashchange',follow);
    return ()=>window.removeEventListener('hashchange',follow);
  },[]);
  const firstOpen=useRef(true),firstChart=useRef(true);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null), [selectedId, setSelectedId] = useState<string | null>(rememberedSelection);
  const [category, setCategory] = useState<AssetCategory>('all');
  const [finderOrigin, setFinderOrigin] = useState<'watchlist'|'research'|null>(null);
  const researchAssetControl = useRef<HTMLButtonElement>(null);
  const [themeOpen, setThemeOpen] = useState(false);
  const [standaloneNews, setStandaloneNews] = useState<NewsArchiveLaunch | null>(null);
  const newsLaunchId = useRef(0);
  const [researchSessions] = useState(()=>new ResearchSessions());
  const [levelPositionId,setLevelPositionId]=useState<string|null>(null);
  const [updatedLevels,setUpdatedLevels]=useState<{positionId:string;result:PriceLevelResult}|null>(null);
  const levelChoice=useRef<HTMLButtonElement|null>(null);
  const [rail, setRail] = useState({back:false,forward:false});
  const boardGrid = useRef<HTMLDivElement>(null);
  const previousRail = useRef<{category:AssetCategory; currentId:string|null; key:string}|null>(null);
  const [authRequired, setAuthRequired] = useState(()=>Boolean(invitationInUrl())), [authenticationEnabled, setAuthenticationEnabled] = useState(false);
  const [pendingTheme,setPendingTheme]=useState<ThemeId|null>(null);
  const theme=useTheme(dashboard?.viewer,authRequired,pendingTheme);
  const themeRequest=useRef<Promise<unknown>>(Promise.resolve());
  const themeRevision=useRef(0);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState('');
  const [browserOffline, setBrowserOffline] = useState(() => navigator.onLine === false);
  const [positionForm, setPositionForm] = useState<PositionEditor | null>(null), [ruleForm, setRuleForm] = useState<Rule | RequestedRuleDraft | 'new' | null>(null);
  const chartRuleTrigger = useRef<HTMLButtonElement|null>(null);
  const chartTargetHost = useRef<HTMLDivElement>(null);
  const [chartTargetKey, setChartTargetKey] = useState<string|null>(null);
  const [chartTargetChoices, setChartTargetChoices] = useState<Record<string,string>>({});
  const [ledgerPositionId,setLedgerPositionId] = useState<string|null>(null);
  const ledgerOrigin = useRef<DialogOrigin|null>(null);
  const [ruleListPositionId,setRuleListPositionId]=useState<string | null>(null);
  const [ruleDelivery,setRuleDelivery] = useState<Rule|null>(null);
  const ruleDeliveryTrigger = useRef<HTMLButtonElement|null>(null);
  const [reminderView,setReminderView]=useState<'rules'|'records'|null>(null);
  const [reminderRecordsMode,setReminderRecordsMode]=useState<'inbox'|'issues'|null>(null);
  const [reportPreviewOpen,setReportPreviewOpen]=useState(false);
  const [strategyOpen,setStrategyOpen]=useState<{id?:string}|null>(null);
  const [boardOpen, setBoardOpen] = useState(false), [settingsOpen, setSettingsOpen] = useState<SettingsTab | null>(null), [recordsOpen, setRecordsOpen] = useState<{mode:'issues'|'tests';channelId?:string}|null>(null);
  useEffect(() => {
    if (!dashboard || authRequired) return;
    const url = new URL(location.href);
    const destination = url.searchParams.get('notifications');
    if (destination === 'channels') setSettingsOpen('channels');
    else if (destination === 'records') {
      setReminderRecordsMode('inbox');
      setReminderView('records');
    } else return;
    url.searchParams.delete('notifications');
    history.replaceState(history.state, '', url);
  }, [Boolean(dashboard), authRequired]);
  const [eventDetail, setEventDetail] = useState<EventDetailSelection | null>(null), [replay, setReplay] = useState<{ rule: Rule; result: unknown } | null>(null);
  const [chartIntervals, setChartIntervals] = useState<Record<string, BarInterval>>({});
  const [chart, setChart] = useState<ChartState | null>(null);
  const [chartRevision, setChartRevision] = useState(0);
  const chartCache = useRef(new Map<string,ChartCacheEntry>());
  const chartPreviews = useRef(new Map<string,ChartPreview>());
  const chartViews = useRef(new Map<string,ChartView>());
  const [dailyPin, setDailyPin] = useState<{key:string;time:string}|null>(null);
  const dashboardRequest = useRef(new LatestRequest());
  const [researchOpen, setResearchOpen] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<PositionView | null>(null);
  const [toast, setToast] = useState<{ message:string; error:boolean; assetId?:string } | null>(null);
  const [boardAssetNotice,setBoardAssetNotice] = useState('');
  const notify = useCallback((message: string, isError = false) => setToast({ message, error: isError }), []);
  const load = useCallback(async (startup = false) => {
    const ticket = dashboardRequest.current.begin();
    try {
      const initial = startup && section()==='market' ? `&initialChart=${encodeURIComponent(rememberedSelection() ?? '')}&technical=defer&chartDays=${rememberedDailyRange()}` : '';
      const result = await api<StartupDashboard>(`/dashboard?view=workspace${initial}`, {signal:AbortSignal.timeout(12_000),cache:'no-store'});
      if (dashboardRequest.current.isCurrent(ticket)) {
        const receivedWorkspace = result.viewer?.id ?? null;
        if (receivedWorkspace!==expectedWorkspace()) {
          researchSessions.clear();
          setStandaloneNews(null);
          setLevelPositionId(null);
          setUpdatedLevels(null);
          chartCache.current.clear();
          chartPreviews.current.clear();
          chartViews.current.clear();
          setDailyPin(null);
          setChartTargetKey(null);
          setChartTargetChoices({});
          setChartIntervals({});
          setAccountFilter('');setCurrencyFilter('');setMovementOpen(false);setImporting(null);
          setExpectedWorkspace(receivedWorkspace);
          setSelectedId(rememberedSelection());
        }
        researchSessions.retain(new Set(result.positions.map(position=>researchSessionKey(position.id,position.instrumentId))));
        if (result.authenticationRequired !== undefined) setAuthenticationEnabled(result.authenticationRequired);
        const {initialChart, dailyPreviews, ...dashboard} = result;
        if (dailyPreviews) {
          chartPreviews.current.clear();
          for (const position of dashboard.positions) {
            const preview = dailyPreviews[position.id];
            if (preview) chartPreviews.current.set(`${position.id}:${position.instrument.id}:1d`,readChartData(preview));
          }
        }
        if (initialChart) {
          const {positionId,data,current,partial,tailRevision}=initialChart;
          const instrument = dashboard.positions.find(position=>position.id===positionId)?.instrument.id;
          if (instrument) {
            const key = `${positionId}:${instrument}:1d`;
            if (partial) chartPreviews.current.set(key,{...readChartData(data),tailRevision});
            else chartCache.current.set(key,{data:readChartData(data),revision:current?0:-1,fetchedAt:current?Date.now():0});
          }
        }
        configureUsage(!!dashboard.uiObservation);
        if(firstOpen.current){firstOpen.current=false;track('open');}
        setDashboard(dashboard);
        setAccountFilter(previous=>[...dashboard.positions,...dashboard.fundHoldings??[]]
          .some(row=>row.account===previous)?previous:'');
        setError(null);
        setBrowserOffline(false);
        setAuthRequired(false);
      }
      return result;
    }
    catch (e) { if (dashboardRequest.current.isCurrent(ticket)) setError((e as Error).message); return undefined; }
  }, [researchSessions]);
  const boardIds = dashboard ? visibleIds(dashboard.positions.map(position => position.id), dashboard.board) : [];
  const ids = boardIds.filter(id => category === 'all' || assetCategory(dashboard!.positions.find(position => position.id === id)!.instrument) === category);
  const railKey = ids.join(',');
  useAnimatedGrid(boardGrid, railKey, false, category);
  const updateRail = useCallback(() => {
    const node = boardGrid.current;
    if (!node) return;
    const back = node.scrollLeft > 2;
    const forward = node.scrollLeft + node.clientWidth + 2 < node.scrollWidth;
    setRail(previous => previous.back===back && previous.forward===forward ? previous : {back,forward});
  }, []);
  useEffect(() => {
    const node = boardGrid.current;
    if (!node) return;
    const observer = new ResizeObserver(updateRail);
    observer.observe(node);
    updateRail();
    return () => observer.disconnect();
  }, [category,railKey,updateRail,watching]);
  const rememberedId = selectedVisibleId(selectedId, boardIds);
  const currentId = selectedVisibleId(rememberedId, ids);
  const revealCard = useCallback((id: string, focus: boolean) => {
    const grid = boardGrid.current;
    const card = [...(grid?.querySelectorAll<HTMLButtonElement>('.asset-card') ?? [])].find(item=>item.dataset.layoutId===id);
    if (!grid || !card) return;
    const rail = grid.getBoundingClientRect(), target = card.getBoundingClientRect();
    const delta = target.left < rail.left ? target.left-rail.left : Math.max(0,target.right-rail.right);
    if (delta) grid.scrollBy({left:delta,behavior:'instant'});
    if (focus) card.focus({preventScroll:true});
  }, []);
  useLayoutEffect(() => {
    const previous = previousRail.current;
    previousRail.current = {category,currentId,key:railKey};
    // Appending to the watchlist leaves a horizontal browsing position intact.
    const appended = previous?.category===category && previous.currentId===currentId && railKey.startsWith(previous.key+',');
    if (currentId && !appended) revealCard(currentId, false);
  }, [category, currentId, railKey, revealCard, watching]);
  const selected = dashboard?.positions.find(position => position.id === currentId);
  const market = useMarketPage(Boolean(selected && watching && !authRequired && !dashboard?.settings.demoMode));
  useEffect(()=>{if(market.page==='research')track('research');},[market.page]);
  const researchKey = selected ? researchSessionKey(selected.id,selected.instrumentId) : '';
  const watchArticles = useCallback((listener:()=>void)=>researchSessions.subscribe(researchKey,listener),[researchSessions,researchKey]);
  const readArticles = useCallback(()=>researchSessions.read(researchKey).articles,[researchSessions,researchKey]);
  const researchArticles = useSyncExternalStore(watchArticles,readArticles);
  const chartAsset = selected ? `${selected.id}:${selected.instrument.id}` : null;
  const preferredInterval = chartAsset ? chartIntervals[chartAsset] : undefined;
  const interval = selected && preferredInterval && chartPeriods(selected.instrument).includes(preferredInterval) ? preferredInterval : '1d';
  const chartKey = chartAsset ? `${chartAsset}:${interval}` : null;
  const rememberChartView = useCallback((view: ChartView) => {
    if (!chartKey) return;
    const saved = chartViews.current;
    saved.delete(chartKey);
    saved.set(chartKey, view);
    if (saved.size > CHART_CACHE_SIZE) saved.delete(saved.keys().next().value!);
    const time = interval==='1d' && view.pinned ? view.activeTime : null;
    if (time) setDailyPin(previous => previous?.key===chartKey && previous.time===time ? previous : {key:chartKey,time});
    else setDailyPin(null);
  }, [chartKey, interval]);
  const cachedChart = chartKey ? chartCache.current.get(chartKey) : undefined;
  const previewChart = chartKey ? chartPreviews.current.get(chartKey) : undefined;
  const observedAt = Date.parse(String(dashboard?.health.observedAt ?? ''));
  const mainlandSession = selected && interval === '1d' ? mainlandSinaSession(selected.instrument,observedAt) : null;
  const lastChartBar = ((chart?.key === chartKey ? chart?.data : cachedChart?.data) ?? previewChart)?.bars.at(-1);
  useEffect(()=>{
    if(firstChart.current && lastChartBar){firstChart.current=false;track('ready',performance.now());}
  },[lastChartBar]);
  const readingChart = useReadingChart(!authRequired && market.page==='research' && Boolean(lastChartBar), chartAsset);
  const lastChartSession = lastChartBar?.sessionDate ?? lastChartBar?.time.slice(0,10);
  const waitingForClose = Boolean(mainlandSession?.dailyDue && lastChartSession !== mainlandSession.date);
  const hasDashboard = dashboard !== null;
  useEffect(() => {
    if (!hasDashboard) return;
    if (selectedId !== rememberedId) setSelectedId(rememberedId);
    try {
      if (rememberedId) localStorage.setItem(workspacePreference(SELECTION_KEY), rememberedId);
      else localStorage.removeItem(workspacePreference(SELECTION_KEY));
    } catch { /* Storage can be unavailable in private sessions. */ }
  }, [hasDashboard, rememberedId, selectedId]);
  useEffect(() => {
    const unauthorized = () => { configureUsage(false);researchSessions.clear(); dashboardRequest.current.invalidate(); forgetWorkspaceHint(); setAuthRequired(true); };
    const reload = () => { researchSessions.clear(); forgetWorkspaceHint();window.location.reload(); };
    const changed = (event:StorageEvent) => { if(event.key===sessionChangeKey)reload(); };
    const invitation = () => { if(invitationInUrl())reload(); };
    window.addEventListener('observer:unauthorized', unauthorized);
    window.addEventListener(sessionChangedEvent,reload);
    window.addEventListener('storage',changed);
    window.addEventListener('hashchange',invitation);
    if(!invitationInUrl())void load(true);
    return () => {
      dashboardRequest.current.invalidate();
      researchSessions.clear();
      window.removeEventListener('observer:unauthorized', unauthorized);
      window.removeEventListener(sessionChangedEvent,reload);
      window.removeEventListener('storage',changed);
      window.removeEventListener('hashchange',invitation);
    };
  }, [load,researchSessions]);
  useEffect(() => {
    if (!authRequired) return;
    setAccountFilter('');setCurrencyFilter('');setMovementOpen(false);setImporting(null);
    chartCache.current.clear();
    chartPreviews.current.clear();
    chartViews.current.clear();
    setDailyPin(null);
    setChartTargetKey(null);
    setChartIntervals({});
    setLedgerPositionId(null);
    setFinderOrigin(null);
    setRuleDelivery(null);
    setUpdatedLevels(null);
    ruleDeliveryTrigger.current=null;
    chartRuleTrigger.current=null;
    setChartTargetChoices({});
    configureUsage(false);firstOpen.current=true;firstChart.current=true;
    setDashboard(null); setChart(null); setRuleListPositionId(null); setReminderView(null); setReminderRecordsMode(null); setReportPreviewOpen(false); setStrategyOpen(null); setPositionForm(null); setRuleForm(null); setBoardOpen(false); setThemeOpen(false); setStandaloneNews(null); setLevelPositionId(null); setSettingsOpen(null); setRecordsOpen(null); setEventDetail(null); setReplay(null); setAnalysis(null); setResearchOpen(null); setToast(null);
    
  }, [authRequired]);
  useEffect(() => {
    if (authRequired) return;
    const refresh = () => { if (hasDashboard && document.visibilityState === 'visible') void load(); };
    const updateOnline = () => { if (document.visibilityState === 'visible') void load(!hasDashboard); };
    const updateOffline = () => setBrowserOffline(true);
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOffline);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOffline);
    };
  }, [authRequired, hasDashboard, load]);
  useEffect(() => { if (!toast || toast.assetId) return; const timer = setTimeout(() => setToast(null), toast.error ? 9000 : 4500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => { document.title = home?'我的持仓 · 持仓观察':discover?'发现 ETF · 持仓观察':selected ? `${selected.instrument.name} · 持仓观察` : '持仓观察'; }, [home,discover,selected?.instrument.name]);
  useEffect(() => { setAnalysis(null); }, [currentId, interval]);
  useEffect(() => {
    if (!watching || !currentId || authRequired) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setChartRevision(value => value + 1);
    }, interval === '1d' && !waitingForClose ? 3_600_000 : 60_000);
    return () => window.clearInterval(timer);
  }, [watching, currentId, interval, authRequired, waitingForClose]);
  useEffect(() => {
    if (!watching || !currentId || !chartKey || authRequired) return;
    const key = chartKey;
    const cached = chartCache.current.get(key);
    const freshness = cached?.data.refreshError || interval !== '1d' || waitingForClose ? 20_000 : 180_000;
    if (cached && cached.revision === chartRevision && Date.now()-cached.fetchedAt < freshness) {
      setChart({key:chartKey,data:cached.data,error:readChartError(cached.data),loading:false});
      return;
    }
    const controller = new AbortController();
    setChart(previous => ({ key:chartKey,data:cached?.data ?? (previous?.key===chartKey ? previous.data : null),error:readChartError(cached?.data),loading:true }));
    const preview = chartPreviews.current.get(chartKey);
    const prefix = preview?.tailRevision && preview.bars.length
      ? `&prefixBefore=${encodeURIComponent(preview.bars[0].time)}&tailRevision=${preview.tailRevision}` : '';
    const path = `/positions/${encodeURIComponent(currentId)}/bars?interval=${interval}&view=chart&technical=defer`;
    const request = (query: string, priority: RequestPriority) => api<ChartResponse>(path + query, {
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12_000)]), priority,
    });
    function saveData(data: ChartData, refreshing = false) {
      chartPreviews.current.delete(key);
      chartCache.current.delete(key);
      chartCache.current.set(key,{data,revision:refreshing ? -1 : chartRevision,fetchedAt:Date.now()});
      if (chartCache.current.size > CHART_CACHE_SIZE) chartCache.current.delete(chartCache.current.keys().next().value!);
      setChart({key,data,error:readChartError(data),loading:refreshing});
    }
    async function loadChart() {
      let response = await request(!cached && !preview ? '&useSaved=1' : prefix, preview ? 'low' : 'high');
      if (controller.signal.aborted) return;
      if (response.refreshPending) {
        saveData(readChartData(response),true);
        response = await request('','low');
        if (controller.signal.aborted) return;
      }
      const data = readChartData(response);
      if (response.prefix && preview) data.bars = [...data.bars,...preview.bars];
      saveData(data);
    }
    void loadChart().catch(error => {
      if (controller.signal.aborted) return;
      setChart(previous => {
        const data = previous?.key===chartKey ? previous.data : null;
        const message = (error as Error).name==='TimeoutError' ? '图表读取超时，请重试。' : (error as Error).message;
        const saved = data?.refreshPending && data.cachedAt ? ` 正在显示 ${dateTime(data.cachedAt)} 保存的数据。` : '';
        return {key:chartKey,data,error:message+saved,loading:false};
      });
    });
    return () => controller.abort();
  }, [watching, currentId, interval, chartKey, chartRevision, authRequired]);
  async function action(key: string, path: string, body: unknown = {}, message?: string) {
    setBusy(key); try { const result = await api(path, json(body)); await load(); if (message) notify(message); return result; }
    catch (e) { notify((e as Error).message, true); return undefined; } finally { setBusy(''); }
  }
  function selectAsset(id: string) {
    if(id!==selectedId)track('card');
    if (standaloneNews?.parked && standaloneNews.positionId!==id) setStandaloneNews(null);
    setToast(previous=>previous?.assetId ? null : previous);
    setChartTargetKey(null);
    setRuleListPositionId(null); setSelectedId(id);
  }
  function openResearchFinder() {
    // Bringing a focused title into view on a short screen can snap to the top of the watchlist.
    const pane = market.pane.current;
    if (pane && pane.getBoundingClientRect().top > 24) market.scrollToResearch();
    setFinderOrigin('research');
  }
  function closeFinder() {
    if (finderOrigin==='research') researchAssetControl.current?.focus({preventScroll:true});
    setFinderOrigin(null);
  }
  function pickAsset(position: PositionView) {
    const fromResearch = finderOrigin==='research';
    if (fromResearch && position.id===currentId) {
      closeFinder();
      return;
    }
    if (category !== 'all' && category !== assetCategory(position.instrument)) setCategory('all');
    setFinderOrigin(null);
    selectAsset(position.id);
    requestAnimationFrame(()=>{
      if (fromResearch) {
        market.scrollToResearch();
        researchAssetControl.current?.focus({preventScroll:true});
      } else returnToWatchlist(position.id);
    });
  }
  function returnToWatchlist(id: string) {
    market.scrollToOverview();
    revealCard(id,true);
  }
  function goToResearch() {
    document.getElementById('asset-research-heading')?.focus({preventScroll:true});
    market.scrollToResearch();
  }
  function moveCardRail(direction: number) {
    const node=boardGrid.current;
    if (!node) return;
    const width=node.querySelector('button')?.getBoundingClientRect().width ?? 150;
    node.scrollBy({left:direction*(width+10),behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  async function signOut() {
    try{
      await api('/auth/logout',json({}));
      researchSessions.clear();
      setToken('');
      if(dashboard?.viewer){announceSessionChange();window.location.reload();return;}
      dashboardRequest.current.invalidate();
      setDashboard(null);setAuthRequired(true);
    }catch(error){notify((error as Error).message,true);}
  }
  function chooseTheme(next:ThemeId) {
    const viewer=dashboard?.viewer;
    if(!viewer){saveLocalTheme(next);return;}
    const revision=++themeRevision.current;
    setPendingTheme(next);
    themeRequest.current=themeRequest.current.then(async()=>{
      try{
        const updated=await api<AccountViewer>('/account/preferences',json({theme:next},'PATCH'));
        dashboardRequest.current.invalidate();
        setDashboard(previous=>previous?.viewer?.id===updated.id?{...previous,viewer:updated}:previous);
      }catch(error){if(revision===themeRevision.current)notify((error as Error).message,true);}
      finally{if(revision===themeRevision.current)setPendingTheme(null);}
    });
  }
  async function refreshQuotes() { const result = await action('poll', '/poll'); if (result !== undefined) setChartRevision(value => value + 1); }
  function applySavedSettings(saved?: AppSettings) {
    if (saved) {
      dashboardRequest.current.invalidate();
      setDashboard(previous => previous ? {...previous, settings:saved} : previous);
    }
    void load();
  }
  function applySavedBoard(board: BoardPreferences) {
    dashboardRequest.current.invalidate();
    if (dashboard && dashboard.board.version < board.version) {
      const remaining = visibleIds(dashboard.positions.map(position=>position.id), board);
      const inCategory = remaining.filter(id=>category==='all' || assetCategory(dashboard.positions.find(position=>position.id===id)!.instrument)===category);
      if (!currentId || !inCategory.includes(currentId)) {
        if (!inCategory.length) setCategory('all');
        setSelectedId(nearbyVisibleId(currentId, inCategory.length ? ids : boardIds, inCategory.length ? inCategory : remaining));
      }
    }
    setDashboard(previous => previous && previous.board.version < board.version
      ? { ...previous, board }
      : previous);
    notify('排列已保存。');
    void load();
  }
  function applySavedPosition(saved: Position) {
    dashboardRequest.current.invalidate();
    setDashboard(previous => previous ? {...previous,positions:previous.positions.map(view => {
      if (view.id!==saved.id || view.version>saved.version) return view;
      const amounts = saved.holdingEnabled===false
        ? {costValue:null,marketValue:null,profit:null,profitPercent:null}
        : valueHolding(saved,view.quote?.price);
      return {...view,...saved,averageCostKnown:saved.averageCostKnown,manualTotalCost:saved.manualTotalCost,...amounts};
    })} : previous);
    void load();
  }
  function savePosition(saved: Position, instrument: Instrument) {
    if (positionForm?.position) {
      applySavedPosition(saved);
      return;
    }
    const message = `已添加 ${instrument.name}`;
    if (boardOpen) setBoardAssetNotice(`${message} · ${categoryLabel(instrument)}`);
    else setToast({message,error:false,assetId:saved.id});
    void load();
  }
  function openAddedAsset(position: PositionView) {
    const targetCategory = assetCategory(position.instrument);
    if (category!=='all' && category!==targetCategory) setCategory(targetCategory);
    selectAsset(position.id);
    requestAnimationFrame(()=>returnToWatchlist(position.id));
  }
  function openBoardManager(trigger: HTMLButtonElement) {
    trigger.focus({preventScroll:true});
    setBoardAssetNotice('');
    setBoardOpen(true);
  }
  function openPositionEditor(trigger: HTMLButtonElement, position?: PositionView) {
    setPositionForm({position,origin:captureDialogOrigin(trigger)});
  }
  function captureDialogOrigin(trigger: HTMLButtonElement): DialogOrigin {
    trigger.focus({preventScroll:true});
    return {trigger,scrollTop:window.scrollY};
  }
  function restoreDialogOrigin(origin: DialogOrigin, fallback?: string) {
    requestAnimationFrame(() => {
      if (window.scrollY!==origin.scrollTop) window.scrollTo({top:origin.scrollTop,behavior:'instant'});
      const target = origin.trigger.isConnected ? origin.trigger : fallback ? document.querySelector<HTMLElement>(fallback) : null;
      target?.focus({preventScroll:true});
    });
  }
  function openHoldingEditor(position: PositionView, trigger: HTMLButtonElement) {
    setPositionForm({position,holdingEditor:true,origin:captureDialogOrigin(trigger)});
  }
  function closePositionForm() {
    setPositionForm(null);
    if (positionForm?.origin) restoreDialogOrigin(positionForm.origin,
      positionForm.holdingEditor?'[data-holding-entry]':!positionForm.position?'[data-add-asset]':undefined);
  }
  function openHoldingLedger(id: string, trigger: HTMLButtonElement) {
    ledgerOrigin.current = captureDialogOrigin(trigger);
    setLedgerPositionId(id);
  }
  function closeHoldingLedger() {
    const origin = ledgerOrigin.current;
    ledgerOrigin.current = null;
    setLedgerPositionId(null);
    if (origin) restoreDialogOrigin(origin,'[data-holding-entry]');
  }
  async function removePosition(position: PositionView) {
    const details = position.holdingSummary ? '提醒规则和成交记录也会一并删除。' : '提醒规则也会一并删除。';
    if (!window.confirm(`删除“${position.instrument.name}”？${details}已触发的提醒记录会保留。`)) return;
    try { await api(`/positions/${encodeURIComponent(position.id)}?version=${position.version}${position.holdingSummary?'&removeLedger=true':''}`, { method: 'DELETE' }); setBoardOpen(false); await load(); notify('资产已删除。'); } catch (e) { notify((e as Error).message, true); }
  }
  async function removeRule(rule: Rule) {
    if (!window.confirm(`删除提醒“${ruleDisplayName(rule)}”？历史记录会保留。`)) return;
    try { await api(`/rules/${rule.id}?version=${rule.version}`, { method: 'DELETE' }); await load(); } catch (e) { notify((e as Error).message, true); }
  }
  async function toggleRule(rule: Rule, enabled: boolean, onError?: (message:string)=>void) {
    setBusy(rule.id);
    try {
      const saved = await api<Rule>(`/rules/${encodeURIComponent(rule.id)}`, json({enabled,version:rule.version},'PATCH'));
      applySavedRule(saved);
      void load();
      return true;
    } catch (e) {
      if (onError) onError((e as Error).message);
      else notify((e as Error).message, true);
      if (e instanceof ApiError && (e.status===409 || e.status===404)) void load();
      return false;
    } finally { setBusy(key=>key===rule.id?'':key); }
  }
  async function rearmRule(rule: Rule, onError?: (message:string)=>void) {
    setBusy(rule.id);
    try {
      const saved = await api<{rule:Rule;state:RuleState}>(`/rules/${encodeURIComponent(rule.id)}/rearm`,json({version:rule.version}));
      applySavedRule(saved.rule,saved.state);
      void load();
      if (!onError) notify('已重新监控，从下一条新行情开始观察。');
      return true;
    } catch (e) {
      if (onError) onError((e as Error).message);
      else notify((e as Error).message, true);
      if (e instanceof ApiError && (e.status===409 || e.status===404)) void load();
      return false;
    } finally { setBusy(key=>key===rule.id?'':key); }
  }
  async function runReplay(rule: Rule) {
    setBusy(rule.id); try { const result = await api('/replays', json({ ruleId: rule.id })); setReplay({ rule, result }); } catch (e) { notify((e as Error).message, true); } finally { setBusy(''); }
  }
  if (authRequired) return <Login onLogin={() => { setAuthRequired(false); void load(true); }} />;
  if (!dashboard) return <main className="startup"><h1>持仓观察</h1>{error ? <><ErrorBox message={error} /><button className="button" onClick={() => void load()}><RefreshCw size={16} />重新连接</button></> : <Loading text="正在读取资产…" />}</main>;
  const watchlist = boardIds.map(id => dashboard.positions.find(position => position.id === id)!).filter(Boolean);
  const addedAsset = toast?.assetId ? watchlist.find(position=>position.id===toast.assetId) : undefined;
  const positions = watchlist.filter(position => ids.includes(position.id));
  const ruleStates = new Map((dashboard.ruleStates ?? []).map(state => [state.id, state]));
  const rulesByPosition = new Map<string, Rule[]>();
  for (const rule of dashboard.rules) {
    const list = rulesByPosition.get(rule.positionId);
    if (list) list.push(rule);
    else rulesByPosition.set(rule.positionId, [rule]);
  }
  const rules = currentId ? rulesByPosition.get(currentId) ?? [] : [];
  const ruleListPosition = ruleListPositionId ? dashboard.positions.find(position => position.id === ruleListPositionId) : undefined;
  const listedRules = ruleListPosition ? rulesByPosition.get(ruleListPosition.id) ?? [] : [];
  const activeChart = chart?.key === chartKey ? chart : null;
  const fullChart = activeChart?.data ?? cachedChart?.data;
  const currentBars = fullChart ?? previewChart;
  const pinnedTime = dailyPin?.key === chartKey ? dailyPin.time : undefined;
  const pinnedBar = chartKey && pinnedTime && (currentBars?.bars.find(bar=>bar.time===pinnedTime) ?? chartViews.current.get(chartKey)?.earlier.bars.find(bar=>bar.time===pinnedTime));
  const previewing = !fullChart && Boolean(previewChart);
  const periods = selected ? chartPeriods(selected.instrument) : [];
  const chartPeriodControls = chartAsset && periods.length > 1 && <div className="segmented chart-periods" role="group" aria-label="K线周期">
    {periods.map(value => {
      const fullLabel = {'1d':'日线及以上','4h':'4小时','1h':'1小时','15m':'15分钟'}[value];
      const shortLabel = {'1d':'日线','4h':'4小时','1h':'1小时','15m':'15分'}[value];
      return <button key={value} aria-label={fullLabel} aria-pressed={interval===value} className={interval===value?'is-active':''}
        onClick={()=>setChartIntervals(previous=>({...previous,[chartAsset]:value}))}>
        <span className="chart-periods__label">{fullLabel}</span><span className="chart-periods__short">{shortLabel}</span>
      </button>;
    })}
  </div>;
  const chartError = activeChart?.error;
  const chartLoading = activeChart?.loading;
  const savedChartStatus = chartLoading && currentBars?.refreshPending && currentBars.cachedAt
    ? `正在更新 · 行情保存于 ${dateTime(currentBars.cachedAt)}` : null;
  const failures = dashboard.activeDeliveryIssueCount ?? 0;
  const marketHealthById = new Map(((dashboard.health.market ?? []) as QuoteHealth[]).map(item => [item.id, item]));
  const pendingFirstQuotes = new Set((dashboard.health.pendingFirstQuotes ?? []) as string[]);
  const monitorIssue = dashboard.settings.demoMode ? null : monitoringHealth(dashboard.health, dashboard.settings.pollSeconds, dashboard.positions.length > 0, browserOffline || Boolean(error));
  const quotePause = (position: PositionView) => !monitorIssue && Number.isFinite(observedAt) ? scheduledQuotePause(position, marketHealthById.get(position.instrumentId), observedAt, dashboard.settings.pollSeconds) : null;
  const marketHealth = selected ? marketHealthById.get(selected.instrumentId) : undefined;
  const selectedQuotePause = selected ? quotePause(selected) : null;
  const sourceError = marketHealth?.error;
  const deliveryNotice = dashboard.settings.demoMode ? null : notificationDeliveryNotice({
    channels: dashboard.channels, tests: dashboard.channelTests, rules: dashboard.rules, states: ruleStates, settings: dashboard.settings,
  });
  const ruleMarket = (position: PositionView) => ({
    ...marketHealthById.get(position.instrumentId), monitoringUnverified:Boolean(monitorIssue), noOpenHolding:!hasOpenHolding(position),
    costPending:position.averageCostKnown===false, quotePause:quotePause(position),
  });
  const cards = positions.map(position=>{
    const positionRules = rulesByPosition.get(position.id) ?? [];
    const budget = dashboard.alertBudgets?.[position.id];
    const market = ruleMarket(position);
    const reminder = cardRuleStatus(positionRules,ruleStates,budget,position.quote?.quality??null,market);
    const target = reminder?.kind==='monitoring' ? nearestMonitoredPriceTarget(positionRules,ruleStates,position.quote,budget,market) : null;
    const marketLabel = cardQuoteStatus(position.quote?.quality,marketHealthById.get(position.instrumentId),market.quotePause,pendingFirstQuotes.has(position.instrumentId));
    return {position,reminder,target,marketLabel};
  });
  const selectedCard = cards.find(card=>card.position.id===selected?.id);
  const selectedReminder = selectedCard?.reminder;
  const editingRule = ruleForm && ruleForm!=='new' && 'mode' in ruleForm ? ruleForm : undefined;
  const requestedRule = ruleForm && ruleForm!=='new' && !('mode' in ruleForm) ? ruleForm : undefined;
  const holdingOverview = selected && <HoldingOverview position={selected} onEdit={trigger=>openHoldingEditor(selected,trigger)}
    onLedger={trigger=>openHoldingLedger(selected.id,trigger)}
    onProfitRule={() => setRuleForm({positionId:selected.id,initialProfitMetric:Number(selected.costValue)>0 ? 'profitPercent' : 'profit'})}/>;
  const holdingAction = selected && canRecordHolding(selected.instrument) && (selected.holdingSummary ? '成交记录'
    : selected.holdingEnabled===false ? '记录持仓' : selected.averageCostKnown===false ? '补填成本' : '编辑持仓');
  const ledgerPosition = dashboard.positions.find(position=>position.id===ledgerPositionId);
  const levelPosition = dashboard.positions.find(position=>position.id===levelPositionId);
  const priceDraftPosition = (requestedRule?.seed?.session || requestedRule?.fromPriceLevels || requestedRule?.priceOrigin)
    ? dashboard.positions.find(position=>position.id===requestedRule.positionId) : undefined;
  const chartTargetOpen = Boolean(chartKey && chartTargetKey===chartKey && rules.some(isChartPriceTarget));
  function chooseChartTarget(id:string) {
    if (chartAsset) setChartTargetChoices(previous=>previous[chartAsset]===id ? previous : {...previous,[chartAsset]:id});
  }
  function closeChartTargetPicker() {
    setChartTargetKey(null);
    requestAnimationFrame(()=>document.getElementById('chart-target-picker')?.focus({preventScroll:true}));
  }
  function closePriceLevels() {
    setLevelPositionId(null);
    setUpdatedLevels(null);
    if (requestedRule?.fromPriceLevels) setRuleForm(null);
    levelChoice.current=null;
    requestAnimationFrame(()=>(document.getElementById('chart-price-levels') ?? document.getElementById('chart-target-picker'))?.focus({preventScroll:true}));
  }
  function closeRuleDraft() {
    setRuleForm(null);
    if (requestedRule?.priceOrigin) restoreDialogOrigin(requestedRule.priceOrigin,'#chart-target-picker');
    const trigger=chartRuleTrigger.current;
    chartRuleTrigger.current=null;
    if (trigger) requestAnimationFrame(()=>{if(trigger.isConnected)trigger.focus({preventScroll:true});});
    if (requestedRule?.fromPriceLevels) requestAnimationFrame(()=>{
      const opener=levelChoice.current;
      (opener?.isConnected ? opener : document.getElementById('price-levels-manual'))?.focus({preventScroll:true});
    });
  }
  function openPriceDraft(positionId: string, trigger: HTMLButtonElement) {
    setRuleForm({positionId,priceOrigin:captureDialogOrigin(trigger)});
  }
  function openRuleDelivery(rule: Rule, trigger: HTMLButtonElement) {
    trigger.focus({preventScroll:true});
    ruleDeliveryTrigger.current=trigger;
    setRuleDelivery(rule);
  }
  function closeRuleDelivery() {
    const trigger=ruleDeliveryTrigger.current;
    ruleDeliveryTrigger.current=null;
    setRuleDelivery(null);
    requestAnimationFrame(()=>{if(trigger?.isConnected)trigger.focus({preventScroll:true});});
  }
  function applySavedChannel(channel: Channel) {
    dashboardRequest.current.invalidate();
    setDashboard(previous=>previous && previous.viewer?.id===dashboard?.viewer?.id ? {...previous,channels:[...previous.channels.filter(item=>item.id!==channel.id),channel]} : previous);
    void load();
  }
  function applySavedRule(saved: Rule, state?: RuleState) {
    dashboardRequest.current.invalidate();
    setDashboard(previous=>{
      if(!previous || previous.viewer?.id!==dashboard?.viewer?.id || !previous.positions.some(position=>position.id===saved.positionId))return previous;
      const current=previous.rules.find(rule=>rule.id===saved.id);
      if(current && current.version>saved.version)return previous;
      const rules=current ? previous.rules.map(rule=>rule.id===saved.id?saved:rule) : [...previous.rules,saved];
      const ruleStates=state ? [...(previous.ruleStates ?? []).filter(item=>item.id!==saved.id),state] : previous.ruleStates;
      return {...previous,rules,ruleStates};
    });
  }
  function saveRuleDelivery(saved: Rule) {
    applySavedRule(saved);
    closeRuleDelivery();
    notify('通知方式已保存。');
    void load();
  }
  function saveRule(saved: Rule) {
    applySavedRule(saved);
    if (saved.positionId===selected?.id && isChartPriceTarget(saved) && priceDraftPosition) chooseChartTarget(saved.id);
    if (requestedRule?.fromPriceLevels) {
      closePriceLevels();
      if (chartTargetOpen) closeChartTargetPicker();
    }
    if (requestedRule?.priceOrigin && chartTargetOpen) closeChartTargetPicker();
    if (chartTargetOpen && !isChartPriceTarget(saved) && !rules.some(rule=>rule.id!==saved.id && isChartPriceTarget(rule))) setChartTargetKey(null);
    void load();
    notify('提醒已保存。');
  }
  function showReminderView(view: 'rules'|'records', mode: 'inbox'|'issues' = 'inbox') {
    setReminderView(view);
    if (view==='records') setReminderRecordsMode(previous=>previous ?? mode);
  }
  function openEventDetail(event: EventRecord) {setEventDetail({event});}
  function openRuleTrigger(rule: Rule, trigger: HTMLButtonElement) {
    trigger.focus({preventScroll:true});
    setEventDetail({ruleId:rule.id,trigger,fromRules:Boolean(ruleListPosition || reminderView)});
  }
  function closeEventDetail() {
    const trigger = eventDetail && 'ruleId' in eventDetail ? eventDetail.trigger : null;
    setEventDetail(null);
    if (trigger) requestAnimationFrame(()=>{if(trigger.isConnected)trigger.focus({preventScroll:true});});
  }
  const eventBackLabel = eventDetail && 'ruleId' in eventDetail ? (eventDetail.fromRules?'返回提醒规则':chartTargetOpen?'返回目标价':'返回图表')
    : recordsOpen?.mode==='tests'?'返回测试历史':recordsOpen?.mode==='issues'?'返回待处理投递':reminderView?'返回触发记录':settingsOpen?'返回设置':undefined;
  const eventDetailProps = {
    dashboard, backLabel:eventBackLabel, onClose:closeEventDetail,
    onRefresh:()=>void load(), onChannelSaved:applySavedChannel, notify,
  };
  const reminderHasDetail = Boolean(ruleForm || ruleDelivery || replay || eventDetail || reportPreviewOpen);
  const ruleBackLabel = requestedRule?.seed?.session ? '返回图表' : requestedRule?.fromPriceLevels ? '返回参考价位'
    : ruleListPosition || reminderView ? '返回提醒规则' : chartTargetOpen ? '返回目标价' : undefined;
  const canBacktest = selected && (selected.instrument.type==='etf' || selected.instrument.type==='crypto');
  function toMarket(position:PositionView) {
    location.hash='asset-board';
    setPage('market');
    openAddedAsset(position);
  }
  const portfolios=Array.from(new Set([...dashboard.positions,...dashboard.fundHoldings??[]].map(row=>row.account)));
  const entryAccount=portfolios.includes(accountFilter)?accountFilter:portfolios.length===1?portfolios[0]:'我的账户';
  function manualHolding(button:HTMLButtonElement) {
    setImporting(null);
    setPositionForm({defaultAccount:entryAccount,origin:captureDialogOrigin(button)});
  }
  async function removeFund(id:string,version:number) {
    const item=dashboard?.fundHoldings?.find(fund=>fund.id===id);
    if(!item || !window.confirm('从「'+item.account+'」移除 '+item.name+'？只停止本应用追踪，不会赎回基金。'))return;
    try {
      await api('/fund-holdings/'+encodeURIComponent(id)+'?version='+version,{method:'DELETE'});
      await load(); notify('已移除基金。');
    } catch(e){notify((e as Error).message,true);}
  }
  const notices=<>{monitorIssue ? <div className="monitor-notice" role="status">
        <Radio size={18} aria-hidden="true"/><div><strong>{monitorIssue.label}</strong><p>{monitorIssue.message}</p></div>
        <button className="button" type="button" onClick={() => monitorIssue.kind === 'connection' ? void load() : setSettingsOpen('data')}>{monitorIssue.kind === 'connection' ? '重新连接' : '运行状态'}</button>
      </div> : <ErrorBox message={error} />}
      {deliveryNotice && <div className="monitor-notice monitor-notice--delivery" role="status">
        <Bell size={18} aria-hidden="true"/><div><strong>通知投递需检查</strong><p>{deliveryNotice}</p></div>
        <button className="button" type="button" onClick={() => setSettingsOpen('channels')}>通知渠道</button>
      </div>}</>;
  return <ChannelAccess.Provider value={{member: dashboard.viewer?.role === 'member', demo: dashboard.settings.demoMode, added: applySavedChannel}}>
    <div className={home?'app app--holdings':'app'}>
    <header className="app-header">
      <div className="app-brand"><span className="app-brand__mark" aria-hidden="true"><ChartNoAxesCombined size={19}/></span><h1>持仓观察</h1></div>
      {!dashboard.settings.demoMode && <nav className="app-views" aria-label="主要页面">
        <a href="#holdings" aria-current={home?'page':undefined}><Wallet size={17}/>持仓</a>
        <a href="#asset-board" aria-current={watching?'page':undefined}><ChartNoAxesCombined size={15}/>看盘</a>
        <a href="#discover" aria-current={discover?'page':undefined} onPointerEnter={()=>void loadDiscovery().catch(()=>{})}><Compass size={15}/>ETF 发现</a>
      </nav>}
      <div className="app-header__actions">
        {watching && selected && !dashboard.settings.demoMode && <button type="button" className="button button--ghost market-research-entry" data-chart-entry={Boolean(currentBars?.bars.length) || undefined} aria-label="新闻与问答" title="新闻与问答" aria-controls="asset-research" onClick={goToResearch}><Newspaper size={17} aria-hidden="true"/><span>新闻与问答</span><ChevronDown className="market-research-entry__direction" size={14} aria-hidden="true"/></button>}
        <button className="button button--ghost" id="global-reminders" aria-label={failures?`提醒，${failures} 条投递待处理`:'提醒'} onClick={event=>{event.currentTarget.focus({preventScroll:true});
          setToast(null);
          if(home && !failures && ((dashboard.fundHoldings?.length??0)>0 || dashboard.positions.some(hasOpenHolding)))setMovementOpen(true);
          else showReminderView(failures?'records':'rules','issues');}}><Bell size={17}/><span>提醒</span>{failures>0&&<span className="count count--danger" aria-hidden="true">{failures}</span>}</button>
        <button className="button button--icon button--ghost" aria-label="切换主题与外观" title="界面主题" aria-haspopup="dialog" onClick={event=>{event.currentTarget.focus({preventScroll:true});setThemeOpen(true);}}><Palette size={17}/></button>
        <button className="button button--icon button--ghost" aria-label="设置" title="设置" aria-haspopup="dialog" onPointerEnter={()=>void loadSettings().catch(()=>{})} onClick={event=>{event.currentTarget.focus({preventScroll:true});setSettingsOpen(home?'display':'channels');}}><Settings2 size={18}/></button>
      </div>
    </header>
    {dashboard.previewDay&&<div className="market-preview-badge" role="status">本机预览 · {dashboard.previewDay} 收盘 · 独立数据，不会发信</div>}
    {home && !dashboard.settings.demoMode
      ? <PortfolioHome key={dashboard.viewer?.id??'owner'} dashboard={dashboard} notices={notices} notify={notify}
          movementOpen={movementOpen} setMovementOpen={setMovementOpen}
          onReload={()=>void load()} onMovementSaved={movement=>{
            dashboardRequest.current.invalidate();
            setDashboard(prev=>prev && prev.viewer?.id===dashboard.viewer?.id?{...prev,movement}:prev);
          }}
          onReminderRules={(records)=>showReminderView(records?'records':'rules',failures?'issues':'inbox')}
          account={accountFilter} onAccount={setAccountFilter} currency={currencyFilter} onCurrency={setCurrencyFilter}
          onImport={(id,toTrade)=>{setToast(null);setImporting({id,toTrade});}} onRemoveFund={removeFund} onManual={manualHolding}
          onEdit={(row,button)=>row.holdingSummary ? openHoldingLedger(row.id,button) : openHoldingEditor(row,button)}
          onRules={row=>setRuleListPositionId(row.id)} onChart={toMarket}
          quoteStatus={row=>cardQuoteStatus(row.quote?.quality,marketHealthById.get(row.instrumentId),quotePause(row),pendingFirstQuotes.has(row.instrumentId))}/>
      : discover && !dashboard.settings.demoMode
      ? <DeferredPanelBoundary><Suspense fallback={<Loading text="正在打开发现…"/>}><Discovery key={dashboard.viewer?.id ?? 'owner'} dashboard={dashboard}
        onAdded={savePosition} onOpen={toMarket}
        onChannelSaved={applySavedChannel} onChannels={()=>setSettingsOpen('channels')}/></Suspense></DeferredPanelBoundary>
      : <main className={"workspace"+(selected&&!dashboard.settings.demoMode?" workspace--market":"")}>
      {notices}
      {dashboard.settings.demoMode ? <ErrorBox message="当前服务仍处于演示模式。请在服务器切换到正式数据后使用。" /> : <>
        <section className="asset-board" id="asset-board" aria-label="关注的资产"><div className="section-toolbar"><div className="workspace-heading"><h2>我的关注</h2>
          {selected && <CompactAssetFilters positions={watchlist} value={category} onChange={setCategory} label="主页资产分类" />}
          {watchlist.length>1 && <button type="button" className="button button--icon button--ghost asset-find" aria-label="查找关注" title="查找关注" aria-haspopup="dialog" onClick={event=>{event.currentTarget.focus({preventScroll:true});setFinderOrigin('watchlist');}}><Search size={17}/></button>}</div><AssetFilters positions={watchlist} value={category} onChange={setCategory} label="主页资产分类" /><div className="section-toolbar__actions">
          {!selected&&<button className="button button--ghost" id="standalone-news-launch" aria-haspopup="dialog" onClick={event=>setStandaloneNews({trigger:event.currentTarget})}><Newspaper size={16}/>新闻档案</button>}
          {(rail.back || rail.forward) && <div className="asset-rail-controls" role="group" aria-label="横向浏览关注卡片"><button className="button button--icon button--ghost" aria-label="向左浏览卡片" disabled={!rail.back} onClick={()=>moveCardRail(-1)}><ChevronLeft size={17}/></button><button className="button button--icon button--ghost" aria-label="向右浏览卡片" disabled={!rail.forward} onClick={()=>moveCardRail(1)}><ChevronRight size={17}/></button></div>}
          <button className="button button--ghost" aria-label="刷新行情" disabled={busy === 'poll'} onClick={() => void refreshQuotes()}><RefreshCw className={busy === 'poll' ? 'spin' : ''} size={16} /><span>刷新行情</span></button><button className="button button--ghost" aria-label="管理卡片" disabled={!dashboard.positions.length} onClick={event=>openBoardManager(event.currentTarget)}><LayoutGrid size={16} /><span>管理卡片</span></button><button className="button button--primary" aria-label="添加资产" data-add-asset onPointerEnter={()=>void loadPositionForm().catch(()=>{})} onClick={event=>openPositionEditor(event.currentTarget)}><Plus size={17} /><span>添加资产</span></button></div></div>
          {cards.length ? <><div key={category} id="watchlist-cards" className="asset-board__grid" style={{'--cards-visible':Math.min(cards.length,6)} as CSSProperties} ref={boardGrid} onScroll={updateRail}>{cards.map(card => <AssetCard key={card.position.id} {...card} selected={card.position.id === currentId} trend={dashboard.trends?.[card.position.instrumentId]} onSelect={() => selectAsset(card.position.id)} />)}</div>
          </> : <Empty title={boardIds.length ? '这个分类暂无显示的资产' : dashboard.positions.length ? '所有卡片已隐藏' : '还没有关注的资产'} detail={dashboard.positions.length ? '在管理卡片中恢复显示，后台提醒仍然运行。' : '先按回撤、成交额和费率找 ETF，也可以直接搜索股票、基金或数字资产。'} action={dashboard.positions.length
            ? <button className="button" onClick={event=>boardIds.length ? setCategory('all') : openBoardManager(event.currentTarget)}><LayoutGrid size={17}/>{boardIds.length?'查看全部':'管理卡片'}</button>
            : <div className="empty-board-actions"><a className="button button--primary" href="#discover"><Compass size={17}/>从 ETF 发现开始</a>
              <button className="button" onClick={event=>openPositionEditor(event.currentTarget)}><Search size={17}/>按名称或代码添加</button></div>} />}
        </section>
        {selected && <section className="asset-workspace" id="asset-detail" ref={market.pane} data-market-page={market.page} tabIndex={-1} aria-label={`${selected.instrument.name}行情与研究`}>
          <div className="asset-market-reading">
          <div className="asset-analysis asset-market-chart panel" key={selected.id} ref={readingChart}>
          <header className="asset-workspace__header">
            <div className="asset-workspace__identity">
              <button type="button" className="button button--icon button--ghost asset-board-return" aria-label="返回关注卡片" title="返回关注卡片" onClick={()=>returnToWatchlist(selected.id)}><ChevronUp size={17}/></button>
              <h2 title={market.page==='chart' ? selected.instrument.name : undefined}>{market.page==='research' && watchlist.length>1 ?
                <button type="button" ref={researchAssetControl} className="asset-market-switch"
                  aria-label={`切换关注标的，当前 ${selected.instrument.name}`} title="切换关注标的" aria-haspopup="dialog" onClick={openResearchFinder}>
                  <span>{selected.instrument.name}</span><ArrowLeftRight size={14} aria-hidden="true"/>
                </button> : selected.instrument.name}</h2><span>{selected.instrument.symbol}</span>
            </div>
            <div className="asset-workspace__quote">
              <strong>{formatPrice(selected.quote?.price)}<small>{selected.instrument.currency}</small></strong>
              {selected.quote?.changePercent != null && <span className={colorClass(selected.quote.changePercent)}>{signed(selected.quote.changePercent)}%<small>{selected.instrument.market === 'crypto' ? '24 小时' : '较前收'}</small></span>}
              {selected.quote && <div className="asset-workspace__quote-time">
                <time dateTime={selected.quote.asOf}>报价 {dateTime(selected.quote.asOf)}</time>
                {selected.quote.quality === 'stale' && <span className={selectedQuotePause ? undefined : 'quote-time__warning'} data-quote-status>{selectedQuotePause ?? '待更新'}</span>}
              </div>}
            </div>
            <div className="asset-workspace__actions">
              {market.page==='chart' && interval==='1d' && Boolean(currentBars?.bars.length) &&
                <DailyIndicators key={chartAsset} position={selected} chartSession={lastChartSession}/>}
              <button type="button" className="button button--ghost asset-market-overview" aria-label="返回大图" onClick={()=>returnToWatchlist(selected.id)}><ChevronUp size={16} aria-hidden="true"/>大图</button>
              <button className="button asset-workspace__reminders" aria-haspopup="dialog" onPointerEnter={()=>void loadRuleForm().catch(()=>{})} aria-label={selectedReminder ? `提醒 ${rules.length} 条 · ${selectedReminder.description}` : '设置提醒'} onClick={event=>{
                event.currentTarget.focus({preventScroll:true});
                if (rules.length) setRuleListPositionId(selected.id);
                else setRuleForm({positionId:selected.id});
              }}>
                <Bell size={16} aria-hidden="true" /><span>{selectedReminder?.label ?? '设提醒'}</span>
              </button>
              {holdingAction ? <button type="button" className="button asset-workspace__holding" aria-label={holdingAction} title={holdingAction}
                data-holding-entry aria-haspopup="dialog" onPointerEnter={()=>void loadPositionForm().catch(()=>{})}
                onClick={event=>{
                  if (selected.holdingSummary) openHoldingLedger(selected.id,event.currentTarget);
                  else openHoldingEditor(selected,event.currentTarget);
                }}><Banknote size={17} aria-hidden="true"/><span>{holdingAction}</span></button>
                : <button className="button button--icon" aria-label={`编辑 ${selected.instrument.name}`} onClick={event=>openPositionEditor(event.currentTarget,selected)}><Pencil size={17} /></button>}
            </div>
          </header>
          {!selected.quote && pendingFirstQuotes.has(selected.instrumentId) && <p className="notice">正在读取首笔报价。保存已完成，价格会自动更新。</p>}
          {sourceError && <ErrorBox message={marketHealth?.status==='history_error' ? `日线更新失败，技术指标提醒等待日线；价格提醒继续检查有效报价。
${sourceError}` : `行情更新失败，提醒等待有效报价。
${sourceError}`} />}
          {marketHealth?.status === 'older_quote' && <p className="notice">数据源返回了较旧的报价，保留上次有效报价；提醒等待有效行情。</p>}
            <div className="asset-workspace__chart" data-chart-preview={previewing || undefined}>
            {!currentBars && chartPeriodControls && <div className="market-chart__toolbar">{chartPeriodControls}</div>}
            {savedChartStatus && <p className="form-note chart-update" role="status">{savedChartStatus}</p>}
            {waitingForClose && lastChartSession && !chartError && <p className="market-chart__coverage" role="status">暂无今日收盘日线，当前显示至 {lastChartSession}。</p>}
            {chartError && <div className="chart-error"><ErrorBox message={chartError} /><button className="button" onClick={() => setChartRevision(value => value + 1)}><RefreshCw size={16} />重试图表</button></div>}
            {currentBars ? <><PriceTargets key={chartKey} workspacePage={market.page}
              study={dashboard.settings.demoMode||previewing||interval!=='1d'?undefined:{path:'/positions/'+encodeURIComponent(selected.id),fund:selected.instrument.type==='etf'&&selected.instrument.market==='cn'}}
              captionAction={market.page==='chart' && <button type="button" className="button market-chart__page-turn" aria-controls="asset-research" onClick={goToResearch}>新闻与问答<ChevronDown size={16} aria-hidden="true"/></button>}
              partial={previewing} initialView={chartKey ? chartViews.current.get(chartKey) : undefined} onViewChange={rememberChartView} rules={rules} states={dashboard.ruleStates || []} budget={dashboard.alertBudgets?.[selected.id]} quote={selected.quote} market={ruleMarket(selected)} currency={selected.instrument.currency} channels={dashboard.channels} channelTests={dashboard.channelTests} selectedTargetId={chartAsset?chartTargetChoices[chartAsset]:undefined} preferredTargetId={selectedCard?.target?.rule.id}
              picker={{host:chartTargetHost,open:chartTargetOpen,suspended:Boolean(ruleForm || ruleDelivery || eventDetail || levelPosition),onOpen:()=>setChartTargetKey(chartKey),onClose:closeChartTargetPicker}}
              onSelectTarget={chooseChartTarget} busy={busy} onRearm={rearmRule} onEnable={(rule,onError)=>toggleRule(rule,true,onError)}
              onEdit={setRuleForm} onDelivery={openRuleDelivery} onOpenTrigger={openRuleTrigger} onAddTarget={trigger=>openPriceDraft(selected.id,trigger)}
              onOpenPriceLevels={!dashboard.settings.demoMode && hasPriceLevels(selected.instrument)?()=>{void loadRuleForm().catch(()=>{});setLevelPositionId(selected.id);}:undefined} onAlertFromClose={(close, session, trigger) => {
              const seed = priceAlertFromClose(close, selected.quote);
              if (seed) {
                chartRuleTrigger.current=trigger;
                trigger.focus({preventScroll:true});
                setRuleForm({ positionId: selected.id, seed: {...seed, session} });
              }
              else notify('这个收盘价超出提醒阈值的范围。', true);
            }} toolbarLeading={chartPeriodControls} loadOlder={!previewing && interval === '1d' && supportsExtendedDailyHistory(selected.instrument)
              ? (before, signal) => api<{ bars: Bar[]; exhausted: boolean }>(`/positions/${encodeURIComponent(selected.id)}/bars/older?before=${encodeURIComponent(before)}`, { signal })
              : undefined} bars={currentBars.bars} intraday={interval!=='1d'} label="" />{!savedChartStatus && (chartLoading || (previewing && !chartError)) && <div className="chart-update" role="status">{previewing ? '正在读取完整日线…' : '正在更新图表…'}</div>}</> : !chartError && <Loading text="正在读取图表…" />}
          </div>
          </div>
          <section className="asset-research" id="asset-research" aria-labelledby="asset-research-heading"
            onFocus={event=>{if(event.target instanceof HTMLElement && event.target.matches(':focus-visible'))keepResearchTargetVisible(event.target);}}>
            <header className="asset-research__heading">
              <h2 id="asset-research-heading" tabIndex={-1}>新闻与问答</h2>
              {dashboard.settings.ai.enabled && <button type="button" className="text-button asset-research__jump" onClick={()=>{
                const field = document.getElementById('asset-research-question');
                field?.focus({preventScroll:true});
                field?.scrollIntoView({block:'center',behavior:'instant'});
              }}><Sparkles size={15} aria-hidden="true"/>去提问</button>}
              <button type="button" className="text-button" onClick={()=>returnToWatchlist(selected.id)}><ChevronUp size={16}/>返回大图</button>
            </header>
              <AssetResearchDesk key={`${dashboard.viewer?.id ?? 'owner'}:${researchKey}`} sessions={researchSessions}
                active={market.page==='research'} chartReady={Boolean(currentBars?.bars.length) && !previewing}
                positionId={selected.id} instrumentId={selected.instrumentId} name={selected.instrument.name}
                newsEnabled={dashboard.settings.news.enabled} newsRevision={(dashboard.health.news as {lastRunAt?:string|null}|undefined)?.lastRunAt}
                aiEnabled={dashboard.settings.ai.enabled} searchEnabled={Boolean((dashboard.health.news as {fullText?:{configured?:boolean}}|undefined)?.fullText?.configured) || (dashboard.settings.ai.protocol==='openai' && dashboard.settings.ai.baseUrl.replace(/\/+$/, '')==='https://aiping.cn/api/v1')}
                studyBars={market.page==='research' && interval==='1d' && !previewing && !dashboard.settings.demoMode ? currentBars?.bars : undefined}
                dailySelection={pinnedTime ? {time:pinnedTime,date:pinnedBar ? barDate(pinnedBar) : undefined} : undefined}
                focusFromNews={standaloneNews?.parked && standaloneNews.positionId===selected.id ? standaloneNews.returnTrigger??true : undefined}
                onSettings={()=>setSettingsOpen('ai')} onOpenNews={(trigger,articleId,backLabel,resumeReading,evidence,preview)=>{
                  trigger.focus({preventScroll:true});
                  if (standaloneNews?.parked && standaloneNews.positionId===selected.id &&
                    ((resumeReading && standaloneNews.resumeArticleId===articleId) || (!articleId && !standaloneNews.articleId))) {
                    setStandaloneNews({...standaloneNews,parked:false,returnTrigger:resumeReading ? trigger : undefined,
                      backLabel:standaloneNews.articleId ? backLabel : standaloneNews.backLabel});
                  } else {
                    setStandaloneNews({trigger,articleId,backLabel,evidence,preview,instrument:selected.instrument,positionId:selected.id,launchId:++newsLaunchId.current,
                      citationIndex:trigger.dataset.researchReference ? matchingResearchCitations(trigger).indexOf(trigger) : undefined});
                  }
                }}/>
          </section>
          </div>
          <section className="asset-analysis asset-market-tools panel" aria-label="持仓与行情工具">
            <AssetMetrics trend={dashboard.trends?.[selected.instrumentId]} currency={selected.instrument.currency}/>
            {holdingOverview}
          <div className="asset-analysis__tools">
            {holdingAction && <button type="button" className="text-button" aria-haspopup="dialog"
              onClick={event=>openPositionEditor(event.currentTarget,selected)}><Pencil size={15} aria-hidden="true"/>编辑资产资料</button>}
            {dashboard.settings.ai.enabled && <button className="text-button" onClick={()=>setAnalysis(selected)}><Sparkles size={15}/>行情分析报告</button>}
            {!dashboard.settings.demoMode && <button className="text-button" aria-label="企业研究" onClick={() => setResearchOpen(selected.instrument.market === 'us' && selected.instrument.type === 'stock' ? selected.instrument.priceId : '')}><Search size={15}/>企业研究</button>}
            {canBacktest && <button className="text-button" onClick={() => setStrategyOpen({id:selected.id})}><FlaskConical size={15}/>回测此标的</button>}
          </div>
          {selected.thesis && <details className="asset-note"><summary>观察理由</summary><p>{selected.thesis}</p></details>}
          </section>
        </section>}
      </>}
    </main>}
    <div ref={chartTargetHost}/>
    <DeferredPanelBoundary><Suspense fallback={<div className="workspace-opening" role="status"><LoaderCircle className="spin" size={16}/>正在打开…</div>}>
    {standaloneNews&&<NewsDialog key={standaloneNews.launchId} dashboard={dashboard} instrumentId={standaloneNews.instrument?.id} instrumentName={standaloneNews.instrument?.name} articleId={standaloneNews.articleId} backLabel={standaloneNews.backLabel} evidence={standaloneNews.evidence} preview={standaloneNews.preview} notify={notify} onSettings={setSettingsOpen}
      parked={standaloneNews.parked}
      attachedIds={selected && standaloneNews.positionId===selected.id ? researchArticles.map(item=>item.id) : []}
      onToggleArticle={selected && standaloneNews.positionId===selected.id ? article=>researchSessions.toggleArticle(researchKey,article) : undefined}
      onGoToResearch={selected && standaloneNews.positionId===selected.id ? articleId=>setStandaloneNews({...standaloneNews,parked:true,resumeArticleId:articleId,
        returnTrigger:articleId===standaloneNews.resumeArticleId ? standaloneNews.returnTrigger : undefined}) : undefined}
      onReturnToQuestion={!standaloneNews.articleId && standaloneNews.returnTrigger
        ? ()=>setStandaloneNews({...standaloneNews,parked:true}) : undefined}
      onCloseArchive={restoreFocus=>{
      setStandaloneNews(null);
      if(restoreFocus)requestAnimationFrame(()=>{
        const trigger=standaloneNews.returnTrigger ?? standaloneNews.trigger;
        const replacement=standaloneNews.citationIndex!==undefined && !trigger.isConnected
          ? matchingResearchCitations(trigger)[standaloneNews.citationIndex] : undefined;
        const question=!trigger.isConnected && standaloneNews.backLabel==='返回问答'
          ? document.querySelector<HTMLElement>('#asset-research .research-qa') : null;
        const questionFallback=question?.querySelector<HTMLElement>('.research-attachment > summary') ?? question;
        const target=replacement??(trigger.isConnected ? trigger : questionFallback ?? document.getElementById('asset-research-heading'));
        target?.focus({preventScroll:true});
        if(questionFallback)questionFallback.scrollIntoView({block:'start',behavior:'instant'});
        else if(target)keepResearchTargetVisible(target);
      });
    }}/>}
    {finderOrigin && <AssetNavigator selectedId={currentId} watchlist={watchlist} fromResearch={finderOrigin==='research'} onPick={pickAsset} onClose={closeFinder} />}
    {boardOpen && <BoardManager positions={dashboard.positions} board={dashboard.board} initialCategory={category} assetNotice={boardAssetNotice} suspended={Boolean(positionForm)} onClose={() => setBoardOpen(false)} onSaved={applySavedBoard} onRefresh={load} onEdit={position => setPositionForm({position})} onAdd={() => setPositionForm({})} onDelete={position => void removePosition(position)} />}
    {researchOpen !== null && <CompanyResearch initialSymbol={researchOpen} onClose={() => setResearchOpen(null)} />}
    {ruleListPosition && <Modal title={`${ruleListPosition.instrument.name} · 提醒规则`} onClose={()=>setRuleListPositionId(null)} suspended={Boolean(ruleForm || ruleDelivery || replay || eventDetail)} wide>
      <div className="asset-rules__toolbar"><button className="button button--primary" onClick={() => setRuleForm({positionId:ruleListPosition.id})}><Plus size={16} />新增提醒</button></div>
      {listedRules.length ? <RuleList embedded channels={dashboard.channels} channelTests={dashboard.channelTests} key={`rules:${ruleListPosition.id}`} rules={listedRules} budget={dashboard.alertBudgets?.[ruleListPosition.id]} states={dashboard.ruleStates || []} quoteQuality={ruleListPosition.quote?.quality ?? null} market={ruleMarket(ruleListPosition)} currency={ruleListPosition.instrument.currency} busy={busy} onToggle={(rule, enabled) => void toggleRule(rule, enabled)} onReplay={rule => void runReplay(rule)} onEdit={setRuleForm} onDelivery={openRuleDelivery} onOpenTrigger={openRuleTrigger} onDelete={rule => void removeRule(rule)} onRearm={rearmRule} /> : <Empty title="这个资产还没有提醒" />}
    </Modal>}
    {ruleDelivery && <RuleDeliveryEditor key={ruleDelivery.id} rule={ruleDelivery} state={ruleStates.get(ruleDelivery.id)}
      dashboard={dashboard} backLabel={ruleListPosition || reminderView ? '返回提醒规则' : chartTargetOpen ? '返回目标价' : undefined}
      onClose={closeRuleDelivery} onSaved={saveRuleDelivery} onChannelSaved={applySavedChannel} onRead={load}/>}
    {importing && home && <DeferredPanelBoundary><Suspense fallback={<div className="workspace-opening" role="status">正在打开录入…</div>}>
      <ImportHoldings key={dashboard.viewer?.id??'owner'} dashboard={dashboard} id={importing.id} account={entryAccount}
        onTrade={importing.toTrade}
        onManual={manualHolding} onClose={()=>setImporting(null)} onSaved={(receipt,account,currency)=>{
          setImporting(null);setAccountFilter(account);setCurrencyFilter(currency);
          notify('已保存 '+(receipt.added+receipt.changed)+' 笔持仓。');
          void load();
        }}/>
    </Suspense></DeferredPanelBoundary>}
    {positionForm && <Suspense fallback={<div className="workspace-opening" role="status"><LoaderCircle className="spin" size={16}/>正在打开资产…</div>}><PositionForm defaultAccount={positionForm.defaultAccount} position={positionForm.position} holdingEditor={positionForm.holdingEditor}
      backLabel={boardOpen?'返回管理卡片':undefined}
      restoreFocus={!positionForm.origin}
      suspended={Boolean(ledgerPosition)}
      onRecordTrade={positionForm.holdingEditor && positionForm.position?.holdingEnabled===false ? trigger=>openHoldingLedger(positionForm.position!.id,trigger) : undefined}
      valuationQuote={dashboard.positions.find(position=>position.id===positionForm.position?.id)?.quote}
      onClose={closePositionForm} onSaved={savePosition} /></Suspense>}
    {ledgerPosition && <HoldingLedger key={ledgerPosition.id} position={ledgerPosition}
      backLabel={positionForm?'返回持仓录入':undefined}
      onSaved={saved=>{applySavedPosition(saved);if(positionForm?.position?.id===saved.id)setPositionForm(null);}}
      onManual={()=>{
        const origin = positionForm?.origin ?? ledgerOrigin.current ?? undefined;
        ledgerOrigin.current = null;
        setLedgerPositionId(null);setPositionForm({position:ledgerPosition,holdingEditor:true,origin});
      }}
      onClose={closeHoldingLedger}/>}
    {themeOpen && <Modal title="界面主题" variant="center" className="modal--theme" onClose={()=>setThemeOpen(false)}><ThemePicker theme={theme} onChoose={chooseTheme}/></Modal>}
    {settingsOpen && <Settings initialTab={settingsOpen} dashboard={dashboard} onClose={()=>setSettingsOpen(null)} suspended={Boolean(recordsOpen || eventDetail)} onSignOut={authenticationEnabled?()=>void signOut():undefined} onOpenDeliveryIssues={channelId=>setRecordsOpen({mode:'issues',channelId})} onOpenConnectionTests={() => setRecordsOpen({mode:'tests'})} onOpenTestEvent={openEventDetail} onSaved={applySavedSettings} notify={notify} />}
    {recordsOpen && <NotificationCenter dashboard={dashboard} initialMode={recordsOpen.mode} channelId={recordsOpen.channelId}
      detailOpen={Boolean(eventDetail)} onClose={()=>setRecordsOpen(null)} onOpenEvent={openEventDetail} />}
    {strategyOpen && <StrategyBacktest positions={dashboard.positions} initialId={strategyOpen.id} onClose={() => setStrategyOpen(null)} />}
    {reminderView && <Modal title="提醒" onClose={()=>{setReminderView(null);setReminderRecordsMode(null);}} suspended={reminderHasDetail || !!settingsOpen}
      wide variant="center" className="rule-inventory notification-center modal--reminders">
      <div className="nc-reminder-nav">
      <div className="reminder-tabs" role="tablist" aria-label="提醒导航" onKeyDown={event=>{
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key==='Home' ? 'rules' : event.key==='End' ? 'records' : reminderView==='rules'?'records':'rules';
        showReminderView(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`#reminders-tab-${next}`)?.focus();
      }}>
        {(['rules','records'] as const).map(view=><button key={view} className="button" id={`reminders-tab-${view}`} role="tab"
          aria-selected={reminderView===view} tabIndex={reminderView===view?0:-1}
          aria-controls={`reminders-panel-${view}`} onClick={()=>showReminderView(view)}>
          {view==='rules'?'提醒规则':'触发记录'}{view==='records' && failures>0&&<span className="count count--danger">{failures}</span>}
        </button>)}
      </div>
      <button type="button" className="text-button" onClick={e=>{e.currentTarget.focus({preventScroll:true});setSettingsOpen('channels');}}>通知渠道</button>
      </div>
      <div role="tabpanel" aria-labelledby="reminders-tab-rules" id="reminders-panel-rules" hidden={reminderView!=='rules'}>
        <RuleInventory dashboard={dashboard} marketFor={ruleMarket} busy={busy} onNew={() => setRuleForm('new')} onToggle={(rule, enabled) => void toggleRule(rule, enabled)} onReplay={rule => void runReplay(rule)} onEdit={setRuleForm} onDelivery={openRuleDelivery} onOpenTrigger={openRuleTrigger} onDelete={rule => void removeRule(rule)} onRearm={rearmRule} />
      </div>
      <div role="tabpanel" aria-labelledby="reminders-tab-records" id="reminders-panel-records" hidden={reminderView!=='records'}>
        <Suspense fallback={<Loading text="正在打开记录…"/>}>
          {reminderRecordsMode && <NotificationCenter dashboard={dashboard} initialMode={reminderRecordsMode} detailOpen={reminderView!=='records' || reminderHasDetail}
            onOpenReport={()=>setReportPreviewOpen(true)} onOpenEvent={openEventDetail}/>}
        </Suspense>
      </div>
    </Modal>}
    {reportPreviewOpen && <ReportPreview dashboard={dashboard} busy={busy==='report'} onClose={()=>setReportPreviewOpen(false)}
      onReport={async period=>(await action('report', '/reports/generate', { period }, '报告已生成。'))!==undefined}/>}
    {levelPosition && <PriceLevels key={levelPosition.id} position={levelPosition} rules={rulesByPosition.get(levelPosition.id) ?? []} states={ruleStates} budget={dashboard.alertBudgets?.[levelPosition.id]} market={ruleMarket(levelPosition)} updated={updatedLevels?.positionId===levelPosition.id?updatedLevels.result:undefined} suspended={Boolean(ruleForm)} backLabel={chartTargetOpen?'返回目标价':undefined} onClose={closePriceLevels} onChoose={(candidate,comparison,button)=>{
      levelChoice.current=button;
      setRuleForm({positionId:levelPosition.id,fromPriceLevels:true,seed:{threshold:candidate.price,operator:candidate.operator,candidate,comparison}});
    }} onManual={button=>{
      levelChoice.current=button;
      setRuleForm({positionId:levelPosition.id,fromPriceLevels:true});
    }}/>}
    <Suspense fallback={<div className="workspace-opening" role="status"><LoaderCircle className="spin" size={16}/>正在打开提醒…</div>}>
    {ruleForm && <RuleForm channelTests={dashboard.channelTests} budgets={dashboard.alertBudgets} rule={editingRule} state={dashboard.ruleStates?.find(state => state.id===editingRule?.id)} seed={requestedRule?.seed} initialProfitMetric={requestedRule?.initialProfitMetric} positionId={requestedRule?.positionId ?? currentId ?? undefined} positions={dashboard.positions} channels={dashboard.channels} backLabel={ruleBackLabel}
      priceRules={priceDraftPosition ? {rules:rulesByPosition.get(priceDraftPosition.id) ?? [],states:ruleStates,market:ruleMarket(priceDraftPosition)} : undefined}
      manualPrice={requestedRule?.fromPriceLevels && !requestedRule.seed} directPrice={Boolean(requestedRule?.priceOrigin)}
      onReferenceRefreshed={levelPosition?result=>setUpdatedLevels({positionId:levelPosition.id,result}):undefined}
      onChannelSaved={applySavedChannel} onClose={closeRuleDraft} onSaved={saveRule} />}
    </Suspense>
    {eventDetail && ('event' in eventDetail
      ? <EventDetail key={eventDetail.event.id} eventDetail={eventDetail.event} {...eventDetailProps} />
      : <RuleTriggerDetail key={eventDetail.ruleId} ruleId={eventDetail.ruleId} {...eventDetailProps} />)}
    {replay && <ReplayModal rule={replay.rule} result={replay.result} backLabel="返回提醒规则" canExtend={dashboard.positions.some(position =>
      position.id === replay.rule.positionId && supportsExtendedDailyHistory(position.instrument)
    )} onClose={() => setReplay(null)} />}
    {analysis && analysis.id === currentId && <ChartAnalysis key={analysis.id} position={analysis} onClose={()=>setAnalysis(null)}/>}
    </Suspense></DeferredPanelBoundary>
    {toast && <div className={`toast${toast.error?' toast--error':''}${toast.assetId?' toast--asset':''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <Bell size={18} /> : <Check size={18} />}<span>{toast.message}</span>{addedAsset && <button type="button" className="button button--ghost toast__action" onClick={()=>toMarket(addedAsset)}>查看图表</button>}<button className="button button--icon" aria-label="关闭提示" onClick={() => setToast(null)}><X size={16} /></button></div>}
  </div></ChannelAccess.Provider>;
}
