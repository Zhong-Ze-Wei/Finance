import { useState, type ReactNode } from 'react';
import { ArrowUpRight, Bell, ChartNoAxesCombined, Check, ChevronDown, ChevronRight, Eye, EyeOff, History, Layers, Pencil, Plus, Wallet } from 'lucide-react';
import type { Dashboard, MovementPreferences, PositionView } from '../shared/contracts.ts';
import { canRecordHolding } from '../shared/holding.ts';
import { colorClass, dateTime, formatNumber, formatPrice, signed } from './api.ts';
import { holdingAmount } from './HoldingValue.tsx';
import MovementPanel from './MovementPanel.tsx';
import { movements, portfolio, type PortfolioRow } from './portfolio.ts';
import { InstallGuide } from './InstallGuide.tsx';
import { Modal } from './Modal.tsx';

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
  onImport:(id?:string)=>void;
  onRemoveFund:(id:string,version:number)=>void;
  quoteStatus:(row:PositionView)=>{label:string;tone:string}|null;
  notices:ReactNode;
  movementOpen:boolean;
  setMovementOpen:(open:boolean)=>void;
  onMovementSaved:(changes:MovementPreferences)=>void;
  onReload:()=>void;
  onReminderRules:()=>void;
};

function symbol(row:PortfolioRow) {
  return row.instrument.symbol.split(':').at(-1);
}

function quantity(row:PortfolioRow) {
  if(row.fund?.amount)return '约 '+Number(row.quantity).toLocaleString('zh-CN',{maximumFractionDigits:4})+' 份';
  const unit = row.instrument.type==='stock' ? '股' : row.instrument.type==='crypto'
    ? row.instrument.priceId.split('-')[0] : '份';
  const [integer,fraction]=row.quantity.split('.');
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g,',') + (fraction ? '.'+fraction : '') + ' '+unit;
}

export default function PortfolioHome({ dashboard, account, onAccount, currency, onCurrency, onEdit,
  onChart, onRules, onManual, onImport, onRemoveFund, quoteStatus, notices, movementOpen,setMovementOpen,onMovementSaved,onReload,onReminderRules }:Props) {
  const [masked,setMasked]=useState(false);
  const [showAccounts,setShowAccounts]=useState(false);
  const [expanded,setExpanded]=useState('');
  const [all,setAll]=useState(false);
  const data=portfolio(dashboard.positions,account,currency,dashboard.fundHoldings);
  const { held, watching, allocations, rows, marketValue, profit, missingCost, missingQuote }=data;
  const watch=watching.filter(p=>canRecordHolding(p.instrument));
  const visible=allocations.slice(0,all?undefined:5);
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
  const latest=movements(rows,preferences.threshold,comparable).groups[0];
  const changesOpen=(trigger:HTMLButtonElement)=>{trigger.focus({preventScroll:true});setMovementOpen(true);};
  const estimated=rows.filter(row=>row.fund?.amount);
  const fundDates=[...new Set(rows.flatMap(row=>row.fund?[row.fund.nav.day]:[]))].sort();
  const openBalance=(row:PortfolioRow,button:HTMLButtonElement)=>{
    if(row.fund){button.focus({preventScroll:true});onImport(row.id);}
    else onEdit(row,button);
  };
  const pending=rows.filter(row=>status(row)?.tone==='warning' || !row.quote);
  const amountsEnabled=marketValue!==null && Number(marketValue)>0 && !masked;
  const alertCounts = new Map<string,number>();
  for (const rule of dashboard.rules) if(rule.enabled) alertCounts.set(rule.positionId,(alertCounts.get(rule.positionId)??0)+1);
  function toggle(row:PortfolioRow) { setExpanded(prev=>prev===row.id?'':row.id); }
  function reveal(row:PortfolioRow) {
    setAll(true);setExpanded(row.id);
    requestAnimationFrame(()=>{
      const button=document.getElementById('holding-'+row.id);
      button?.focus({preventScroll:true});
      button?.scrollIntoView({block:'nearest'});
    });
  }
  function openImport(trigger:HTMLButtonElement) { trigger.focus({preventScroll:true});onImport(); }
  function prep(row:PortfolioRow) {
    if (row.fund) return <button className="ph-edit" type="button" onClick={e=>openBalance(row,e.currentTarget)}><Pencil size={15}/>更新持仓</button>;
    return <button className="ph-edit" type="button" onClick={e=>onEdit(row,e.currentTarget)}>
      {row.holdingSummary ? <History size={16}/> : <Pencil size={15}/>}
      {row.holdingSummary ? '成交记录' : row.holdingEnabled===false ? '录持仓' : row.averageCostKnown===false ? '补成本' : '编辑持仓'}
    </button>;
  }
  return <main className="ph" aria-label="我的持仓">
    <div className="ph-heading">
      <div><h2>我的持仓</h2>
        {data.accounts.length>1 ?
          <button type="button" className="ph-account" aria-haspopup="dialog" onClick={e=>{e.currentTarget.focus({preventScroll:true});setShowAccounts(true);}}>
            <span>{data.selected || '全部账户'}</span><ChevronDown size={14}/></button>
          : data.accounts[0] && data.accounts[0]!=='我的账户' ? <span className="ph-single">{data.accounts[0]}</span>:null}
      </div>
      <div className="ph-tools">
        <button type="button" className="ph-manual" onClick={e=>onManual(e.currentTarget)}>添加关注</button>
        {!!held.length && <button type="button" className="button button--primary ph-import" onClick={e=>openImport(e.currentTarget)}><Plus size={19}/>录入资产</button>}
      </div>
    </div>
    {held.length===0 ? <section className="ph-start">
      <div className="ph-illustration" aria-hidden="true">
        <div><Layers size={24}/><i/><i/><i/></div><span><Plus size={26}/></span>
      </div>
      <div className="ph-intro">
        <h3>先记下你持有的资产</h3>
        <p>选一只基金、股票或 ETF。填金额或数量就能开始追踪，成本随时补。</p>
        <button type="button" className="button button--primary ph-import" onClick={e=>openImport(e.currentTarget)}><Plus size={19}/>录入已有资产</button>
        <button type="button" className="ph-secondary" onClick={e=>onManual(e.currentTarget)}>先加关注<ChevronRight size={15}/></button>
      </div>
    </section> : <>
      <section className="ph-summary" aria-label="持仓概况">
        <div className="ph-totals">
          <div className="ph-cap">
            <span>{data.hasShort?'多空市值绝对值合计':'持仓市值'} · {currencyLabel}</span>
            <button type="button" aria-label={masked?'显示金额和数量':'隐藏金额和数量'} aria-pressed={masked} onClick={()=>setMasked(v=>!v)}>
              {masked?<EyeOff size={17}/>:<Eye size={17}/>}</button>
          </div>
          {data.currencies.length>1 && <div className="ph-currencies" role="group" aria-label="按币种分开查看">
            {data.currencies.map(c=><button type="button" key={c} aria-pressed={data.currency===c} onClick={()=>{onCurrency(c);setAll(false);setExpanded('');}}>{c}</button>)}
          </div>}
          <strong className="ph-total" data-long={String(marketValue).split('.')[0].length>9 || undefined}>{money(marketValue)}</strong>
          <dl className="ph-numbers">
            <div><dt>浮动盈亏{!masked && data.returnRate!==null && <small> {signed(data.returnRate)}%</small>}</dt><dd className={masked?'':colorClass(profit)}>{!masked && missingCost.length?'成本待补':money(profit,true)}</dd></div>
            <div><dt>持仓成本</dt><dd>{money(data.cost)}</dd></div>
          </dl>
          {missingQuote.length>0?<p className="ph-caveat">有 {missingQuote.length} 只暂无报价，市值与盈亏暂不合计。</p>
            :rows.some(row=>row.quote?.quality==='stale') && <p className="ph-caveat">含最近可用报价，可展开持仓核对时间。</p>}
          {!!fundDates.length && <p className="ph-caveat">基金净值 {fundDates.length>2?fundDates[0]+' 至 '+fundDates.at(-1):fundDates.map(day=>day.slice(5)).join(' / ')}
            {!!estimated.length && ' · '+estimated.length+' 只按金额估算份额'}</p>}
          {amountsEnabled && <div className="ph-weights" aria-hidden="true">{allocations.map(({row,percent},i)=>
            <i className={'ph-swatch ph-swatch--'+(i%6)} key={row.id} style={{flexGrow:percent??0}}/>)}</div>}
        </div>
        <div className="ph-focus">
          <h3>持仓动态</h3>
          <button type="button" className="ph-signal ph-moves" onClick={e=>changesOpen(e.currentTarget)}>
            <span><small>{latest?latest.day.slice(5)+' · '+latest.basis+' · '+latest.items.length+' 笔估算':'最近变化'}</small>
              <b>{changes.alerts.length?<><Bell size={14}/> {data.accounts.length>1 || data.currencies.length>1?'全部账户 · ':''}{changes.alerts.length} 笔波动提醒</>:'查看持仓波动'}</b></span>
            <strong className={masked?'':colorClass(latest?.total)}>{latest?money(latest.total,true):'待更新'}</strong><ChevronRight size={17}/>
          </button>
          {missingCost.length>0 && <button className="ph-signal" type="button" onClick={e=>openBalance(missingCost[0],e.currentTarget)}>
            <span><small>{missingCost.length} 只待补成本</small><b>{missingCost[0].instrument.name}</b></span>
            <strong>补成本</strong><ChevronRight size={17}/></button>}
          {pending.length>0 && <button className="ph-signal" type="button" onClick={()=>reveal(pending[0])}>
            <span><small>{pending.length} 只报价待核对</small><b>{pending[0].instrument.name}</b></span>
            <strong>查看</strong><ChevronRight size={17}/></button>}
          {!missingCost.length && !pending.length && amountsEnabled && <button className="ph-signal" type="button" onClick={()=>reveal(allocations[0].row)}>
            <span><small>{currencyLabel} 持仓占比最高</small><b>{allocations[0].row.instrument.name}</b></span>
            <strong>{allocations[0].percent?.toFixed(1)}%</strong><ChevronRight size={17}/></button>}

        </div>
      </section>
      <section className="ph-list" aria-label="持仓明细">
        <div className="ph-section"><h3>持仓明细 <span>{rows.length}</span></h3>
          <span>市值与浮动盈亏 · {currencyLabel}</span></div>
        {visible.map(({row,percent},i)=>{
          const open=expanded===row.id;
          const label=status(row);
          const hidden=dashboard.board.hiddenIds.includes(row.id);
          return <article key={row.id} className="ph-row">
            <button id={'holding-'+row.id} type="button" className="ph-line" aria-expanded={open} onClick={()=>toggle(row)}>
              <i aria-hidden="true" className={'ph-swatch ph-swatch--'+(i%6)}/>
              <span className="ph-identity" data-fund={!!row.fund || undefined}><b>{row.instrument.name}</b>
                <small>{row.direction==='short'?'空头 · ':''}{symbol(row)}{!data.selected && data.accounts.length>1 && ' · '+row.account}</small></span>
              <span className="ph-qty"><b>{row.fund && <span className="ph-shortcode">{row.fund.code} · </span>}{hide(quantity(row))}</b>
                <small>{masked?'':label?.label || (percent!==null?'占比 '+percent.toFixed(1)+'%':'')}</small></span>
              <span className="ph-values"><b>{money(row.marketValue)}</b>
                <small className={masked?'':colorClass(row.profit)}>{!masked && row.averageCostKnown===false?'成本待补':money(row.profit,true)}</small></span>
              <ChevronDown size={17} aria-hidden="true"/>
            </button>
            {open && <div className="ph-detail">
              <dl><div><dt>持有数量</dt><dd>{hide(quantity(row))}</dd></div>
                <div><dt>平均成本</dt><dd>{hide(row.averageCostKnown===false?'待补':row.fund?formatNumber(row.averageCost,4):formatPrice(row.averageCost))}</dd></div>
                <div><dt>{row.fund?'单位净值':'最近报价'}</dt><dd>{row.fund?row.fund.nav.value:formatPrice(row.quote?.price)}</dd></div>
                <div><dt>{row.fund?'净值日涨跌':row.instrument.market==='crypto'?'24 小时':'较前收'}</dt><dd className={colorClass(row.quote?.changePercent)}>{row.quote?.changePercent!=null?signed(row.quote.changePercent)+'%':'—'}</dd></div>
              </dl>
              <p>{label && label.label+' · '}{row.fund?row.fund.nav.day+' · ':row.quote?dateTime(row.quote.asOf)+' · ':''}{row.instrument.symbol} · {row.account}{hidden?' · 看盘卡片已隐藏':''}</p>
              {row.fund && <>
                <p>净值来源 · 天天基金{row.fund.checkedAt?' · 检查于 '+dateTime(row.fund.checkedAt):''}</p>
                {row.fund.amount && <p>{row.fund.anchor.day} {row.fund.purchaseFee===undefined?'持有':'净买入'} {money(row.fund.amount)} 元，按净值 {row.fund.anchor.value} 估算。交易、分红后请核对份额。</p>}
                {row.fund.purchaseFee!==undefined && <p>确认日 {row.fund.anchor.day} · 手续费 {money(row.fund.purchaseFee)} 元。分红、再投资或多次买卖后请核对持仓。</p>}
                {row.fund.reportedProfit!==undefined && <p>成本按录入时的金额减去持有盈亏推算。</p>}
                {row.fund.needsReview && <p role="status">期间有净值修订或分红等变动，当前金额和盈亏待核对。</p>}
                {!!row.fund.recent.length && <details className="ph-history"><summary>历史净值</summary>
                  <ol>{row.fund.recent.map(entry=><li key={entry.day}><time>{entry.day}</time><b>{entry.value}</b>
                    <span className={colorClass(entry.change)}>{entry.change===null?'—':signed(entry.change)+'%'}</span></li>)}</ol></details>}
              </>}
              <div>{prep(row)}
                {row.fund ? <>
                  <a href={'https://fund.eastmoney.com/'+row.fund.code+'.html'} target="_blank" rel="noreferrer">查来源<ArrowUpRight size={14}/></a>
                  <button type="button" onClick={()=>onRemoveFund(row.id,row.fund.version)}>移除</button>
                </> : <><button type="button" onClick={()=>onRules(row)}><Bell size={15}/>提醒{alertCounts.has(row.id)?' '+alertCounts.get(row.id):''}</button>
                {!hidden && <button type="button" onClick={()=>onChart(row)}><ChartNoAxesCombined size={16}/>看盘</button>}</>}
              </div>
            </div>}
          </article>;
        })}
        {allocations.length>5 && <button type="button" className="ph-more" onClick={()=>setAll(!all)}>{all?'收起':'查看全部 '+rows.length+' 只'}</button>}
      </section>
    </>}
    {!!watch.length && <section className="ph-watch">
      <div className="ph-section"><h3>仅关注 <span>{watch.length}</span></h3><a href="#asset-board">全部看盘<ArrowUpRight size={15}/></a></div>
      {watch.slice(0,3).map(row=><div key={row.id}><Wallet size={16}/><span><b>{row.instrument.name}</b><small>{symbol(row)} · {row.account}</small></span>{prep(row)}</div>)}
    </section>}
    {notices}
    <InstallGuide/>
    {movementOpen && <MovementPanel preferences={preferences} changes={changes} onSaved={onMovementSaved} onReload={onReload} money={money}
      masked={masked} onClose={()=>setMovementOpen(false)} onRules={()=>{setMovementOpen(false);onReminderRules();}}
      onDetail={row=>{
        setMovementOpen(false);
        if(data.selected && row.account!==data.selected)onAccount(row.account);
        onCurrency(row.instrument.currency);reveal(row);
      }}/>}
    {showAccounts && <Modal title="选择账户" className="ph-accounts" onClose={()=>setShowAccounts(false)}>
      {['',...data.accounts].map(choice=><button type="button" key={choice} aria-pressed={choice===data.selected} onClick={()=>{onAccount(choice);onCurrency('');setExpanded('');setShowAccounts(false);setAll(false);}}>
        {choice || '全部账户'}{choice===data.selected && <Check size={16}/>}</button>)}
    </Modal>}
  </main>;
}
