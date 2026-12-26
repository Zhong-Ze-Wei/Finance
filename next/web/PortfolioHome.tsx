import { lazy, Suspense, useState, type ReactNode } from 'react';
import { LayoutChooser, usePortfolioDisplay, type PortfolioLayout } from './PortfolioDisplay.tsx';
import PortfolioOverview, {useBook} from './PortfolioOverview.tsx';
import { inferBenchmark } from '../shared/index-plans.ts';
import type { FundView } from '../shared/fund.ts';
import { Activity, ArrowUpRight, Bell, ChartNoAxesCombined, Check, ChevronDown, ChevronRight, Eye, EyeOff, History, Layers, Pencil, Plus, Wallet } from 'lucide-react';
import type { Dashboard, MovementPreferences, PositionView } from '../shared/contracts.ts';
import { canRecordHolding } from '../shared/holding.ts';
import { colorClass, dateTime, formatNumber, formatPrice, signed } from './api.ts';
import { holdingAmount } from './HoldingValue.tsx';
import MovementPanel from './MovementPanel.tsx';
import HoldingsTable from './HoldingsTable.tsx';
import { movements, portfolio, quantity, symbol, type PortfolioRow } from './portfolio.ts';
import { InstallGuide } from './InstallGuide.tsx';
import { Modal } from './Modal.tsx';

const IndexDesk=lazy(()=>import('./IndexDesk.tsx'));
const FundActivity=lazy(()=>import('./FundActivity.tsx'));

type Props = {
  dashboard: Dashboard;
  account: string;
  onAccount: (name:string)=>void;
  currency:string;
  onCurrency:(currency:string)=>void;
  onEdit:(row:PositionView, button:HTMLButtonElement)=>void;
  onChart:(row:PositionView)=>void;
  onRules:(row:PositionView)=>void;
  onManual:(button:HTMLButtonElement)=>void;
  onImport:(id?:string,toTrade?:()=>void)=>void;
  onRemoveFund:(id:string,version:number)=>void;
  quoteStatus:(row:PositionView)=>{label:string;tone:string}|null;
  notices:ReactNode;
  movementOpen:boolean;
  setMovementOpen:(open:boolean)=>void;
  onMovementSaved:(changes:MovementPreferences)=>void;
  onReload:()=>void;
  onReminderRules:(records?:boolean)=>void;
  notify:(text:string)=>void;
};

export default function PortfolioHome({ dashboard, account, onAccount, currency, onCurrency, onEdit,
  onChart, onRules, onManual, onImport, onRemoveFund, quoteStatus, notices, movementOpen,setMovementOpen,onMovementSaved,onReload,onReminderRules,notify }:Props) {
  const {layout,redUp,change}=usePortfolioDisplay(dashboard.viewer?.id);
  const [selectedIndex,selectIndex]=useState('');
  const [activity,openActivity]=useState<FundView|'pick'|'journal'|'all'|null>(null);
  const [masked,setMasked]=useState(false);
  const [showAccounts,setShowAccounts]=useState(false);
  const [expanded,setExpanded]=useState('');
  const [showWatch,setShowWatch]=useState(false);
  const data=portfolio(dashboard.positions,account,currency,dashboard.fundHoldings);
  const { held, watching, allocations, rows, marketValue, profit, missingCost, missingQuote }=data;
  const revision=dashboard.portfolioRevision;
  const interval=Math.floor(Date.now()/300_000);
  const globalActivity=activity==='all'||!held.length;
  const book=useBook(globalActivity?'':data.selected,globalActivity?'CNY':data.currency,revision+':'+interval,
    layout==='overview'||!!activity||!held.length);
  const plans=dashboard.indexPlans??[];
  const personalFunds=rows.flatMap(r=>r.fund?[r.fund]:[]);
  function choose(next:PortfolioLayout,code='') {
    if(code)selectIndex(code);
    setExpanded('');
    change({layout:next});
    window.scrollTo(0,0);
  }
  function saved(message:string) {openActivity(null);setExpanded('');onReload();book.reload();notify(message);}
  const watch=watching.filter(p=>canRecordHolding(p.instrument));
  const hide=(text:string)=>masked?'••••':text;
  const money=(value:string|null,sign=false)=>hide(value===null?'—':holdingAmount(value,sign));
  const currencyLabel = data.currency || '';
  function status(row:PortfolioRow) {
    if(!row.fund)return quoteStatus(row);
    if(row.fund.failedAt || !row.fund.checkedAt || Date.now()-Date.parse(row.fund.checkedAt)>90*60_000 ||
      Date.now()-Date.parse(row.fund.nav.day)>14*86400000)
      return {tone:'warning',label:'净值待更新'};
    if(row.fund.needsReview)return {tone:'warning',label:'请核对份额'};
    return null;
  }
  const preferences=dashboard.movement??{threshold:2,version:0};
  const comparable=(row:PortfolioRow)=>status(row)?.tone!=='warning';
  const changes=movements(data.available,preferences.threshold,comparable);
  const {groups,unavailable}=movements(rows,preferences.threshold,comparable);
  const changesOpen=(trigger:HTMLButtonElement)=>{trigger.focus({preventScroll:true});setMovementOpen(true);};
  const estimated=rows.filter(row=>row.fund?.amount||row.fund?.estimatedTrade);
  const openBalance=(row:PortfolioRow,button:HTMLButtonElement)=>{
    if(row.fund){button.focus({preventScroll:true});onImport(row.id);}
    else onEdit(row,button);
  };
  const pending=rows.filter(row=>status(row)?.tone==='warning' || !row.quote);
  const alertCounts = new Map<string,number>();
  for (const rule of dashboard.rules) if(rule.enabled) alertCounts.set(rule.positionId,(alertCounts.get(rule.positionId)??0)+1);
  function toggle(row:PortfolioRow) {
    if(expanded===row.id)setExpanded('');
    else reveal(row,false);
  }
  function reveal(row:PortfolioRow,focus=true) {
    setExpanded(row.id);
    if(layout!=='table')return;
    requestAnimationFrame(()=>{
      const button=document.getElementById('holding-'+row.id);
      if(focus)button?.focus({preventScroll:true});
      const entry=button?.closest('tbody');
      if(entry)entry.scrollIntoView({block:entry.offsetHeight>window.innerHeight-100?'start':'nearest'});
    });
  }
  function openImport(trigger:HTMLButtonElement) {
    trigger.focus({preventScroll:true});
    onImport(undefined,!masked&&personalFunds.length?()=>openActivity('pick'):undefined);
  }
  function prep(row:PortfolioRow) {
    if (row.fund) return <button className="ph-edit" type="button" onClick={e=>openBalance(row,e.currentTarget)}><Pencil size={15}/>更新持仓</button>;
    return <button className="ph-edit" type="button" onClick={e=>onEdit(row,e.currentTarget)}>
      {row.holdingSummary ? <History size={16}/> : <Pencil size={15}/>}
      {row.holdingSummary ? '成交记录' : row.holdingEnabled===false ? '录持仓' : row.averageCostKnown===false ? '补成本' : '编辑持仓'}
    </button>;
  }
  function detail(row:PortfolioRow,impact:string|null) {
    const label=status(row);
    const index=(row.fund || row.instrument.type==='etf') && inferBenchmark(row.instrument.name);
    const hidden=dashboard.board.hiddenIds.includes(row.id);
    return <div className="ph-detail">
      <dl>
        <div><dt>市值 · {row.instrument.currency}</dt><dd>{money(row.marketValue)}</dd></div>
        <div><dt>持仓成本</dt><dd>{money(row.costValue)}</dd></div>
        <div><dt>持有盈亏</dt><dd>{money(row.profit,true)}</dd></div>
        <div><dt>估算变动</dt><dd>{money(impact,true)}</dd></div>
        <div><dt>持有数量</dt><dd>{hide(quantity(row))}</dd></div>
        <div><dt>平均成本</dt><dd>{hide(row.averageCostKnown===false?'待补':row.fund?formatNumber(row.averageCost,4):formatPrice(row.averageCost))}</dd></div>
        <div><dt>{row.fund?'单位净值':'最近报价'}</dt><dd>{row.fund?row.fund.nav.value:formatPrice(row.quote?.price)}</dd></div>
        <div><dt>{row.fund?'净值日涨跌':row.instrument.market==='crypto'?'24 小时':'较前收'}</dt><dd className={colorClass(row.quote?.changePercent)}>{row.quote?.changePercent!=null?signed(row.quote.changePercent)+'%':'—'}</dd></div>
      </dl>
      <p>{label && label.label+' · '}{row.fund?row.fund.nav.day+' · ':row.quote?dateTime(row.quote.asOf)+' · ':''}{row.instrument.symbol} · {row.account}{hidden?' · 看盘卡片已隐藏':''}</p>
      {row.fund && <>
        <p>净值来源 · 天天基金{row.fund.checkedAt?' · 检查于 '+dateTime(row.fund.checkedAt):''}</p>
        {row.fund.amount && <p>初始录入 · {row.fund.anchor.day} {row.fund.purchaseFee===undefined?'持有':'净买入'} {money(row.fund.amount)} 元，按净值 {row.fund.anchor.value} 估算。交易、分红后请核对份额。</p>}
        {row.fund.purchaseFee!==undefined && <p>初次买入确认日 {row.fund.anchor.day} · 手续费 {money(row.fund.purchaseFee)} 元。分红、再投资或多次买卖后请核对持仓。</p>}
        {row.fund.reportedProfit!==undefined && <p>初始成本按录入时的金额减去持有盈亏推算。</p>}
        {row.fund.needsReview && <p role="status">期间有净值修订或分红等变动，当前金额和盈亏待核对。</p>}
        {!!row.fund.recent.length && <details className="ph-history"><summary>历史净值</summary>
          <ol>{row.fund.recent.map(entry=><li key={entry.day}><time>{entry.day}</time><b>{entry.value}</b>
            <span className={colorClass(entry.change)}>{entry.change===null?'—':signed(entry.change)+'%'}</span></li>)}</ol></details>}
      </>}
      <div className="pf-detail-actions">
        {row.fund&&!masked&&<button type="button" className="button button--primary" onClick={()=>{setExpanded('');openActivity(row.fund!);}}>记买卖</button>}
        {index && <button type="button" onClick={()=>choose('levels',index.code)}><Bell size={15}/>指数点位</button>}
        {prep(row)}
        {row.fund ? <>
          <button type="button" onClick={()=>{setExpanded('');openActivity('journal');}}>基金流水</button>
          <a href={'https://fund.eastmoney.com/'+row.fund.code+'.html'} target="_blank" rel="noreferrer">查来源<ArrowUpRight size={14}/></a>
          <button type="button" onClick={()=>onRemoveFund(row.id,row.fund.version)}>移除</button>
        </> : <><button type="button" onClick={()=>onRules(row)}><Bell size={15}/>提醒{alertCounts.has(row.id)?' '+alertCounts.get(row.id):''}</button>
        {!hidden && <button type="button" onClick={()=>onChart(row)}><ChartNoAxesCombined size={16}/>看盘</button>}</>}
      </div>
    </div>;
  }
  const focused=rows.find(r=>r.id===expanded);
  const focusMove=groups.flatMap(g=>g.items).find(m=>m.row.id===expanded);
  return <main className="ph" aria-label="我的持仓" data-layout={layout} data-red-up={redUp||undefined}>
    <div className="ph-heading">
      <div><h2>我的持仓</h2>
        <LayoutChooser layout={layout} choose={choose} notify={plans.some(p=>p.levels.some(l=>l.hit))}/>
        {data.accounts.length>1 || data.selected ?
          <button type="button" className="ph-account" aria-haspopup="dialog" onClick={e=>{e.currentTarget.focus({preventScroll:true});setShowAccounts(true);}}>
            <span>{data.selected || '全部账户'}</span><ChevronDown size={14}/></button>
          : data.accounts[0] && data.accounts[0]!=='我的账户' ? <span className="ph-single">{data.accounts[0]}</span>:null}
      </div>
      <div className="ph-tools">
        <button type="button" className="ph-manual" onClick={e=>onManual(e.currentTarget)}>添加关注</button>
        {!!held.length && <button type="button" className="ph-moves" onClick={e=>changesOpen(e.currentTarget)}
          aria-label={'全部账户持仓波动，'+changes.alerts.length+' 笔提醒'} title="查看全部账户的持仓波动">
          <Activity size={17}/><span>持仓波动</span>{!!changes.alerts.length && <b>{changes.alerts.length}</b>}
        </button>}
        {(!!held.length||layout==='levels') && <button type="button" className="button button--primary ph-import" aria-label="录入资产" onClick={e=>openImport(e.currentTarget)}><Plus size={19}/><span>录入资产</span></button>}
      </div>
    </div>
    {held.length===0 && layout!=='levels' ? <section className="ph-start">
      <div className="ph-illustration" aria-hidden="true">
        <div><Layers size={24}/><i/><i/><i/></div><span><Plus size={26}/></span>
      </div>
      <div className="ph-intro">
        <h3>先记下你持有的资产</h3>
        <p>选一只基金、股票或 ETF。填金额或数量就能开始追踪，成本随时补。</p>
        <button type="button" className="button button--primary ph-import" onClick={e=>openImport(e.currentTarget)}><Plus size={19}/>录入已有资产</button>
        <button type="button" className="ph-secondary" onClick={e=>onManual(e.currentTarget)}>先加关注<ChevronRight size={15}/></button>
        {(dashboard.hasFundTrades||!!book.history?.trades.length) && <button type="button" className="ph-secondary" onClick={()=>openActivity('all')}>全部账户基金流水</button>}
      </div>
    </section> : <>
      {data.currencies.length>1 && <div className="ph-currencies" role="group" aria-label="按币种分开查看">
        {data.currencies.map(c=><button type="button" key={c} aria-pressed={data.currency===c} onClick={()=>{onCurrency(c);setExpanded('');}}>{c}</button>)}
      </div>}
      {layout==='overview'?<PortfolioOverview key={JSON.stringify([data.selected,data.currency])} data={data} groups={groups}
        history={activity==='all'?undefined:book.history} revision={revision} failed={book.failed} masked={masked} toggleMask={()=>setMasked(v=>!v)} money={money}
        status={status} detail={reveal} all={()=>choose('table')} changes={changesOpen}
        journal={()=>openActivity('journal')} entry={()=>openActivity('pick')} onRetry={()=>{onReload();book.reload();}}
        notice={<button type="button" onClick={()=>choose('levels')}>指数点位<ChevronRight size={14}/></button>}/>
        :layout==='levels'?<Suspense fallback={<p className="pf-pending">正在打开点位…</p>}>
          <IndexDesk rows={rows} selected={selectedIndex} select={selectIndex} masked={masked} toggleMask={()=>setMasked(v=>!v)}
            plans={plans} channels={dashboard.channels} detail={reveal} saved={saved}/>
        </Suspense>:<>
      <section className="ph-summary" aria-label="持仓概况">
        <dl className="ph-numbers" data-groups={Math.min(2,groups.length)}>
          <div className="ph-value">
            <dt className="ph-cap">
              {data.hasShort?'多空市值绝对值合计':'持仓市值'} · {currencyLabel}
              <button type="button" aria-label={masked?'显示金额和数量':'隐藏金额和数量'} aria-pressed={masked} onClick={()=>setMasked(v=>!v)}>
                {masked?<EyeOff size={16}/>:<Eye size={16}/>}</button>
            </dt>
            <dd className="ph-total" data-long={(!masked && String(marketValue).split('.')[0].length>9) || undefined}>{money(marketValue)}</dd>
          </div>
          <div className="ph-cost"><dt>持仓成本</dt><dd>{money(data.cost)}</dd></div>
          <div className="ph-gain"><dt>持有盈亏</dt>
            <dd className={masked?'':colorClass(profit)}>
              {!masked && missingCost.length?'成本待补':money(profit,true)}
              {!masked && data.returnRate!==null && <span>{signed(data.returnRate)}%</span>}
            </dd>
          </div>
          {groups.slice(0,2).map(group=><div className="ph-period" key={group.key}>
            <dt title={group.basis}>
              <time dateTime={group.day}>{group.day.slice(5).replace('-','/')}</time>
              <span>{group.basis==='净值较前一期'?<><span className="ph-basis">净值</span>变动估算</>:group.basis+'估算'} · {group.items.length} 只</span>
            </dt>
            <dd className={masked?'':colorClass(group.total)}>{money(group.total,true)}</dd>
          </div>)}
          {!groups.length && <div className="ph-period"><dt>估算变动</dt><dd>暂无可比数据</dd></div>}
        </dl>
        {(!!missingCost.length || !!missingQuote.length || !!pending.length || !!unavailable || groups.length>2) && <div className="ph-caveat">
          {!!missingQuote.length && <p>有 {missingQuote.length} 只暂无报价，市值与盈亏暂不合计。</p>}
          {!!missingCost.length && <button type="button" onClick={e=>openBalance(missingCost[0],e.currentTarget)}>{missingCost.length} 只待补成本<ChevronRight size={14}/></button>}
          {!!pending.length && <button type="button" onClick={()=>reveal(pending[0])}>{pending.length} 只报价或份额待核对<ChevronRight size={14}/></button>}
          {!!unavailable && <p>{unavailable} 只未计入变动估算</p>}
          {groups.length>2 && <button type="button" onClick={e=>changesOpen(e.currentTarget)}>另有 {groups.length-2} 组变动<ChevronRight size={14}/></button>}
        </div>}
      </section>
      <HoldingsTable allocations={allocations} groups={groups} trends={dashboard.trends} masked={masked} money={money}
        status={status} expanded={expanded} onToggle={toggle} detail={detail}/>
      </>}
    </>}
    {!!held.length && layout!=='levels' && <div className="ph-foot">
      {layout==='table' && <p>{!!estimated.length && estimated.length+' 只按金额估算份额 · '}按当前数量估算价格变动的影响，不含期间交易、费用和分红</p>}
      {dashboard.hasFundTrades && (data.currency!=='CNY' || data.selected || layout==='table') &&
        <button type="button" onClick={()=>openActivity('all')}><History size={15}/>全部账户基金流水</button>}
      {!!watch.length && <button type="button" aria-expanded={showWatch}
        onClick={()=>setShowWatch(v=>!v)}>仅关注 {watch.length}<ChevronDown size={15}/></button>}
      <button type="button" className="ph-add-watch" onClick={e=>onManual(e.currentTarget)}>添加关注</button>
    </div>}
    {!!watch.length && (!held.length || showWatch) && <section className="ph-watch">
      <div className="ph-section"><h3>仅关注 <span>{watch.length}</span></h3><a href="#asset-board">全部看盘<ArrowUpRight size={15}/></a></div>
      {watch.slice(0,3).map(row=><div key={row.id}><Wallet size={16}/><span><b>{row.instrument.name}</b><small>{symbol(row)} · {row.account}</small></span>{prep(row)}</div>)}
    </section>}
    {notices}
    <InstallGuide/>
    {layout!=='table' && focused && <Modal title={focused.instrument.name} className="pf-dialog pf-detail" onClose={()=>setExpanded('')}>
      {detail(focused,focusMove?.value??null)}
    </Modal>}
    {activity && <Suspense fallback={<p role="status">正在打开基金流水…</p>}>
      <FundActivity initial={activity==='all'?'journal':activity} history={book.history} failed={!!book.failed}
        funds={activity==='all'?(dashboard.fundHoldings??[]):personalFunds}
        masked={masked} close={()=>openActivity(null)} reload={book.reload} done={saved}/>
    </Suspense>}
    {movementOpen && <MovementPanel channels={dashboard.channels} hasFunds={!!dashboard.fundHoldings?.length || !!preferences.fundChannels?.length} preferences={preferences} changes={changes} onSaved={onMovementSaved} onReload={onReload} money={money}
      masked={masked} onClose={()=>setMovementOpen(false)} plans={plans}
      onLevels={()=>{setMovementOpen(false);choose('levels');}}
      onRules={records=>{setMovementOpen(false);onReminderRules(records);}}
      onDetail={row=>{
        setMovementOpen(false);
        if(data.selected && row.account!==data.selected)onAccount(row.account);
        onCurrency(row.instrument.currency);reveal(row);
      }}/>}
    {showAccounts && <Modal title="选择账户" className="ph-accounts" onClose={()=>setShowAccounts(false)}>
      {['',...data.accounts].map(choice=><button type="button" key={choice} aria-pressed={choice===data.selected} onClick={()=>{onAccount(choice);onCurrency('');setExpanded('');setShowAccounts(false);}}>
        {choice || '全部账户'}{choice===data.selected && <Check size={16}/>}</button>)}
    </Modal>}
  </main>;
}
