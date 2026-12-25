import { useState } from 'react';
import { ArrowLeftRight, ChevronRight, History } from 'lucide-react';
import type {FundView} from '../shared/fund.ts';
import {fillFund, type FundOrder, type PortfolioHistory} from '../shared/portfolio-book.ts';
import {api, colorClass, formatNumber, json} from './api.ts';
import {holdingAmount} from './HoldingValue.tsx';
import {Modal} from './Modal.tsx';

type Props={
  funds:FundView[];
  initial:FundView|'pick'|'journal';
  history?:PortfolioHistory;
  masked:boolean;
  failed:boolean;
  close:()=>void;
  reload:()=>void;
  done:(message:string)=>void;
};

export default function FundActivity({funds,initial,history,masked,failed,close,reload,done}:Props) {
  const [view,setView]=useState(initial);
  const [busy,pending]=useState(false);
  const [error,warn]=useState('');
  const [confirm,reverse]=useState('');
  const journal=view==='journal';
  const fund=typeof view==='object'?view:undefined;
  const amount=(n:string,signed=false)=>masked?'••••':holdingAmount(n,signed);
  async function undo(id:string) {
    pending(true);warn('');
    try {
      await api('/fund-trades/'+encodeURIComponent(id)+'/reverse',json({}));
      done('已撤销登记，持仓恢复到这笔交易前。');
    } catch(e) { warn((e as Error).message);reload(); }
    finally {pending(false);}
  }
  function go(target:typeof view) { setView(target);reverse('');warn(''); }
  return <Modal className="pf-dialog" onClose={()=>{if(!busy)close();}}
    title={journal?'基金流水':fund?'登记确认成交':'选择已有基金'} subtitle={fund?fund.name+' · '+fund.account:undefined}>
    {journal?<div className="pf-journal">
      <p>按登记时间排序。买入计入净投入，卖出按实际到账冲减，费用已计入。手动更新余额另作校准。</p>
      {!!funds.length && !masked && <button type="button" onClick={()=>go('pick')}><ArrowLeftRight size={15}/>登记买卖</button>}
      {failed?<button type="button" onClick={reload}>读取失败，重试</button>:!history?<p>正在读取…</p>:!history.trades.length?
        <div className="pf-pending"><History size={22}/>这里会保留买卖记录，原有余额作为起点。</div>:
        history.trades.map(t=><article key={t.id}>
          <header><strong>{t.side==='buy'?'买入':'卖出'} · {t.name}</strong>
            {t.reversedAt?<small>已撤销</small>:<b>{amount(t.cash,true)}</b>}</header>
          <p>{t.account} · 净值日 {t.day} · {t.price} × {masked?'••••':formatNumber(t.quantity,4)} 份</p>
          <p>费用 {amount(t.fee)} 元{t.realized!==null && ' · 已实现 '+amount(t.realized,true)+' 元'} · 余 {masked?'••••':formatNumber(t.balance,4)} 份</p>
          {t.undoable && !masked && (confirm===t.id?<div className="pf-undo">
            <span>恢复到这笔成交之前？</span>
            <button type="button" disabled={busy} onClick={()=>reverse('')}>取消</button>
            <button type="button" disabled={busy} onClick={()=>void undo(t.id)}>确认撤销</button>
          </div>:<button type="button" onClick={()=>reverse(t.id)}>撤销登记</button>)}
        </article>)}
    </div>:masked?<p>金额已隐藏。请显示金额后再核对成交。</p>:!fund?<div className="pf-pick">
      {funds.map(f=><button type="button" key={f.id} onClick={()=>go(f)}>
        <span><b>{f.name}</b><small>{f.code} · {f.account}</small></span>
        <strong>{amount(f.value)}</strong><ChevronRight size={16}/></button>)}
      <button type="button" onClick={()=>go('journal')}><History size={15}/>查看流水</button>
    </div>:<FundForm key={fund.id} fund={fund} busy={busy} pending={pending} warn={warn} done={done} journal={()=>go('journal')}/>}
    {error && <p className="pf-error" role="alert">{error}</p>}
  </Modal>;
}

function FundForm({fund,busy,pending,warn,done,journal}:{
  fund:FundView;busy:boolean;pending:(b:boolean)=>void;warn:(msg:string)=>void;
  done:Props['done'];journal:()=>void;
}) {
  const [id]=useState(()=>crypto.randomUUID());
  const dates=fund.recent.filter(n=>n.day>=(fund.lastTradeDay??fund.anchor.day));
  const [day,date]=useState(dates[0]?.day??'');
  const [side,choose]=useState<FundOrder['side']>('buy');
  const [inputMode,mode]=useState<FundOrder['inputMode']>('amount');
  const [input,value]=useState('');
  const [fee,charge]=useState('');
  const nav=dates.find(n=>n.day===day);
  const order:FundOrder={id,day,price:nav?.value??'',side,inputMode,input:input.trim(),fee:fee.trim()||'0',version:fund.version};
  const fill=input && nav?fillFund(order,fund,nav):null;
  const buying=side==='buy';
  const estimate=inputMode==='amount'||fund.amount||fund.estimatedTrade;
  const blocked=fund.needsReview || !!fund.failedAt || !nav || fund.totalCost===undefined;
  function change(side:FundOrder['side']) {
    choose(side);mode(side==='buy'?'amount':'quantity');value('');charge('');warn('');
  }
  async function submit() {
    if(busy || blocked || !fill || fill.error)return;
    pending(true);warn('');
    try {
      await api('/fund-holdings/'+encodeURIComponent(fund.id)+'/trades',json(order));
      done(buying?'已登记买入。':'已登记卖出。');
    } catch(e) {warn((e as Error).message);}
    finally {pending(false);}
  }
  return <form className="pf-fund-form" onSubmit={e=>{e.preventDefault();void submit();}}>
    <div className="pf-toggles" role="group" aria-label="买卖方向">
      <button type="button" aria-pressed={buying} onClick={()=>change('buy')}>买入</button>
      <button type="button" aria-pressed={!buying} onClick={()=>change('sell')}>卖出</button>
    </div>
    <p>现有{fund.amount||fund.estimatedTrade?'约 ':''}{formatNumber(fund.units,4)} 份 · 成本 {formatNumber(fund.totalCost)} 元</p>
    {blocked?<p role="alert">请先更新持仓，核对成本、净值和份额。</p>:<>
      <label>成交对应的净值日<select value={day} onChange={e=>date(e.target.value)}>
        {dates.map(n=><option key={n.day} value={n.day}>{n.day}　净值 {n.value}</option>)}
      </select></label>
      {buying && <div className="pf-toggles" role="group" aria-label="买入录入方式">
        <button type="button" aria-pressed={inputMode==='amount'} onClick={()=>{mode('amount');value('');}}>按金额</button>
        <button type="button" aria-pressed={inputMode==='quantity'} onClick={()=>{mode('quantity');value('');}}>按份额</button>
      </div>}
      <div className="pf-fields">
        <label>{inputMode==='amount'?'净申购金额（不含费用）':buying?'确认买入份额':'确认卖出份额'}
          <input inputMode="decimal" required value={input} placeholder="0.00" maxLength={50} onChange={e=>value(e.target.value)}/></label>
        <label>费用（元）<input inputMode="decimal" value={fee} maxLength={19} placeholder="0.00" onChange={e=>charge(e.target.value)}/></label>
      </div>
      {!buying && <button type="button" onClick={()=>value(fund.units)}>全部卖出{fund.amount||fund.estimatedTrade?'（估算份额）':''}</button>}
      {fill && (fill.error?<p className="pf-error" role="alert">{fill.error}</p>:<dl className="pf-preview">
        <div><dt>{buying?'实际付出':'预计到账'}</dt><dd>{formatNumber(Math.abs(Number(fill.cash)))} 元</dd></div>
        <div><dt>成交后份额</dt><dd>{estimate&&fill.balance!=='0'?'约 ':''}{formatNumber(fill.balance,4)} 份</dd></div>
        <div><dt>剩余成本</dt><dd>{formatNumber(fill.remainingCost)} 元</dd></div>
        {fill.realized!=null && <div><dt>已实现盈亏</dt><dd className={colorClass(fill.realized)}>{holdingAmount(fill.realized,true)} 元</dd></div>}
      </dl>)}
      <p>只记录已确认的成交，不会下单。按记账日计入净投入。{estimate?'金额换算的份额有误差，请与账单核对。':''}</p>
    </>}
    <div className="pf-actions"><button type="button" disabled={busy} onClick={journal}>基金流水</button>
      <button className="button button--primary" disabled={busy || blocked || !fill || !!fill.error} type="submit">
        {busy?'正在记录…':buying?'确认登记买入':'确认登记卖出'}</button></div>
  </form>;
}
