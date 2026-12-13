import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Banknote, Check, LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import type { HoldingLedgerView, HoldingTrade, Position, PositionView } from '../shared/contracts.ts';
import { holdingTradeAmounts, parseHoldingDraft, valueHolding } from '../shared/holding.ts';
import { ApiError, api, formatPrice, json } from './api.ts';
import { Empty, ErrorBox, Field, Loading, Modal } from './components.tsx';
import { HoldingValue, holdingAmount } from './HoldingValue.tsx';

const localDateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
const calendarZone = localDateTimeFormat.resolvedOptions().timeZone;
function localTime(iso?: string) {
  const date = iso ? new Date(iso) : new Date();
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime()-offset).toISOString().slice(0,16);
}

type Draft = Omit<HoldingTrade,'executedAt'> & { localTime: string; executedAt?: string };
function newTrade(side: HoldingTrade['side']): Draft {
  return {id:crypto.randomUUID(),side,localTime:localTime(),price:'',fee:'',input:'',inputMode:'amount'};
}
function normalizeDraft(draft: Draft): HoldingTrade | null {
  const amounts = parseHoldingDraft(draft.input,draft.price);
  const fee = parseHoldingDraft('1',draft.fee || '0')?.averageCost;
  const time = new Date(draft.localTime);
  if (!amounts || amounts.averageCost==='0' || fee===undefined || !Number.isFinite(time.getTime())) return null;
  return {
    id:draft.id,side:draft.side,executedAt:draft.executedAt && localTime(draft.executedAt)===draft.localTime ? draft.executedAt : time.toISOString(),inputMode:draft.inputMode,
    input:amounts.quantity,price:amounts.averageCost,fee,
  };
}

export default function HoldingLedger({position,onClose,onSaved,onManual,backLabel}: {
  position: PositionView;
  onClose: () => void;
  onSaved: (position: Position) => void;
  onManual: () => void;
  backLabel?: string;
}) {
  const path = `/positions/${encodeURIComponent(position.id)}/trades`;
  const currency = position.instrument.currency;
  const isShort = position.holdingEnabled!==false && position.direction==='short';
  const increase: HoldingTrade['side'] = isShort ? 'sell' : 'buy';
  const sideLabels = isShort ? {buy:'买入平空',sell:'卖出开空'} : {buy:'买入',sell:'卖出'};
  const [view,setView] = useState<HoldingLedgerView|null>(null);
  const [draft,setDraft] = useState<Draft|null>(()=>position.holdingEnabled===false?newTrade(increase):null);
  const [removeId,setRemoveId] = useState<string|null>(null);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState<string|null>(null);
  const [conflict,setConflict] = useState(false);
  const [revision,setRevision] = useState(0);
  const [visibleCount,setVisibleCount] = useState(20);
  const [saving,setSaving] = useState(false);
  const action = useRef<HTMLButtonElement|null>(null);
  const entryInput = useRef<HTMLInputElement|null>(null);
  useEffect(()=>{
    const request = new AbortController();
    void api<HoldingLedgerView>(path,{signal:request.signal}).then(result=>{
      if (!request.signal.aborted) setView(result);
    }).catch(e=>{ if (!request.signal.aborted) setError((e as Error).message); });
    return ()=>request.abort();
  },[path,revision]);
  useEffect(()=>{
    if (draft?.id && view && !window.matchMedia('(pointer: coarse)').matches) entryInput.current?.focus({preventScroll:true});
  },[draft?.id,Boolean(view)]);
  const edited = view?.ledger.trades.find(item=>item.id===draft?.id);
  const normalized = draft && normalizeDraft(draft);
  const preview = normalized && holdingTradeAmounts(normalized);
  const trades = view ? [...view.ledger.trades].reverse().sort((a,b)=>b.executedAt.localeCompare(a.executedAt)) : [];
  const opening = view?.ledger.opening;
  const costPending = view?.position.averageCostKnown===false;

  function refresh() {
    setDraft(draft && !edited?draft:null);
    setRemoveId(null);setError(null);setConflict(false);setView(null);
    setRevision(value=>value+1);
  }
  function beginEdit(trade?: HoldingTrade) {
    setDraft(trade ? {...trade,localTime:localTime(trade.executedAt)} : newTrade(increase));
    setNotice('');setError(null);setRemoveId(null);
  }
  function backToRecords() {
    setDraft(null);setError(null);
    requestAnimationFrame(()=>action.current?.focus({preventScroll:true}));
  }
  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(previous=>previous ? {...previous,[key]:value} : previous);
  }
  async function mutate(trade: HoldingTrade | null, continueEntry = false) {
    if (!view || saving || conflict) return;
    setSaving(true);setError(null);setNotice('');
    try {
      const version = view.position.version;
      const result = trade
        ? await api<HoldingLedgerView>(edited?`${path}/${trade.id}`:path,json({...trade,version},edited?'PATCH':'POST'))
        : await api<HoldingLedgerView>(`${path}/${removeId}?version=${version}`,{method:'DELETE'});
      setView(result);onSaved(result.position);setRemoveId(null);
      setNotice(trade?'成交已保存。':'成交已删除。');
      if (continueEntry) setDraft({...newTrade(increase),inputMode:trade!.inputMode,localTime:localTime(trade!.executedAt)});
      else backToRecords();
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status===409) setConflict(true);
    } finally { setSaving(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!normalized || !preview) {setError('请核对时间、金额、数量、单价和手续费。');return;}
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    void mutate(normalized,submitter?.hasAttribute('data-continue'));
  }
  return <Modal title={draft && !view?.position.holdingSummary && !opening?'记一笔成交':'成交记录'} backLabel={backLabel}
    subtitle={`${position.instrument.name} · ${currency}`} variant="center" className="modal--holding modal--holding-ledger" restoreFocus={false}
    onClose={()=>{if(!saving)onClose();}}>
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <ErrorBox message={error}/>}
    {(!view && error || conflict) && <button className="button" onClick={refresh}>重新读取记录</button>}
    {!view && !error && <Loading text="正在读取成交记录…"/>}
    {view && <>
      {!draft && view.position.holdingEnabled!==false && <>
        <HoldingValue values={valueHolding(view.position,position.quote?.price)} currency={currency}
          realized={view.position.holdingSummary?.realizedProfit} closed={view.position.quantity==='0'}/>
        <p className="form-note">{Number(view.position.quantity)>0
          ? costPending ? `数量 ${view.position.quantity} · 成本待补`
            : `数量 ${view.position.quantity} · 均价 ${formatPrice(view.position.averageCost)} ${currency}` : '当前未持有'}</p>
      </>}
      {opening && <div className="holding-ledger__opening">
        <strong>期初持仓</strong>
        <span>{opening.quantity} 单位 · 均价 {formatPrice(opening.averageCost)} {currency}</span>
        {opening.carryingCost!==undefined && <span title={opening.carryingCost}>期初成本 {holdingAmount(opening.carryingCost)} {currency}</span>}
        {!view.position.holdingSummary && <small>保存首笔成交后，现有持仓会作为后续记账的起点。</small>}
      </div>}
      {costPending ? <div className="holding-ledger__opening">
        <span>补填现有持仓成本后，可以记录后续成交。</span>
        <button type="button" className="button button--primary" onClick={onManual}>补填成本</button>
      </div> : draft ? <form className="form holding-ledger__form" onSubmit={submit}>
        <div className="holding-ledger__choices">
          <div className="segmented" role="group" aria-label="成交方向">
            {(['buy','sell'] as const).map(side=><button key={side} type="button" aria-pressed={draft.side===side} className={draft.side===side?'is-active':''} onClick={()=>change('side',side)}>{sideLabels[side]}</button>)}
          </div>
          <div className="segmented" role="group" aria-label="成交录入方式">
            {(['amount','quantity'] as const).map(mode=><button key={mode} type="button" aria-pressed={draft.inputMode===mode} className={draft.inputMode===mode?'is-active':''} onClick={()=>{if(mode!==draft.inputMode)setDraft({...draft,inputMode:mode,input:preview?(mode==='quantity'?preview.quantity:preview.gross):''});}}>{mode==='amount'?'按金额':'按数量'}</button>)}
          </div>
        </div>
        <div className="form__grid">
          <Field label={draft.inputMode==='amount'?`成交金额（${currency}）`:'成交数量'} hint={draft.inputMode==='amount'?'成交金额不含手续费。':undefined}>
            <input ref={entryInput} inputMode="decimal" value={draft.input} onChange={e=>change('input',e.target.value)} required/>
          </Field>
          <Field label={`成交单价（${currency}）`}>
            <input inputMode="decimal" value={draft.price} onChange={e=>change('price',e.target.value)} required/>
          </Field>
          <Field label={`手续费（${currency}，可选）`}><input inputMode="decimal" placeholder="0" value={draft.fee} onChange={e=>change('fee',e.target.value)}/></Field>
          <Field label="成交时间" hint={calendarZone}><input type="datetime-local" value={draft.localTime} onChange={e=>change('localTime',e.target.value)} required/></Field>
        </div>
        {preview && <p className="form-note" aria-live="polite">{draft.inputMode==='amount'
          ? `约 ${preview.quantity} 单位` : `成交金额 ${holdingAmount(preview.gross)} ${currency}`}</p>}
        <div className="modal__actions holding-ledger__actions">
          {view.position.holdingEnabled===false && !backLabel && <button type="button" className="text-button" disabled={saving} onClick={onManual}><Banknote size={16}/>按现有持仓录入</button>}
          {view.position.holdingEnabled!==false && <button type="button" className="button" disabled={saving} onClick={backToRecords}>返回记录</button>}
          <button className="button button--primary" disabled={saving || conflict}>{saving ? <LoaderCircle className="spin" size={16}/> : <Check size={16}/>}保存成交</button>
          {!edited && view.position.holdingSummary && <button className="button" data-continue disabled={saving || conflict}>保存并继续</button>}
        </div>
      </form> : <>
        <button ref={action} className="button button--primary holding-ledger__add" onClick={()=>beginEdit()}><Plus size={16}/>记一笔成交</button>
        {trades.length===0 ? <Empty title="还没有成交记录"/> : <ul className="holding-ledger__entries" aria-label="已记录成交">
          {trades.slice(0,visibleCount).map(trade=>{
            const amounts = holdingTradeAmounts(trade);
            return <li key={trade.id}>
              <div className="holding-ledger__record">
                <div><strong>{sideLabels[trade.side]} · {holdingAmount(amounts?.gross??'0')} {currency}</strong>
                  <time dateTime={trade.executedAt}>{localDateTimeFormat.format(new Date(trade.executedAt))}</time>
                  <span>{amounts?.quantity} 单位 · 单价 {formatPrice(trade.price)}{trade.fee!=='0'&&` · 手续费 ${holdingAmount(trade.fee)}`}</span>
                </div>
                <div className="holding-overview__actions">
                  <button className="button button--icon" aria-label="更正该笔成交" onClick={()=>beginEdit(trade)} disabled={saving}><Pencil size={16}/></button>
                  <button className="button button--icon" aria-label="删除该笔成交" onClick={()=>{setRemoveId(trade.id);setError(null);setNotice('');}} disabled={saving}><Trash2 size={16}/></button>
                </div>
              </div>
              {removeId===trade.id && <div className="holding-ledger__confirm"><span>删除后将重新计算持仓和盈亏。</span>
                <button className="button" disabled={saving} onClick={()=>setRemoveId(null)}>取消</button>
                <button className="button button--danger" disabled={saving || conflict} onClick={()=>void mutate(null)}>确认删除</button>
              </div>}
            </li>;
          })}
        </ul>}
        {trades.length>visibleCount && <button className="button" onClick={()=>setVisibleCount(count=>count+20)}>查看更多成交</button>}
      </>}
    </>}
  </Modal>;
}
