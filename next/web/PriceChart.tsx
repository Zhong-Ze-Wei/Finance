import { lazy, Suspense, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Span,IntervalTarget } from '../shared/interval.ts';
import { ScanLine,ArrowRightToLine, BellPlus, ChartCandlestick, ChartNoAxesCombined, Check, History, LoaderCircle, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { Bar } from '../shared/contracts.ts';
import { colorClass, formatPrice, signed } from './api.ts';
import { workspacePreference } from './workspace-session.ts';
import { barDate, chartBars, chartCloseChange, chartCoverageNote, chartRangeWindow, limitChartBars, pannedChartBars, selectedBarIndex, stepChartSelection } from './chart-data.ts';
import { targetPlacement } from './price-target.ts';
import { track } from './usage.ts';
import { TimeNavigator } from './TimeNavigator.tsx';
import { periodKey,rollBars,resolvePeriod,timeTicks,type Resolution } from './chart-data.ts';
import { Modal } from './Modal.tsx';

const IntervalDesk=lazy(()=>import('./IntervalDesk.tsx'));
const dailyRanges = [[30, '1个月'], [90, '3个月'], [180, '6个月'], [365, '1年'], [1096, '3年'], [1826, '5年'], [3652, '10年'], [0, '全部']] as const;
const intradayRanges = [[1, '1天'], [7, '1周'], [0, '全部']] as const;

type EarlierBars = { bars: Bar[]; exhausted: boolean };
type ChartWindow = { endTime: string } & ({count:number; period?:Exclude<Resolution,'auto'>} | {days:number;custom?:boolean});
export type ChartView = { range: number; viewport: ChartWindow | null; activeTime: string | null; pinned: boolean; resolution?:Resolution; earlier: EarlierBars };
type Pan = {
  selectFrom?:number; secondTap?:boolean; pointerId: number; startX: number; touchStartY?: number; startEnd: number; firstEnd: number;
  barsPerPixel: number; bars: Bar[]; direction?: 'horizontal' | 'vertical'; canPan: boolean;
};

function trackPanDirection(pan: Pan, x: number, y: number) {
  if (pan.direction) return;
  const horizontal = Math.abs(x - pan.startX);
  const vertical = pan.touchStartY === undefined ? 0 : Math.abs(y - pan.touchStartY);
  if (Math.max(horizontal, vertical) > 6) pan.direction = vertical > horizontal ? 'vertical' : 'horizontal';
}

function readPreference(key: string) {
  try { return localStorage.getItem(workspacePreference(key)); } catch { return null; }
}

function writePreference(key: string, value: string) {
  try { localStorage.setItem(workspacePreference(key), value); } catch { /* Chart controls still work without storage. */ }
}

type WorkspacePage = 'chart'|'research';

function availableHeight(workspace: boolean, compact: boolean, page?: WorkspacePage, plotTop?: number) {
  const {innerWidth: width, innerHeight: height} = window;
  if (page==='research') {
    if (width <= 640 && height <= 560) return 104;
    if (width>=1180 && height>=700) return Math.min(194, Math.round(height*.18));
    return Math.round(Math.min(232,Math.max(112,height*(width<640 ? .17 : .22))));
  }
  if (page==='chart') {
    const shortPhone = width <= 640 && height <= 560;
    const desktopPageLink = width >= 1180 && height >= 700;
    const reserve = desktopPageLink ? 45 : shortPhone ? 4 : width > 640 && height < 650 ? 8 : 28;
    const remaining = height - (plotTop ?? (width<640 ? 465 : 410)) - reserve - (height>600?42:0);
    const minimum = height < 650 ? 136 : width <= 640 ? 145 : 220;
    return Math.round(Math.min(width <= 640 ? 448 : 780, Math.max(minimum, remaining)));
  }
  if (compact) return width<=640 ? (height<=560 ? 132 : 205) : 220;
  if (width<640) return 280;
  return Math.round(workspace && height <= 760 ? Math.max(204, height * .36) : Math.min(480, Math.max(300, height * .40)));
}

export default function PriceChart({ study,bars, intraday=false, closeOnly=false, rememberView=false, showAllInitially=false, triggerTimes, focusRequest, loadOlder, target, onAlertFromClose, showLatestAlert=true, toolbarLeading, toolbarAction, captionAction, initialView, onViewChange, label = '日线 · 未复权', partial=false, compact=false, workspacePage, initialMode='line', rangeControls=true, contextBoundary, showRangeChange=true }: { study?:IntervalTarget; bars: Bar[]; intraday?:boolean; closeOnly?:boolean; rememberView?:boolean; showAllInitially?:boolean; triggerTimes?: ReadonlySet<string>; focusRequest?: { time: string }; loadOlder?: (before: string, signal: AbortSignal) => Promise<EarlierBars>; target?: { value: number; label: string; status?: string; paused: boolean }; onAlertFromClose?: (close: string, session: string, trigger: HTMLButtonElement) => void; showLatestAlert?:boolean; toolbarLeading?:ReactNode; toolbarAction?:ReactNode; captionAction?:ReactNode; initialView?: ChartView; onViewChange?: (view: ChartView) => void; label?: string; partial?: boolean; compact?: boolean; workspacePage?: WorkspacePage; initialMode?:'line'|'candle'; rangeControls?:boolean; contextBoundary?: {nextClose:string;description:string}; showRangeChange?:boolean }) {
  const ranges = intraday ? intradayRanges : dailyRanges;
  const rangeKey = intraday ? 'finance-chart-intraday-range' : 'finance-chart-daily-range';
  const [range, setRange] = useState<number>(() => {
    if (initialView && ranges.some(([value]) => value === initialView.range)) return initialView.range;
    const saved = rememberView ? readPreference(rangeKey) : null;
    return ranges.find(([value]) => String(value) === saved)?.[0] ?? (intraday || showAllInitially ? 0 : 90);
  });
  const [resolution,setResolution]=useState<Resolution>(initialView?.resolution ?? 'auto');
  const [hoverTime,setHoverTime] = useState<string|null>(null);
  const [viewport, setViewport] = useState<ChartWindow | null>(initialView?.viewport ?? null);
  const drag = useRef<Pan | null>(null);
  const [selecting,chooseSpan]=useState(false);
  const [selection,mark]=useState<[number,number]>();
  const [span,studySpan]=useState<Span>();
  const canSelect=!!study&&!partial&&!intraday;
  const resetSpan=()=>{mark(undefined);chooseSpan(false);};
  const moveFrame = useRef(0);
  const pendingMove = useRef<(() => void) | null>(null);
  const [activeTime, setActiveTime] = useState(initialView?.activeTime ?? null);
  const [pinned, setPinned] = useState(initialView?.pinned ?? false);
  // A selection on the short preview must stay on the same candle after
  // older rows arrive, even when 'auto' would otherwise group them by week.
  const [previewPeriod,setPreviewPeriod]=useState<Exclude<Resolution,'auto'>>();
  const [chartMode, setChartMode] = useState<'line' | 'candle'>(() =>
    rememberView ? readPreference('finance-chart-mode') !== 'line' ? 'candle' : 'line' : initialMode);
  function setMode(value: 'line' | 'candle') {
    setChartMode(value);
    if (rememberView) writePreference('finance-chart-mode', value);
  }
  const mode=closeOnly?'line':chartMode;
  const container=useRef<HTMLDivElement>(null),gradient=useId();
  const chartElement = useRef<SVGSVGElement>(null);
  const optionsTrigger = useRef<HTMLButtonElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  function closeOptions() {
    setOptionsOpen(false);
    requestAnimationFrame(() => {
      const trigger = optionsTrigger.current;
      if (!trigger) return;
      const target = trigger.getClientRects().length ? trigger
        : container.current?.querySelector<HTMLButtonElement>('.market-chart__range [aria-pressed="true"], .market-chart__mode [aria-pressed="true"]');
      (target ?? chartElement.current)?.focus({preventScroll: true});
    });
  }
  useEffect(() => {
    if (!focusRequest) return;
    setRange(0);
    setViewport(null);
    setHoverTime(null);
    setActiveTime(focusRequest.time);
    chartElement.current?.focus({ preventScroll: true });
    container.current?.scrollIntoView({ block: 'nearest' });
  }, [focusRequest]);
  const [width,setWidth]=useState(900),[height,setHeight]=useState(()=>availableHeight(rememberView,compact,workspacePage));
  useLayoutEffect(()=>{
    if(!container.current || typeof ResizeObserver==='undefined') return;
    // Resolve the phone's bar interval before its first interactive frame.
    setWidth(Math.max(180,container.current.clientWidth));
    const resize=()=>{
      const top = workspacePage==='chart' && chartElement.current
        ? chartElement.current.getBoundingClientRect().top + window.scrollY : undefined;
      setHeight(availableHeight(rememberView,compact,workspacePage,top));
    };
    resize();window.addEventListener('resize',resize);
    const observer=new ResizeObserver(entries=>{
      setWidth(Math.max(180,entries[0].contentRect.width));
      resize();
    });
    observer.observe(container.current);return()=>{observer.disconnect();window.removeEventListener('resize',resize);};
  },[rememberView,compact,workspacePage]);
  const [earlier, setEarlier] = useState<EarlierBars>(() => initialView?.earlier ?? { bars: [], exhausted: false });
  const [olderError, setOlderError] = useState('');
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    olderRequest.current?.abort();
    cancelAnimationFrame(moveFrame.current);
  }, []);
  useEffect(() => {
    onViewChange?.({ range, viewport, activeTime, pinned, earlier, resolution });
  }, [onViewChange, range, viewport, activeTime, pinned, earlier, resolution]);
  const daily = useMemo(() => chartBars([...earlier.bars, ...bars], null), [earlier.bars, bars]);
  const showPeriods=Boolean(!intraday && rangeControls && (workspacePage || rememberView || loadOlder || (compact && showAllInitially)));
  const custom=viewport && ('count' in viewport || viewport.custom);
  const period=showPeriods?(viewport && 'count' in viewport && viewport.period ? viewport.period :
    previewPeriod??resolvePeriod(resolution,width,daily,viewport && 'days' in viewport?viewport.days:range)):'day';
  const available=useMemo(()=>rollBars(daily,period),[daily,period]);
  const autoCount=useRef(0);
  async function expandHistory() {
    const before = daily[0]?.time;
    if (!loadOlder || olderRequest.current || earlier.exhausted || !before) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      const result = await loadOlder(before, signal);
      if (controller.signal.aborted) return;
      const beforeMs = Date.parse(before);
      const added = chartBars(result.bars, null).filter(bar => Date.parse(bar.time) < beforeMs);
      if (!added.length && !result.exhausted) setOlderError('这次未返回更早的有效日线，可以重试。');
      else setEarlier(previous => ({ bars: added.length ? [...added, ...previous.bars] : previous.bars, exhausted: result.exhausted }));
    } catch (error) {
      if (!controller.signal.aborted) setOlderError((error as Error).name === 'TimeoutError' ? '历史行情读取超时，请重试。' : (error as Error).message);
    } finally {
      olderRequest.current = null;
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }
  // The latest tail paints first. Extend only the range actually requested,
  // one cursor at a time. Never poll an error or an exhausted cursor.
  useEffect(()=>{
    if(!loadOlder || partial || loadingOlder || olderError || earlier.exhausted || !daily.length || viewport || autoCount.current>=18) return;
    if(range!==0 && (range<365 || !chartCoverageNote(daily,range)))return;
    const timer=setTimeout(()=>{autoCount.current++;void expandHistory();},autoCount.current?350:120);
    return ()=>clearTimeout(timer);
  },[range,daily,loadingOlder,earlier.exhausted,olderError,partial,viewport,loadOlder]);
  const coverage = partial || loadingOlder || custom ? null : chartCoverageNote(daily, range, intraday);
  const valid = useMemo(() => {
    if (!viewport) return limitChartBars(available, range);
    if ('count' in viewport) return pannedChartBars(available, viewport.endTime, viewport.count);
    const historical = limitChartBars(available, viewport.days, viewport.endTime);
    return historical.length ? historical : limitChartBars(available, range);
  }, [available, range, viewport]);
  const navShown=useMemo(()=>{
    if(period==='day'||!valid.length)return valid;
    const first=periodKey(valid[0],period);
    const start=daily.findIndex(b=>periodKey(b,period)===first);
    return [daily[start]??valid[0],valid.at(-1)!];
  },[daily,period,valid]);
  const rawFund=study?.fund && study.basis!=='adjusted';
  const discontinuity=useMemo(()=>{
    if(!rawFund||valid.length<2)return false;
    const start=valid[0].time,end=valid.at(-1)!.time;
    return daily.some((b,k)=>k>0 && b.time>start && b.time<=end && Math.abs(+b.close/+daily[k-1].close-1)>.22);
  },[valid,daily,rawFund]);
  const change = useMemo(()=>discontinuity?null:chartCloseChange(valid),[valid,discontinuity]);
  const activeIndex=selectedBarIndex(valid,hoverTime??activeTime),active=valid[activeIndex]||valid.at(-1);
  const pinnedBar = pinned ? available[selectedBarIndex(available, activeTime)] : undefined;
  const pinnedClose = pinnedBar?.time === activeTime ? pinnedBar : undefined;
  const pinnedVisible = Boolean(pinnedClose && valid[selectedBarIndex(valid, activeTime)]?.time === pinnedClose.time);
  const historical = rangeControls && Boolean((viewport&&viewport.endTime!==available.at(-1)?.time) || (pinnedClose && pinnedClose.time!==available.at(-1)?.time));
  const historyAction = loadingOlder ? '正在加载更早日线' : earlier.exhausted ? '已达当前数据范围' : olderError ? '重试加载更早日线' : '加载更早日线';
  const HistoryIcon = loadingOlder ? LoaderCircle : earlier.exhausted ? Check : olderError ? RotateCcw : History;
  function returnToLatest() {
    cancelMove();
    if(viewport && custom) setViewport({...viewport,endTime:available.at(-1)!.time});
    else setViewport(null);
    setHoverTime(null);
    setActiveTime(null);
    setPinned(false);
    setPreviewPeriod(undefined);
    chartElement.current?.focus({preventScroll:true});
  }
  function selectRange(value: number) {
    track('chartRange');
    setPreviewPeriod(undefined);
    autoCount.current=0;
    if (value===range && !viewport && !olderError) {
      if(value===0) void expandHistory();
      return;
    }
    setOlderError('');
    cancelMove();
    setHoverTime(null);
    setViewport(value ? chartRangeWindow(daily, value, viewport?.endTime ?? null, pinnedVisible ? activeTime : null) : null);
    setRange(value);
    if (rememberView) writePreference(rangeKey, String(value));
  }
  function adjustViewport(a:number,b:number) {
    if(!daily[a]||!daily[b]||a>=b)return;
    setPreviewPeriod(undefined);
    cancelMove();setHoverTime(null);
    if(a===0 && b===daily.length-1){
      autoCount.current=0;setRange(0);setViewport(null);return;
    }
    // Keep the overview in daily units. Zooming far into a decade should
    // switch back to candles for individual sessions without a settings trip.
    const next=resolvePeriod(resolution,width,daily.slice(a,b+1),0);
    const source=next===period?available:rollBars(daily,next);
    const days=Math.max(1,(Date.parse(daily[b].time)-Date.parse(daily[a].time))/86400000);
    const selected=limitChartBars(source,days,daily[b].time);
    if(!selected.length)return;
    const endTime=selected.at(-1)!.time,count=selected.length;
    setViewport(p=>p&&'count'in p&&p.period===next&&p.endTime===endTime&&p.count===count?p:{endTime,count,period:next});
  }
  function choosePeriod(choice:Resolution) {
    setPreviewPeriod(undefined);
    if(choice===resolution)return;
    if(viewport && 'count' in viewport && valid[0]) {
      setViewport({custom:true,days:Math.max(1,(Date.parse(valid.at(-1)!.time)-Date.parse(navShown[0].time))/86400000),endTime:valid.at(-1)!.time});
    }
    cancelMove();setHoverTime(null);setResolution(choice);
  }
  const canPan = !partial && (range > 0 || !!viewport) && (valid.length < available.length || Boolean(loadOlder && !earlier.exhausted));
  const {min,max,axisLabels} = useMemo(()=>{
    let low=Infinity,high=-Infinity;
    for(const bar of valid){
      low=Math.min(low,Number(mode==='candle'?bar.low:bar.close));
      high=Math.max(high,Number(mode==='candle'?bar.high:bar.close));
    }
    if(!valid.length){low=0;high=1;}
    const padding=Math.max((high-low)*.12,high*.001,Number.EPSILON),min=low-padding,max=high+padding;
    return {min,max,axisLabels:[0,1,2,3,4].map(i=>formatPrice(max-i*(max-min)/4))};
  },[valid,mode]);
  const axisWidth=Math.min(108,Math.max(58,...axisLabels.map(value=>value.length*7.5+12))),plotWidth=width-axisWidth-8,step=plotWidth/Math.max(valid.length,1),candleWidth=Math.max(1.2,Math.min(step*.65,11));
  const bottom=height-36,plotHeight=height-58,y=(value:string|number)=>bottom-(Number(value)-min)/(max-min)*plotHeight,x=(index:number)=>8+step*(index+.5);
  const path=useMemo(()=>mode==='line'?valid.map((bar,index)=>`${index?'L':'M'} ${x(index)} ${y(bar.close)}`).join(' '):'',[valid,mode,step,min,max,bottom,plotHeight]);
  const candles = useMemo(() => {
    if (mode !== 'candle') return null;
    const up = { wicks: '', bodies: '' }, down = { wicks: '', bodies: '' };
    const bodyWidth = candleWidth.toFixed(2);
    valid.forEach((bar, index) => {
      const open = y(bar.open), close = y(bar.close), center = x(index);
      const series = Number(bar.close) >= Number(bar.open) ? up : down;
      series.wicks += `M${center.toFixed(2)} ${y(bar.high).toFixed(2)}V${y(bar.low).toFixed(2)}`;
      series.bodies += `M${(center-candleWidth/2).toFixed(2)} ${Math.min(open,close).toFixed(2)}h${bodyWidth}v${Math.max(1.5,Math.abs(open-close)).toFixed(2)}h-${bodyWidth}Z`;
    });
    return <>
      <g className="market-chart__candle--up"><path d={up.wicks} fill="none"/><path d={up.bodies}/></g>
      <g className="market-chart__candle--down"><path d={down.wicks} fill="none"/><path d={down.bodies}/></g>
    </>;
  }, [valid,mode,step,candleWidth,min,max,bottom,plotHeight]);
  const grid = useMemo(() => axisLabels.map((value,i)=><g key={i}><line className="market-chart__grid" x1="8" x2={plotWidth+8} y1={22+i*plotHeight/4} y2={22+i*plotHeight/4}/><text className="market-chart__axis" x={width-4} textAnchor="end" y={26+i*plotHeight/4}>{value}</text></g>), [axisLabels,plotWidth,plotHeight,width]);
  const triggers = useMemo(() => triggerTimes?.size && valid.map((bar,index) => triggerTimes.has(bar.time)
    ? <circle key={bar.time} className="market-chart__trigger" cx={x(index)} cy={y(bar.close)} r="4.5" />
    : null), [valid,step,min,max,bottom,plotHeight,triggerTimes]);
  const nextCloseIndex = contextBoundary ? valid.findIndex(bar=>bar.time===contextBoundary.nextClose) : -1;
  const contextX = nextCloseIndex > 0 ? (x(nextCloseIndex - 1) + x(nextCloseIndex)) / 2 : null;
  const marker = target ? targetPlacement(target.value, min, max) : null;
  const targetY = marker ? y(marker.value) : 0;
  const targetLabelY = marker?.outside === 'above' ? 30 : Math.max(14, targetY - 7);
  const targetDescription = marker && target
    ? ` ${target.label}${target.status ? `，${target.status}` : ''}${marker.outside ? `，${marker.outside === 'above' ? '高于' : '低于'}图表范围` : ''}。`
    : '';
  const showReadout = Boolean(active && (hoverTime || pinnedVisible));
  const dateLabel = showReadout ? barDate(active!, intraday) : '';
  const closeLabel = showReadout ? formatPrice(active!.close) : '';
  const priceWidth = Math.max(axisWidth - 6, closeLabel.length * 7 + 12);
  const priceLeft = width - 4 - priceWidth;
  const dateWidth = dateLabel.length * 7 + 14;
  const dateLeft = Math.max(8, Math.min(x(activeIndex) - dateWidth / 2, plotWidth + 8 - dateWidth));
  const axisDate = (bar: Bar) => intraday ? barDate(bar, true).slice(5, 16) : barDate(bar);
  const firstDate = valid[0] ? axisDate(valid[0]) : '';
  const lastDate = valid.length ? axisDate(valid.at(-1)!) : '';
  const ticks=useMemo(()=>timeTicks(valid,plotWidth,intraday),[valid,plotWidth,intraday]);
  const hideFirstDate = showReadout && dateLeft < 14 + firstDate.length * 8;
  const hideLastDate = showReadout && dateLeft + dateWidth > plotWidth + 2 - lastDate.length * 8;
  function pointerIndex(clientX: number, frame: DOMRect) {
    if(!frame.width)return -1;
    const offset=(clientX-frame.left)*width/frame.width-8;
    return offset>=0&&offset<=plotWidth ? Math.min(valid.length-1,Math.floor(offset/step)) : -1;
  }
  function cancelMove() {
    cancelAnimationFrame(moveFrame.current);
    moveFrame.current = 0;
    pendingMove.current = null;
  }
  useLayoutEffect(()=>{
    // A hover on the departing panel must not obscure the pinned candle.
    cancelMove();
    setHoverTime(null);
  },[workspacePage]);
  useEffect(resetSpan,[valid[0]?.time,valid.at(-1)?.time,period,study?.path]);
  function safeIndex(clientX:number,element:SVGSVGElement) {
    const frame=element.getBoundingClientRect();
    return Math.min(valid.length-1,Math.max(0,Math.floor(((clientX-frame.left)*width/frame.width-8)/step)));
  }
  function openSpan(a:number,b:number) {
    const start=valid[Math.min(a,b)],end=valid[Math.max(a,b)];
    if(!canSelect || !start || !end)return;
    const first=period==='day'?start:daily.find(bar=>periodKey(bar,period)===periodKey(start,period))??start;
    resetSpan();setHoverTime(null);
    studySpan({from:barDate(first),to:barDate(end)});track('chartSpan');
  }
  function beginPointer(event:PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const frame = event.currentTarget.getBoundingClientRect();
    if (pointerIndex(event.clientX, frame) < 0) return;
    cancelMove();
    drag.current = {
      pointerId: event.pointerId, startX: event.clientX,
      touchStartY: event.pointerType === 'touch' ? event.clientY : undefined,
      startEnd: selectedBarIndex(available, valid.at(-1)?.time ?? null),
      firstEnd: valid.length - 1,
      barsPerPixel: width / frame.width / step, bars: available, canPan,
    };
    if(canSelect && (selecting||event.shiftKey)){
      const i=pointerIndex(event.clientX,frame);
      const anchor=selection?.[0]??i;
      drag.current.selectFrom=anchor;drag.current.secondTap=!!selection;
      mark([anchor,i]);chooseSpan(true);setHoverTime(null);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function updatePan(pan: Pan, clientX: number) {
    if (pan.direction !== 'horizontal' || !pan.canPan) return false;
    const shifted = Math.round((clientX - pan.startX) * pan.barsPerPixel);
    const latest = pan.bars.length - 1;
    const end = Math.max(pan.firstEnd, Math.min(latest, pan.startEnd - shifted));
    const endTime = pan.bars[end].time;
    const count = pan.firstEnd + 1;
    if (end===latest && !custom) setViewport(null);
    else setViewport(previous => previous && 'count' in previous && previous.endTime === endTime && previous.count === count ? previous : {endTime, count,period});
    setHoverTime(null);
    return shifted > 0 && end === pan.firstEnd;
  }
  function movePointer(event:PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary) return;
    const { currentTarget, clientX, clientY, pointerId, pointerType } = event;
    const pressed = drag.current;
    if (pressed?.pointerId === pointerId) trackPanDirection(pressed, clientX, clientY);
    pendingMove.current = () => {
      const pan = drag.current;
      if (pan?.pointerId === pointerId) {
        if(pan.selectFrom!==undefined) {
          if(pan.direction!=='vertical')mark([pan.selectFrom,safeIndex(clientX,currentTarget)]);
          return;
        }
        updatePan(pan, clientX);
        if (pan.direction) return;
      }
      if (pointerType !== 'touch') setHoverTime(valid[pointerIndex(clientX, currentTarget.getBoundingClientRect())]?.time ?? null);
    };
    if (!moveFrame.current) moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = 0;
      const move = pendingMove.current;
      pendingMove.current = null;
      move?.();
    });
  }
  function finishPointer(event:PointerEvent<SVGSVGElement>) {
    const pan = drag.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    drag.current = null;
    cancelMove();
    trackPanDirection(pan, event.clientX, event.clientY);
    if(pan.selectFrom!==undefined){
      if(pan.direction==='vertical'){resetSpan();return;}
      const index=safeIndex(event.clientX,event.currentTarget);
      if(pan.secondTap||pan.direction==='horizontal'||index!==pan.selectFrom)openSpan(pan.selectFrom,index);
      return;
    }
    const atStart = updatePan(pan, event.clientX);
    if (pan.direction) {
      if (atStart && pan.bars[0].time === available[0]?.time) void expandHistory();
      return;
    }
    const bar = valid[pointerIndex(event.clientX, event.currentTarget.getBoundingClientRect())];
    if(bar){setActiveTime(bar.time);pinCandle();setHoverTime(null);}
  }
  function cancelPointer(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    if(drag.current.selectFrom!==undefined)resetSpan();
    drag.current = null;
    cancelMove();
    setHoverTime(null);
  }
  function handleChartKey(event: KeyboardEvent<SVGSVGElement>) {
    if(canSelect && active && (selecting || event.shiftKey)) {
      if(event.key==='Escape' && selecting){event.preventDefault();event.stopPropagation();resetSpan();return;}
      if(event.key==='Enter' && selecting){
        event.preventDefault();openSpan(...(selection??[0,valid.length-1] as [number,number]));return;
      }
      if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
        event.preventDefault();setHoverTime(null);
        const from=selection?.[0]??activeIndex;
        const cursor=selection?.[1]??activeIndex;
        const i=event.key==='Home'?0:event.key==='End'?valid.length-1:Math.min(valid.length-1,Math.max(0,cursor+(event.key==='ArrowLeft'?-1:1)));
        mark([from,i]);chooseSpan(true);return;
      }
    }
    if (!active || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    cancelMove();
    setHoverTime(null);
    const { key } = event;
    if (key === 'Home' || key === 'End') {
      setActiveTime((key === 'Home' ? valid[0] : valid.at(-1)!).time);
    } else {
      const movement = stepChartSelection(partial ? valid : available, valid, active.time, key === 'ArrowLeft' ? -1 : 1);
      if (!movement) {
        if (key === 'ArrowLeft' && !partial && !event.repeat && !olderError) void expandHistory();
        return;
      }
      setActiveTime(movement.bar.time);
      if (movement.viewport !== undefined) setViewport(movement.viewport?{...movement.viewport,period}:(viewport&&custom?{...viewport,endTime:available.at(-1)!.time}:null));
    }
    pinCandle();
  }
  function pinCandle() {
    if(partial && resolution==='auto')setPreviewPeriod(period);
    setPinned(true);
  }
  const modeButtons = closeOnly ? <span className="muted market-chart__mode">收盘走势</span> :
    <div className="segmented segmented--small market-chart__mode" role="group" aria-label="图表形态">
      <button className={mode==='line'?'is-active':''} aria-pressed={mode==='line'} onClick={()=>setMode('line')}><ChartNoAxesCombined size={15}/>走势</button>
      <button className={mode==='candle'?'is-active':''} aria-pressed={mode==='candle'} onClick={()=>setMode('candle')}><ChartCandlestick size={15}/>K线</button>
    </div>;
  const periodButtons=showPeriods && <div className="segmented segmented--small market-chart__scale" role="group" aria-label="日线聚合">
    {([['auto','自动'],['day','日'],['week','周'],['month','月']] as const).map(([key,title])=><button key={key} type="button"
      aria-pressed={resolution===key} className={resolution===key?'is-active':''} onClick={()=>choosePeriod(key)}>{title}</button>)}
  </div>;
  const periodName=period==='day'?'日':period==='week'?'周':'月';
  const rangeButtons = rangeControls &&
    <div className="segmented segmented--small market-chart__range" role="group" aria-label="图表区间">
      {ranges.map(([value,text])=><button key={value} className={range===value && !custom?'is-active':''} aria-pressed={range===value && !custom} onClick={()=>selectRange(value)}>{text}</button>)}
    </div>;
  const rangeLabel = custom?'自定':ranges.find(([value]) => value === range)?.[1];
  const showOptions = workspacePage && (rangeControls || !closeOnly);
  const toolbar = <div className="market-chart__toolbar" data-mobile-options={showOptions ? true : undefined}>
    {toolbarLeading}
    {modeButtons}
    {periodButtons}
    {rangeButtons}
    {showOptions && <button type="button" className="button market-chart__options"
      ref={optionsTrigger} aria-haspopup="dialog" aria-expanded={optionsOpen}
      aria-label={rangeControls ? `图表选项，当前区间 ${rangeLabel}` : '图表选项'}
      onClick={() => setOptionsOpen(true)}>
      {rangeControls ? rangeLabel : '图表'}<SlidersHorizontal size={14}/>
    </button>}
  </div>;
  return <div className="market-chart" ref={container}>
    {toolbarAction ? <div className="market-chart__controls">{toolbar}{toolbarAction}</div> : toolbar}
    {!active?<div className="market-chart__empty">当前周期暂无有效行情</div>:<>
      <div className="market-chart__readout" data-chart-actions={Boolean(canSelect || onAlertFromClose || loadOlder || historical) || undefined}>
        <div className="market-chart__values" data-mode={mode} aria-live={hoverTime?'off':'polite'}><time dateTime={intraday ? active.time : barDate(active)}><span className="market-chart__date-label">{period!=='day'?periodName+'线':mode==='candle' ? 'K 线' : '收盘'}</span>{barDate(active,intraday)}</time>{mode==='candle'&&<><span>开 <b>{formatPrice(active.open)}</b></span><span>高 <b>{formatPrice(active.high)}</b></span><span>低 <b>{formatPrice(active.low)}</b></span></>}<span className="market-chart__value-close">收 <b>{formatPrice(active.close)}</b></span>{triggerTimes?.has(active.time) && <span className="market-chart__trigger-label">规则触发</span>}</div>
        {(canSelect || onAlertFromClose || loadOlder || historical) && <div className="market-chart__readout-actions">
          {canSelect && <button className="button button--ghost market-chart__study" type="button" aria-label={selecting?'取消框选':'区间复盘'} aria-pressed={selecting}
            title="拖动选区或按住 Shift 框选。方向键调整，回车复盘。" onClick={()=>{
              mark(undefined);chooseSpan(!selecting);chartElement.current?.focus({preventScroll:true});
            }}><ScanLine size={16}/>{selecting?'取消框选':'区间复盘'}</button>}
          {loadOlder && <button type="button" className="button button--ghost market-chart__navigation" aria-disabled={loadingOlder || earlier.exhausted}
            data-history-end={earlier.exhausted || undefined} aria-label={historyAction} title={historyAction} onClick={()=>void expandHistory()}>
            <HistoryIcon size={15} className={loadingOlder?'spin':undefined} aria-hidden="true"/>
            <span>{loadingOlder ? '加载中' : earlier.exhausted ? '已至最早' : olderError ? '重试' : '更早日线'}</span>
          </button>}
          {historical && <button type="button" className="button button--ghost market-chart__navigation" aria-label="回到最新" title="回到最新" onClick={returnToLatest}>
            <ArrowRightToLine size={15} aria-hidden="true"/><span>回到最新</span>
          </button>}
          {onAlertFromClose && pinnedClose && pinnedVisible && <button type="button" className="button button--ghost market-chart__pin" aria-haspopup="dialog" aria-label="用选中收盘价设提醒" onClick={event=>onAlertFromClose(pinnedClose.close,barDate(pinnedClose,intraday),event.currentTarget)}><BellPlus size={15}/>用选中价设提醒</button>}
        </div>}
        {loadOlder && <span className="sr-only" role="status">{loadingOlder?'正在加载更早日线':earlier.exhausted?'已达当前数据范围':earlier.bars.length?'最早日线 '+barDate(available[0]):''}</span>}
        {olderError && <p className="market-chart__history-error" role="alert">{olderError}</p>}
      </div>
      {canSelect && selecting && <div className="market-chart__hint" role="status">
        <span>{selection && valid[selection[0]] && valid[selection[1]] ?barDate(valid[Math.min(...selection)])+' — '+barDate(valid[Math.max(...selection)]):'拖动或点两次选区间'}</span>
        <button type="button" onClick={()=>openSpan(...(selection??[0,valid.length-1] as [number,number]))}>{selection?'查看事件':'复盘可见区间'}</button>
      </div>}
      <svg data-selecting={selecting||undefined} ref={chartElement} className="market-chart__svg" data-pan={canPan || undefined} style={{height}} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}。${canPan ? '拖动浏览历史。' : rangeControls && range === 0 ? '选择较短区间后可拖动。' : ''}使用左右方向键查看${mode==='line'?'收盘价':'每根K线的开高低收'}。${onAlertFromClose ? '点击或用键盘选定收盘价，随后可创建提醒。' : ''}${triggerTimes?.size ? '图上标出了历史触发点。' : ''}${contextX!==null ? contextBoundary?.description : ''}${targetDescription}`} tabIndex={0} onPointerLeave={()=>{cancelMove();setHoverTime(null);}} onPointerDown={beginPointer} onPointerMove={movePointer} onPointerUp={finishPointer}
        onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer} onKeyDown={handleChartKey}>
        <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity=".22"/><stop offset="100%" stopColor="var(--accent)" stopOpacity="0"/></linearGradient></defs>
        {grid}
        {ticks.map(({index,label:text})=>{
          const center=x(index),half=text.length*3.8+7;
          const covered=showReadout && center+half>dateLeft && center-half<dateLeft+dateWidth;
          return <g aria-hidden="true" key={index} className="market-chart__time-tick">
            <line x1={center} x2={center} y1={22} y2={bottom+4} stroke="var(--border)" strokeOpacity=".44" strokeDasharray="2 5"/>
            {!covered && <text className="market-chart__axis" x={center} y={height-10} textAnchor="middle">{text}</text>}
          </g>;
        })}
        {canSelect && selection && <rect aria-hidden x={x(Math.min(...selection))-step/2} y={12}
          width={Math.max(1,Math.abs(selection[1]-selection[0])+1)*step} height={Math.max(1,bottom-12)}
          fill="var(--accent)" fillOpacity=".14" stroke="var(--accent)" strokeDasharray="4 3"/>}
        {contextX!==null && <line className="market-chart__publication-line" aria-hidden="true" x1={contextX} x2={contextX} y1="16" y2={bottom}/>}
        {mode==='line'&&<g><path d={`${path} L ${x(valid.length-1)} ${bottom} L ${x(0)} ${bottom} Z`} fill={`url(#${gradient})`}/><path d={path} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round"/></g>}
        {marker && target && <g className={`chart-target ${target.paused ? 'chart-target--paused' : ''}`} aria-hidden="true">
          {!marker.outside && <line x1="8" x2={plotWidth+8} y1={targetY} y2={targetY}/>}
          <text x="12" y={targetLabelY}>{marker.outside === 'above' ? '↑ ' : marker.outside === 'below' ? '↓ ' : ''}{target.label}{target.paused && target.status ? ` · ${target.status}` : marker.outside ? ' · 图表范围外' : ''}</text>
        </g>}
        <line className="market-chart__crosshair" x1={x(activeIndex)} x2={x(activeIndex)} y1="16" y2={showReadout ? height-25 : bottom+5}/>
        {candles}
        {triggers || null}
        {mode==='line'&&<><circle className="chart-point-halo" cx={x(activeIndex)} cy={y(active.close)} r="9"/><circle className="chart-point" cx={x(activeIndex)} cy={y(active.close)} r="3.5"/></>}
        {showReadout && <g className="market-chart__readout-marker" aria-hidden="true">
          <line x1="8" x2={plotWidth+8} y1={y(active.close)} y2={y(active.close)}/>
          <rect x={priceLeft} width={priceWidth} y={y(active.close)-10} height="20" rx="5"/>
          <text className="market-chart__readout-price" x={priceLeft + priceWidth/2} textAnchor="middle" y={y(active.close)+4}>{closeLabel}</text>
          <rect x={dateLeft} width={dateWidth} y={height-25} height="21" rx="5"/>
          <text className="market-chart__readout-date" x={dateLeft + dateWidth/2} y={height-10} textAnchor="middle">{dateLabel}</text>
        </g>}
        <text className="market-chart__axis" x="8" y={height-10} visibility={hideFirstDate ? 'hidden' : undefined}>{firstDate}</text>
        <text className="market-chart__axis" x={plotWidth+8} y={height-10} textAnchor="end" visibility={hideLastDate ? 'hidden' : undefined}>{lastDate}</text>
      </svg>
      {showPeriods && workspacePage!=='research' && !partial && <TimeNavigator bars={daily} shown={navShown} onChange={adjustViewport}/>}
      <div className="market-chart__caption">
        {!closeOnly && showRangeChange && change !== null && <span>{rawFund?'原价涨跌':'区间收盘涨跌'} <b className={colorClass(change)}>{signed(change)}%</b></span>}
        {discontinuity && showRangeChange && <span>原价有跳变，可在区间复盘核对折算</span>}
        {triggerTimes?.size ? <span className="market-chart__trigger-legend"><i aria-hidden="true"/>历史触发</span> : null}
        {label && <span className="market-chart__footnote">{label}</span>}
        {onAlertFromClose && (pinnedClose ? !pinnedVisible : showLatestAlert) && <button type="button" className="button button--ghost market-chart__alert" aria-haspopup="dialog" onClick={event => {
          const sample = pinnedClose ?? available.at(-1)!;
          onAlertFromClose(sample.close, barDate(sample, intraday), event.currentTarget);
        }}><BellPlus size={15}/>{pinnedClose ? `用 ${barDate(pinnedClose, intraday)} 收盘价设提醒` : '用最新收盘价设提醒'}</button>}
        {captionAction}
      </div>
      {coverage && <p className="market-chart__coverage">{coverage}</p>}
    </>}
    {span && study && !!daily.length && createPortal(<Suspense fallback={<Modal title="读取区间…" onClose={()=>studySpan(undefined)}><span role="status">正在整理行情和事件…</span></Modal>}>
      <IntervalDesk key={study.path} target={study} initial={span} earliest={barDate(daily[0])} latest={barDate(daily.at(-1)!)} close={()=>studySpan(undefined)}/>
    </Suspense>,document.body)}
    {optionsOpen && createPortal(
      <Modal title="图表选项" variant="center" className="modal--market-options" onClose={closeOptions} restoreFocus={false}>
        {!closeOnly && <section><h3>形态</h3>{modeButtons}</section>}
        {periodButtons && <section><h3>日线聚合</h3>{periodButtons}</section>}
        {rangeControls && <section><h3>区间</h3>{rangeButtons}</section>}
      </Modal>, document.body,
    )}
  </div>;
}
