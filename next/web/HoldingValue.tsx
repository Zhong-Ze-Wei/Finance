import { Bell, History, Pencil } from 'lucide-react';
import type { PositionView, Quote } from '../shared/contracts.ts';
import { canRecordHolding, hasOpenHolding } from '../shared/holding.ts';
import { colorClass, dateTime, formatNumber, formatPrice } from './api.ts';

type Amounts = Pick<PositionView,'costValue'|'marketValue'|'profit'|'profitPercent'>;

export function holdingAmount(value:string, showSign=false) {
  const number = Number(value);
  const text = number!==0 && Math.abs(number)<0.01 ? formatPrice(value) : formatNumber(value);
  return showSign && number>0 ? '+'+text : text;
}

export function HoldingValue({values,currency,quote,preview=false,realized,closed=false}:{values:Amounts; currency:string; quote?:Quote|null; preview?:boolean; realized?:string; closed?:boolean}) {
  const {costValue,marketValue,profit,profitPercent} = values;
  if (closed && realized!==undefined) return <div className="holding-value">
    <div className="holding-value__lead">
      <span>记账以来已实现</span>
      <strong className={colorClass(realized)} title={`${realized} ${currency}`}>{holdingAmount(realized,true)} <small>{currency}</small></strong>
    </div>
    <dl className="holding-value__totals">
      <div><dt>市值</dt><dd>{holdingAmount(marketValue??'0')} <small>{currency}</small></dd></div>
    </dl>
  </div>;
  return <div className="holding-value">
    <div className="holding-value__lead">
      <span>{preview ? '市值预览' : '市值'}</span>
      {marketValue===null ? <strong className="holding-value__unknown">暂无行情</strong>
        : <strong title={`${marketValue} ${currency}`}>{holdingAmount(marketValue)} <small>{currency}</small></strong>}
    </div>
    <dl className="holding-value__totals">
      <div><dt>持仓成本</dt><dd>{costValue===null ? '成本待补' : <span title={`${costValue} ${currency}`}>{holdingAmount(costValue)} <small>{currency}</small></span>}</dd></div>
      <div><dt>浮动盈亏</dt><dd className={colorClass(profit)} title={profit===null?undefined:`${profit} ${currency}`}>
        {profit===null ? '—' : <>{holdingAmount(profit,true)} <small>{currency}</small>{profitPercent!==null && <span className="holding-value__rate"> {holdingAmount(profitPercent,true)}%</span>}</>}
      </dd></div>
      {realized!==undefined && <div><dt>记账以来已实现</dt><dd className={colorClass(realized)} title={`${realized} ${currency}`}>{holdingAmount(realized,true)} <small>{currency}</small></dd></div>}
    </dl>
    {(quote || (costValue==='0' && profit!==null)) && <div className="holding-value__note">
      {quote && <span>{quote.quality==='stale' ? '最近可用行情' : '行情'} {preview && <>{formatPrice(quote.price)} {quote.currency} · </>}
        <time dateTime={quote.asOf}>{dateTime(quote.asOf)}</time></span>}
      {costValue==='0' && profit!==null && <span>成本为 0，收益率无法计算</span>}
    </div>}
  </div>;
}

export function HoldingOverview({position,onEdit,onLedger,onProfitRule}:{position:PositionView;onEdit:(trigger:HTMLButtonElement)=>void;onLedger:(trigger:HTMLButtonElement)=>void;onProfitRule:()=>void}) {
  if (position.holdingEnabled===false) return null;
  const canRecordTrades = canRecordHolding(position.instrument);
  const currency = position.instrument.currency;
  const open = hasOpenHolding(position);
  return <section className="holding-overview" aria-label="持仓估值" tabIndex={-1}>
    <div className="holding-overview__header">
      <div className="holding-overview__heading">
        <h3>{open ? (position.direction==='short' ? '空头持仓' : '持仓') : '当前未持有'}</h3>
        {open && position.averageCostKnown!==false && <span title={`${position.averageCost} ${currency}`}>均价 {formatPrice(position.averageCost)} {currency}</span>}
      </div>
      <div className="holding-overview__actions">
        {!position.holdingSummary && <button className="button button--ghost" aria-haspopup="dialog" onClick={event=>onEdit(event.currentTarget)}><Pencil size={15} aria-hidden="true"/>{position.averageCostKnown===false?'补填成本':'编辑持仓'}</button>}
        {canRecordTrades && <button className="button button--ghost" aria-haspopup="dialog" onClick={event=>onLedger(event.currentTarget)}><History size={15} aria-hidden="true"/>成交记录</button>}
      </div>
    </div>
    <HoldingValue values={position} currency={currency} quote={open?position.quote:null} realized={position.holdingSummary?.realizedProfit} closed={!open}/>
    {open && position.averageCostKnown!==false && <button className="text-button holding-overview__alert" onClick={onProfitRule}><Bell size={15} aria-hidden="true"/>设置盈利提醒</button>}
  </section>;
}
