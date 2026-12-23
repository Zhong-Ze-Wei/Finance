import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Search, Sparkles, Check, ArrowRight, LoaderCircle, Info, History } from 'lucide-react';
import type { AssetSearchCandidate, AssetSearchResult, Instrument, Position, PositionView, Quote } from '../shared/contracts.ts';
import { holdingMaximum, holdingMinimumQuantity, holdingQuantityFromAmount, parseHoldingDraft, parseHoldingTotalCost, referencePriceOnly, valueHolding } from '../shared/holding.ts';
import { api, dateTime, formatPrice, json } from './api.ts';
import { ErrorBox, Field, Modal } from './components.tsx';
import { HoldingValue } from './HoldingValue.tsx';

export { RuleForm } from './RuleForm.tsx';
export { ChannelForm } from './ChannelForm.tsx';

function SearchCandidate({ candidate, onChoose, primary = false, commonReason, verifiedTogether=false }: {
  candidate:AssetSearchCandidate; onChoose:(candidate:AssetSearchCandidate)=>void; primary?:boolean;
  commonReason?:string; verifiedTogether?:boolean;
}) {
  const { matchReason } = candidate;
  return <button type="button" data-instrument-id={candidate.id} className={primary ? 'candidate candidate--primary' : 'candidate'} onClick={() => onChoose(candidate)}>
    <span className={`asset-symbol asset-symbol--${candidate.market === 'crypto' ? 'crypto' : 'etf'}`}>{candidate.market === 'crypto' ? candidate.priceId.split('-')[0].slice(0, 3) : candidate.type.toUpperCase()}</span>
    <span className="candidate__name">
      {primary && <small className="candidate__label">最匹配</small>}
      <strong>{candidate.name}</strong>
      <small>{candidate.symbol} · {candidate.currency}{candidate.priceSource==='okx' && ' · 现货'}</small>
      {!verifiedTogether && <small>{candidate.verified ? '行情代码已验证' : '行情代码未验证'}</small>}
      {matchReason && matchReason!==commonReason && <small>{matchReason}</small>}
      {!candidate.verified && candidate.verificationNote && <small>{candidate.verificationNote}</small>}
    </span><ArrowRight size={18} aria-hidden="true" />
  </button>;
}

export function PositionForm({ defaultAccount, position, holdingEditor=false, valuationQuote, suspended, backLabel, restoreFocus, onRecordTrade, onClose, onSaved }: {
  defaultAccount?: string; position?: PositionView; holdingEditor?:boolean; valuationQuote?:Quote|null; suspended?:boolean;
  backLabel?:string; restoreFocus?:boolean;
  onRecordTrade?:(trigger:HTMLButtonElement)=>void; onClose:()=>void; onSaved:(saved:Position,instrument:Instrument)=>void;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<AssetSearchCandidate[]>([]);
  const [instrument, setInstrument] = useState<Instrument | null>(position?.instrument || null);
  const [searchQuote,setSearchQuote] = useState<Quote|null>(null);
  const chosenId = useRef(position?.instrument.id);
  const [note, setNote] = useState('');
  const hasHolding = Boolean(position && position.holdingEnabled!==false);
  const ledgerManaged = Boolean(position?.holdingSummary);
  const costOnly = holdingEditor && position?.averageCostKnown===false && !ledgerManaged;
  const openingQuote = position && (valuationQuote===undefined?position.quote:valuationQuote);
  const showValueFirst = holdingEditor && !hasHolding && openingQuote && openingQuote.instrumentId===position.instrument.id
    && openingQuote.currency===position.instrument.currency;
  const [holdingEnabled, setHoldingEnabled] = useState(holdingEditor || hasHolding);
  const [quantity, setQuantity] = useState(hasHolding ? position!.quantity : '');
  const [averageCost, setAverageCost] = useState(hasHolding && position!.averageCostKnown!==false ? position!.averageCost : '');
  const [costMode,setCostMode] = useState<'total'|'unit'>(costOnly || !hasHolding || position?.manualTotalCost!==undefined ? 'total' : 'unit');
  const [totalCost,setTotalCost] = useState(position?.manualTotalCost ?? '');
  const [entryMode, setEntryMode] = useState<'amount'|'value'|'quantity'>(showValueFirst ? 'value' : hasHolding || holdingEditor ? 'quantity' : 'amount');
  const [amount, setAmount] = useState('');
  const [currentValueInput, setCurrentValueInput] = useState('');
  const [entryQuote, setEntryQuote] = useState<Quote|null>(showValueFirst?openingQuote:null);
  const [direction, setDirection] = useState<'long' | 'short'>(position?.direction || 'long');
  const [account, setAccount] = useState(position?.account || defaultAccount || '我的账户');
  const [dailyAlertLimit, setDailyAlertLimit] = useState(position?.dailyAlertLimit ?? 0);
  const [thesis, setThesis] = useState(position?.thesis || '');
  const referenceOnly = instrument && referencePriceOnly(instrument);
  const currentQuote = position ? (valuationQuote===undefined ? position.quote : valuationQuote) : searchQuote;
  const quote = currentQuote?.currency===instrument?.currency && currentQuote?.instrumentId===instrument?.id ? currentQuote : null;
  const derivedQuantity = entryMode==='amount' ? holdingQuantityFromAmount(amount,averageCost)
    : entryMode==='value' ? holdingQuantityFromAmount(currentValueInput,entryQuote?.price??'') : quantity;
  const carryAmount = !costOnly && entryMode!=='amount' && !totalCost.trim() ? parseHoldingDraft(amount,'0')?.quantity : undefined;
  const quoteChanged = entryMode==='value' && entryQuote && quote && Date.parse(quote.asOf)>Date.parse(entryQuote.asOf);
  const usesTotalCost = entryMode!=='amount' && costMode==='total';
  const costInput = usesTotalCost ? totalCost : averageCost;
  const averageCostKnown = Boolean(costInput.trim());
  const amountDraft: {quantity:string; averageCost:string; manualTotalCost?:string} | null = holdingEnabled && !ledgerManaged
    ? usesTotalCost && averageCostKnown ? parseHoldingTotalCost(derivedQuantity??'',totalCost)
      : parseHoldingDraft(derivedQuantity??'',averageCostKnown?averageCost:'0')
    : null;
  const draft = amountDraft && {...amountDraft,averageCostKnown};
  const valuation = draft ? valueHolding({...draft,direction},quote?.price) : null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRequest = useRef<AbortController | null>(null);
  const searchResults = useRef<HTMLDivElement|null>(null);
  const selectedSummary = useRef<HTMLDivElement|null>(null);
  const focusResult = useRef(false);
  useEffect(() => () => searchRequest.current?.abort(), []);
  useEffect(() => {
    if (!focusResult.current) return;
    focusResult.current=false;
    const focused=document.activeElement;
    if (focused===document.body || focused?.closest('.search-form')) searchResults.current?.querySelector('button')?.focus();
  },[candidates]);
  function editQuery(value: string) {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setQuery(value);
    setSearching(false);
    setCandidates([]);
    setNote('');
    setError(null);
  }
  function chooseInstrument(candidate: AssetSearchCandidate) {
    const {quote,matchReason,...next} = candidate;
    if (chosenId.current!==undefined && chosenId.current!==next.id) {
      setHoldingEnabled(false);setEntryMode('amount');setAmount('');setQuantity('');setAverageCost('');
      setCurrentValueInput('');setEntryQuote(null);setCostMode('total');setTotalCost('');setDirection('long');setThesis('');setDailyAlertLimit(0);
    }
    chosenId.current=next.id;
    setSearchQuote(quote??null);
    setInstrument(next);
    setError(null);
    requestAnimationFrame(()=>selectedSummary.current?.focus({preventScroll:true}));
  }
  function returnToCandidates() {
    const id=instrument?.id;
    setInstrument(null);
    setError(null);
    if (id) requestAnimationFrame(()=>{
      const candidate=searchResults.current?.querySelector<HTMLButtonElement>(`[data-instrument-id="${CSS.escape(id)}"]`);
      candidate?.focus({preventScroll:true});
      candidate?.scrollIntoView({block:'nearest'});
    });
  }
  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    searchRequest.current?.abort();
    const request = new AbortController();
    searchRequest.current = request;
    setSearching(true); setError(null); setCandidates([]); setNote('');
    try {
      const response = await api<AssetSearchResult>('/instruments/search', { ...json({ query }), signal: request.signal });
      if (request.signal.aborted) return;
      focusResult.current=response.candidates.length>0;
      setCandidates(response.candidates); setNote(response.note ?? '');
      if (!response.candidates.length) setNote('没有找到匹配结果。试试完整基金名称、股票代码或币种名称。');
    } catch (e) {
      if (!request.signal.aborted) setError((e as Error).message);
    } finally {
      if (searchRequest.current === request) {
        searchRequest.current = null;
        if (!request.signal.aborted) setSearching(false);
      }
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!instrument || saving) return;
    if (!ledgerManaged && holdingEnabled && (!draft || referenceOnly || costOnly && !averageCostKnown)) {
      setError(costOnly ? '请填写有效的成本。' : entryMode==='amount' ? '请填写正确的投入金额和大于 0 的均价。' : '请核对市值、数量和成本。');
      return;
    }
    const amounts = draft ?? {quantity:'0',averageCost:'0'};
    const payload = ledgerManaged ? {account,thesis,dailyAlertLimit}
      : costOnly && draft ? {averageCostKnown:true,...(usesTotalCost ? {manualTotalCost:draft.manualTotalCost} : {averageCost:draft.averageCost})}
      : holdingEditor ? {holdingEnabled:true,...amounts,direction} :
      {instrument,holdingEnabled,...amounts,direction,account,thesis,dailyAlertLimit};
    setSaving(true); setError(null);
    try {
      const saved = await api<Position>(position ? `/positions/${encodeURIComponent(position.id)}` : '/positions',
        json({...payload,...(position ? {version:position.version} : {})},position?'PATCH':'POST'));
      onSaved(saved,instrument); onClose();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }
  const title = costOnly ? '补填成本' : holdingEditor ? hasHolding ? '编辑持仓' : '记录持仓' : position ? '编辑资产' : '添加资产';
  const commonReason = candidates.length>1 && candidates.every(candidate=>candidate.matchReason===candidates[0].matchReason)
    ? candidates[0].matchReason : undefined;
  const verifiedTogether = candidates.length>1 && candidates.slice(1).every(candidate=>candidate.verified);
  return <Modal title={title} suspended={suspended} backLabel={backLabel} restoreFocus={restoreFocus} className={holdingEditor?'modal--holding':position?undefined:'modal--asset-search'}
    variant={holdingEditor || !position ? 'center' : 'sheet'} subtitle={position ? undefined : '也可以用行业、产品或俗称查找。'}
    onClose={() => { if (!saving) onClose(); }}>
    <ErrorBox message={error} />
    {!instrument ? <>
      <form className="search-form" onSubmit={search} aria-busy={searching}><Field label="标的名称、代码或描述"><div className="search-form__input"><Search size={18} /><input autoFocus={chosenId.current===undefined} value={query} onChange={e => editQuery(e.target.value)} placeholder="例如：白酒第一股、微信母公司" required maxLength={300} /></div></Field><button className="button button--primary" disabled={searching || !query.trim()}>{searching ? <LoaderCircle className="spin" size={17} /> : <Sparkles size={17} />}{searching ? '正在查找…' : '智能查找'}</button></form>
      {note && <p className="form-note"><Info size={16} />{note}</p>}
      {candidates.length > 0 && <div className="candidate-list" ref={searchResults} aria-label="标的搜索结果">
        <SearchCandidate candidate={candidates[0]} onChoose={chooseInstrument} primary={candidates.length > 1} />
        {candidates.length > 1 && <div className="candidate-alternatives" role="group" aria-label="其他可能">
          <p className="candidate-alternatives__heading">其他可能{verifiedTogether && <span>行情代码均已验证</span>}</p>
          <div className="candidate-alternatives__grid">{candidates.slice(1).map(candidate => <SearchCandidate key={candidate.id}
            candidate={candidate} onChoose={chooseInstrument} commonReason={commonReason} verifiedTogether={verifiedTogether}/>)}</div>
        </div>}
      </div>}
    </> : <form className="form" onSubmit={save}>
      <div className="selected-instrument"><span className={`asset-symbol asset-symbol--${instrument.market === 'crypto' ? 'crypto' : 'etf'}`}>{instrument.market === 'crypto' ? instrument.priceId.split('-')[0].slice(0, 3) : instrument.type.toUpperCase()}</span><div ref={selectedSummary} tabIndex={-1}><strong>{instrument.name}</strong><small>{instrument.symbol} · {instrument.currency}</small></div>{!position && <button type="button" className="button button--ghost" onClick={returnToCandidates}>重新选择</button>}</div>
      {!position && quote && <p className="form-note">{quote.quality==='stale'?'最近可用报价':'核对时的报价'} <strong>{formatPrice(quote.price)} {quote.currency}</strong> · <time dateTime={quote.asOf}>{dateTime(quote.asOf)}</time></p>}
      {!holdingEditor && !ledgerManaged && <div className="segmented" role="group" aria-label="资产记录方式"><button type="button" aria-pressed={!holdingEnabled} className={!holdingEnabled ? 'is-active' : ''} onClick={() => setHoldingEnabled(false)}>仅关注</button><button type="button" aria-pressed={holdingEnabled} className={holdingEnabled ? 'is-active' : ''} disabled={Boolean(referenceOnly)} onClick={() => setHoldingEnabled(true)}>记录持仓</button></div>}
      {referenceOnly && <p className="form-note">{instrument.verificationNote || '此标的提供参考价格，仅支持关注。'}</p>}
      {position && position.holdingEnabled !== false && !holdingEnabled && <div className="notice">保存为“仅关注”会清空已录入的数量与成本，盈利类提醒将无法继续计算。切回“记录持仓”可保留当前输入。</div>}
      {ledgerManaged && <p className="form-note">数量和均价由成交记录计算，可在资产详情的「成交记录」里更正。</p>}
      {holdingEnabled && !ledgerManaged && <section className="holding-editor" aria-label="持仓录入">
        <div className="holding-editor__selectors">
          {costOnly ? <p className="holding-editor__existing">已记录数量 <strong>{quantity}</strong></p> : <div className="segmented holding-editor__modes" role="group" aria-label="持仓录入方式">
            {(quote || entryQuote) && <button type="button" aria-pressed={entryMode==='value'} className={entryMode==='value'?'is-active':''} onClick={()=>{if(!entryQuote && quote)setEntryQuote(quote);setEntryMode('value');}}>当前市值</button>}
            <button type="button" aria-pressed={entryMode==='amount'} className={entryMode==='amount'?'is-active':''} onClick={()=>setEntryMode('amount')}>投入金额</button>
            <button type="button" aria-pressed={entryMode==='quantity'} className={entryMode==='quantity'?'is-active':''} onClick={()=>setEntryMode('quantity')}>数量</button>
          </div>}
          {entryMode!=='amount' && <div className="segmented holding-editor__modes" role="group" aria-label="成本录入方式">
            <button type="button" aria-pressed={usesTotalCost} className={usesTotalCost?'is-active':''} onClick={()=>setCostMode('total')}>总成本</button>
            <button type="button" aria-pressed={!usesTotalCost} className={!usesTotalCost?'is-active':''} onClick={()=>setCostMode('unit')}>每单位均价</button>
          </div>}
        </div>
        <div className={costOnly?'holding-editor__cost-only':'form__grid'}>
          {!costOnly && (entryMode==='quantity' ? <Field label="持有数量"><input inputMode="decimal" type="number" min={holdingMinimumQuantity} max={holdingMaximum} step="any" value={quantity} onChange={e=>setQuantity(e.target.value)} required/></Field>
          : entryMode==='amount' ? <Field label={`投入金额（${instrument.currency}）`}><input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} required/></Field>
          : <Field label={`当前市值（${instrument.currency}）`}><input inputMode="decimal" value={currentValueInput} onChange={e=>setCurrentValueInput(e.target.value)} required/></Field>)}
          <div className="holding-editor__cost">
            <Field label={`${usesTotalCost ? '持仓总成本' : '每单位均价'}（${instrument.currency}）`}
              hint={entryMode==='amount'?'用于把投入金额换算成数量。':undefined}>
              <input inputMode="decimal" min={entryMode==='amount'?holdingMinimumQuantity:'0'} max={holdingMaximum} step="any" type="number"
                placeholder={entryMode!=='amount' && !costOnly?'可稍后补填':undefined}
                value={costInput} onChange={e=>usesTotalCost?setTotalCost(e.target.value):setAverageCost(e.target.value)} required={entryMode==='amount'||costOnly}/>
            </Field>
            {carryAmount && <button type="button" className="text-button holding-editor__carry" onClick={()=>{setCostMode('total');setTotalCost(carryAmount);}}>
              用已填的 {carryAmount} {instrument.currency} 作总成本
            </button>}
            {usesTotalCost && draft?.manualTotalCost!==undefined && <p className="form-note" aria-live="polite">折合每单位均价 {formatPrice(draft.averageCost)} {instrument.currency}</p>}
          </div>
        </div>
        {entryMode==='amount' && (draft ? <p className="form-note">估算数量 <strong>{draft.quantity}</strong></p>
          : amount.trim() && !averageCost.trim() && <p className="form-note">再填写均价才能换算数量。也可切到已知的当前市值或数量。</p>)}
        {entryMode==='value' && entryQuote && <section className="holding-conversion" aria-label="市值换算依据">
          <div className="holding-conversion__identity"><span>{entryQuote.quality==='stale'?'换算用已保存报价':'换算报价'}</span><strong>{entryQuote.price} {instrument.currency}</strong></div>
          <small><time dateTime={entryQuote.asOf}>{dateTime(entryQuote.asOf)}</time>{entryQuote.source && ` · ${entryQuote.source}`}</small>
          {derivedQuantity && <div className="holding-conversion__quantity" aria-live="polite">估算数量 <strong>{derivedQuantity}</strong></div>}
          {quoteChanged && <button type="button" className="text-button" onClick={()=>setEntryQuote(quote)}>按最新报价重算数量</button>}
        </section>}
        {valuation && (!costOnly || averageCostKnown) && <HoldingValue values={valuation} currency={instrument.currency} quote={quote} preview/>}
        {!costOnly && <details className="holding-editor__direction">
          <summary>持仓方向 · {direction==='short'?'空头':'现货 / 多头'}</summary>
          <div className="segmented" role="group" aria-label="持仓方向">
            {(['long','short'] as const).map(value=><button key={value} type="button" aria-pressed={direction===value} className={direction===value?'is-active':''} onClick={()=>setDirection(value)}>{value==='long'?'现货 / 多头':'空头'}</button>)}
          </div>
        </details>}
      </section>}
      {!holdingEditor && <>
        <Field label="观察理由（可选）"><textarea rows={3} value={thesis} onChange={e => setThesis(e.target.value)} maxLength={2000} placeholder="为什么关注它？哪些变化值得留意？" /></Field>
        <details className="form-advanced"><summary>提醒额度、账户与标的信息</summary><Field label="每日提醒上限" hint="此资产的所有规则共用；按设置中的时区计日。0为不限，失败投递和仅记录事件也计入；重试不重复计数。达到上限后暂停规则观察，次日有新行情时恢复。"><input type="number" min="0" max="1000" step="1" required value={dailyAlertLimit} onChange={e=>setDailyAlertLimit(Number(e.target.value))}/></Field><Field label="账户"><input value={account} onChange={e=>setAccount(e.target.value)} maxLength={80}/></Field><p className="form-note">新闻关键词</p><div className="tags">{instrument.newsKeywords.map(keyword=><span className="tag" key={keyword}>{keyword}</span>)}</div></details>
      </>}
      {hasHolding && draft && (draft.quantity!==position?.quantity || draft.averageCost!==position?.averageCost || draft.manualTotalCost!==position?.manualTotalCost || draft.averageCostKnown!==(position?.averageCostKnown!==false) || direction!==position?.direction) && <p className="form-note">本次修改会重建盈亏提醒的计算基线。</p>}
      <div className="modal__actions holding-editor__actions">
        {onRecordTrade && <button type="button" className="text-button holding-editor__trade" aria-label="记一笔成交" title="记一笔成交" aria-haspopup="dialog" disabled={saving}
          onClick={event=>onRecordTrade(event.currentTarget)}><History size={16} aria-hidden="true"/><span>记一笔成交</span></button>}
        <button type="button" className="button" disabled={saving} onClick={onClose}>取消</button>
        <button className="button button--primary" disabled={saving}>{saving ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{costOnly?'保存成本':holdingEditor?'保存持仓':position?'保存':'确认添加'}</button>
      </div>
    </form>}
  </Modal>;
}

export function ImportForm({ onClose, onSaved, backLabel }: { onClose: () => void; onSaved: () => void; backLabel?: string }) {
  const [raw, setRaw] = useState(''); const [preview, setPreview] = useState<unknown>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  async function run(dryRun: boolean) {
    setBusy(true); setError(null);
    try {
      const parsed: unknown = JSON.parse(raw);
      const cards = Array.isArray(parsed) ? parsed : (parsed as { cards?: unknown; asset_cards?: unknown }).cards || (parsed as { asset_cards?: unknown }).asset_cards;
      if (!Array.isArray(cards)) throw new Error('请提供旧版卡片数组，或包含 cards / asset_cards 数组的 JSON。');
      const response = await api<{ committed?: boolean; errors?: unknown[] }>('/imports/legacy', json({ cards, dryRun }));
      if (dryRun) setPreview(response); else if (response.committed) { onSaved(); onClose(); }
      else { setPreview(response); setError('导入未写入。请查看预览中的错误信息，修正数据后重试。'); }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="导入旧版资产" subtitle="先预览映射结果，再确认写入；旧版数据不会被修改。" backLabel={backLabel} onClose={() => { if (!busy) onClose(); }}>
    <div className="form"><ErrorBox message={error} /><Field label="选择旧版 JSON 文件"><input type="file" accept=".json,application/json" onChange={async e => { const file = e.target.files?.[0]; if (file) { setRaw(await file.text()); setPreview(null); } }} /></Field><Field label="或粘贴卡片 JSON"><textarea rows={8} value={raw} onChange={e => { setRaw(e.target.value); setPreview(null); }} placeholder={'[{ "name": "…", "holding": { … } }]'} /></Field>{preview !== null && <div className="import-preview"><strong>导入预览</strong><pre>{JSON.stringify(preview, null, 2)}</pre></div>}<div className="modal__actions"><button className="button" disabled={busy} onClick={onClose}>取消</button><button className="button" disabled={busy || !raw.trim()} onClick={() => void run(true)}>{busy && <LoaderCircle className="spin" size={17} />}检查并预览</button><button className="button button--primary" disabled={busy || !preview} onClick={() => void run(false)}>确认导入</button></div></div>
  </Modal>;
}
