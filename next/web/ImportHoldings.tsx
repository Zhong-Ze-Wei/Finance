import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ArrowLeft, ArrowLeftRight, Check, ChevronDown, FileSpreadsheet, LoaderCircle, Pencil, Plus, Search, ShieldCheck, Trash2, ChevronRight, Copy } from 'lucide-react';
import type { AssetSearchResult, Dashboard } from '../shared/contracts.ts';
import type { ImportReceipt, PricedFund } from '../shared/holding-import.ts';
import { canRecordHolding } from '../shared/holding.ts';
import { api, ApiError, json } from './api.ts';
import { ErrorBox, Modal } from './components.tsx';
import { holdingAmount } from './HoldingValue.tsx';
import type {Nav} from '../shared/fund.ts';
import { EntryFields, newEntry, Replacement } from './EntryFields.tsx';
import { editingFund, historyKey, prepareReview, type Draft } from './import-review.ts';
import { type Capture, type Catalogue, type Picked, lookup, readText } from './parse-holdings.ts';
import { readTableFile } from './holding-table.ts';
import './import-holdings.css';

type Props={
  dashboard:Dashboard;
  account:string;
  id?:string;
  onManual:(button:HTMLButtonElement)=>void;
  onTrade?:()=>void;
  onClose:()=>void;
  onSaved:(receipt:ImportReceipt,account:string,currency:string)=>void;
};

const fresh=():Draft=>({query:'',input:'amount',value:'',checked:true});
const message=(err:unknown)=>err instanceof Error ? err.message : '无法读取，请检查内容后重试。';

export default function ImportHoldings({dashboard,account,id,onManual,onTrade,onClose,onSaved}:Props) {
  // Freeze the reviewed records, including their versions, across dashboard polls.
  const [base]=useState(dashboard);
  const original=base.fundHoldings?.find(v=>v.id===id);
  const [target,setTarget]=useState(original?.account || account || '我的账户');
  const [batch,setBatch]=useState(false);
  const [sheet,setSheet]=useState<Catalogue>();
  const [raw,setRaw]=useState('');
  const [rows,setRows]=useState<Draft[]>(()=>original?[editingFund(original)]:[fresh()]);
  const [expanded,setExpanded]=useState<number|null>(original?0:null);
  const [prices,setPrices]=useState(new Map<string,PricedFund>());
  const [history,setHistory]=useState(new Map<string,Nav>());
  const [dateErrors,setDateErrors]=useState(new Map<string,string>());
  const [progress,setProgress]=useState('');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const [priceError,setPriceError]=useState(false);
  const [retry,setRetry]=useState(0);
  const [found,setFound]=useState<Picked[]>([]);
  const [searching,setSearching]=useState(false);
  const reading=useRef<AbortController|null>(null);
  const search=useRef<AbortController|null>(null);
  const tableInput=useRef<HTMLInputElement>(null);
  const busy=useRef(false);
  const accounts=Array.from(new Set([...base.positions,...base.fundHoldings??[]].map(item=>item.account)));
  const find=useMemo(()=>lookup(sheet??{funds:null,securities:[]},base.instruments),[base,sheet]);
  useEffect(()=>()=>{
    reading.current?.abort();search.current?.abort();
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    void api<Catalogue>('/imports/catalogue',{signal,cache:'no-store'}).then(result=>{
      if(!signal.aborted)setSheet(result);
    }).catch(()=>{if(!signal.aborted)setSheet({funds:null,securities:[]});});
    return ()=>controller.abort();
  },[retry]);
  const codes=[...new Set(rows.flatMap(r=>r.pick?.kind==='fund'?[r.pick.code]:[]))].sort().join(',');
  useEffect(()=>{
    setPriceError(false);
    if(!codes)return;
    const controller=new AbortController();
    const signal=controller.signal;
    // One unavailable NAV must not strand all the other selected funds.
    const ids=codes.split(',').filter(code=>!prices.has(code));
    let index=0;
    async function read() {
      while(!signal.aborted && index<ids.length) {
        const code=ids[index++];
        try {
          const [data]=await api<PricedFund[]>('/imports/nav',{...json({codes:[code]}),signal});
          if(!signal.aborted && data?.id===code)setPrices(prev=>new Map(prev).set(code,data));
        } catch {if(!signal.aborted)setPriceError(true);}
      }
    }
    void Promise.all(Array.from({length:Math.min(4,ids.length)},()=>read()));
    return ()=>controller.abort();
  },[codes,retry]);
  const single=rows[0];
  const olderDays=JSON.stringify([...new Set(rows.flatMap(row=>{
    if(row.pick?.kind!=='fund' || !row.day || !/^\d{4}-\d{2}-\d{2}$/.test(row.day))return [];
    const first=prices.get(row.pick.code)?.rows.at(-1);
    return first && row.day<first.day?[historyKey(row.pick.code,row.day)]:[];
  }))].sort());
  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    setDateErrors(new Map());
    const keys=(JSON.parse(olderDays) as string[]).filter(key=>!history.has(key));
    let index=0;
    async function read() {
      while(!signal.aborted && index<keys.length) {
        const key=keys[index++];
        const [code,day]=key.split('/');
        try {
          const result=await api<Nav>('/imports/nav-day',{...json({code,day}),signal});
          if(!signal.aborted && result.day===day)setHistory(prev=>new Map(prev).set(key,result));
        }catch(e){if(!signal.aborted)setDateErrors(prev=>new Map(prev).set(key,message(e)));}
      }
    }
    void Promise.all(Array.from({length:Math.min(4,keys.length)},()=>read()));
    return ()=>controller.abort();
  },[olderDays,retry]);
  function dateError(row:Draft) {
    if(row.pick?.kind!=='fund' || !row.day)return '';
    const key=historyKey(row.pick.code,row.day);
    const options=prices.get(row.pick.code)?.rows;
    if(!options || options.some(n=>n.day===row.day) || history.has(key))return '';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(row.day))return '日期格式无效，请重新选择。';
    return row.day<options.at(-1)!.day ? dateErrors.get(key)??'正在查找当日净值…':'该日没有净值，请核对确认日期。';
  }
  const review=prepareReview(rows,prices,base,target,history);
  const locked=saving || !!progress;
  const cancelSearch=()=>{search.current?.abort();setSearching(false);setFound([]);};
  function open(i:number|null) {
    cancelSearch();
    setExpanded(i);
    if(i!==null)requestAnimationFrame(()=>document.getElementById('draft-'+i)?.scrollIntoView({block:'nearest'}));
  }
  function change(i:number,patch:Partial<Draft>) {
    setRows(prev=>prev.map((r,j)=>i===j?{...r,...patch}:r));
    setError('');
  }
  function pick(i:number,selection:Picked) {
    const row=rows[i];
    cancelSearch();
    if(!batch){
      setRows([newEntry(selection)]);setError('');return;
    }
    change(i,{pick:selection,query:selection.kind==='security'?selection.instrument.symbol:selection.code,
      day:row.pick && row.pick.code!==selection.code?undefined:row.day,update:false,checked:true});
  }
  async function querySecurity(i:number) {
    const query=rows[i].query.trim();
    if(!query || query.length>60)return;
    cancelSearch();
    const controller=new AbortController();search.current=controller;
    setSearching(true);setError('');
    try {
      const data=await api<AssetSearchResult>('/instruments/search',{...json({query}),signal:controller.signal});
      if(controller.signal.aborted)return;
      const hits=data.candidates.filter(item=>item.verified && canRecordHolding(item));
      setFound(hits.map(instrument=>({kind:'security',name:instrument.name,code:instrument.id,instrument})));
      if(!hits.length)setError('没有找到已验证的场内标的，请换用交易所代码。');
    } catch(e){if(!controller.signal.aborted)setError(message(e));}
    finally{if(!controller.signal.aborted)setSearching(false);}
  }
  function begin(data:Capture[]) {
    if(!data.length || data.length>40)throw new Error('请一次核对 1 至 40 笔持仓。');
    const drafts=data.map((capture):Draft=>{
      const {match}=find(capture.query,capture.category);
      const conflict=capture.name && capture.name!==capture.query && match &&
        find(capture.name,capture.category).match?.code!==match.code;
      const picked=conflict ? undefined : match;
      const existing=picked && (picked.kind==='fund' ?
        base.fundHoldings?.some(item=>item.code===picked.code && item.account===target.trim()) :
        base.positions.some(item=>item.instrumentId===picked.code && item.account===target.trim()));
      return {...capture,pick:picked,checked:!existing,...(conflict && {note:'名称与代码需核对。'})};
    });
    setRows(drafts);setError('');open(null);
  }
  async function loadFile(file?:File) {
    if(!file || locked || !sheet)return;
    reading.current?.abort();
    const controller=new AbortController();
    reading.current=controller;
    setError('');
    setProgress('正在读取表格…');
    try {
      const data=await readTableFile(file,controller.signal);
      if(!controller.signal.aborted) {
        begin(data);
      }
    }catch(err){if(!controller.signal.aborted)setError(message(err));}
    finally{if(!controller.signal.aborted)setProgress('');}
  }
  function fileChosen(e:ChangeEvent<HTMLInputElement>){
    const file=e.target.files?.[0];e.target.value='';void loadFile(file);
  }
  function close(){
    if(!busy.current)onClose();
  }
  async function save(){
    if(!target.trim() || busy.current || review.invalid || !review.selected.length)return;
    const selected=review.selected[0].row.pick;
    busy.current=true; setSaving(true);setError('');
    try{
      const receipt=await api<ImportReceipt>('/imports/balances',json({account:target.trim(),rows:review.balances}));
      onSaved(receipt,target.trim(),selected?.kind==='security'?selected.instrument.currency:'CNY');
    }catch(e){
      if(e instanceof ApiError && (e.code==='NAV_CHANGED' || e.code==='NAV_OLDER')){
        setPrices(new Map());setHistory(new Map());setRetry(v=>v+1);
      }
      busy.current=false;setSaving(false);setError(message(e));
    }
  }
  const editing=!!original;
  const note=!sheet?'正在读取标的目录…':!sheet.funds?'基金目录暂不可用。已保留本次输入。':null;
  const showEntry=()=>{setBatch(false);setRows([fresh()]);setError('');open(null);};
  const batchStart=()=>{setBatch(true);setRows([]);setError('');open(null);};
  const accountField=<label className="hi-field hi-target"><span>保存到</span>
    <input aria-label="账户名称" disabled={editing} list="hi-accounts" autoComplete="off" maxLength={80} value={target} onChange={e=>{
      setTarget(e.target.value);setRows(prev=>prev.map(r=>({...r,update:false,checked:batch?r.checked:true})));
    }}/></label>;
  const issues=priceError && <div className="hi-note" role="alert">部分净值尚未读到。<button type="button" onClick={()=>setRetry(v=>v+1)}>重试</button></div>;
  const options=!batch && !single.pick?[...found,...find(single.query).options]:[];
  const watching=base.positions.filter(p=>p.holdingEnabled===false && canRecordHolding(p.instrument)).slice(0,5);
  const showSave=!!single?.pick || batch && rows.length>0;
  const action=editing?'确认更新':batch?'确认追踪 '+review.selected.length+' 笔':review.result[0]?.existing?'确认更新':'开始追踪';
  return <Modal title={editing?'更新基金持仓':batch?rows.length?'核对持仓':'批量录入':'录入已有资产'} className="import-sheet" onClose={close}>
    <div className="hi-scroll">
      <datalist id="hi-accounts">{accounts.map(a=><option value={a} key={a}/>)}</datalist>
      {note && <div className="hi-note" role="status">{note} {sheet && <button type="button" onClick={()=>setRetry(v=>v+1)}>重新读取</button>}</div>}
      {!batch ? single.pick ? <fieldset disabled={saving}>
        {issues}
        <EntryFields key={single.pick.code} item={review.result[0]} editing={editing} change={patch=>change(0,patch)} reset={showEntry} dayError={dateError(single)}/>
        {accountField}
      </fieldset> : <>
        <label className="hi-search"><Search size={18}/><input placeholder="搜基金、股票、ETF 名称或代码" value={single.query}
          aria-label="搜索已有资产" autoComplete="off" spellCheck={false} maxLength={60}
          onChange={e=>{cancelSearch();change(0,{query:e.target.value});}}/></label>
        {single.query.trim() ? <>
          <div className="hi-results hi-search-results">{options.map((hit,k)=><button type="button" key={hit.code+k} onClick={()=>pick(0,hit)}>
            <span>{hit.name}</span><b>{hit.kind==='fund'?hit.code+' · 场外':hit.instrument.symbol}</b></button>)}</div>
          {!options.length && sheet && <p className="hi-note">本地目录暂无匹配。请核对名称或用完整代码搜索。</p>}
          <button type="button" className="text-button hi-remote" disabled={searching} onClick={()=>querySecurity(0)}>
            {searching?'查询中…':'将这个名称或代码发到行情搜索'}<ChevronRight size={16}/></button>
        </> : <>
          <p className="hi-explain">选好资产后，可以填成本价、买入日或当前盈亏。暂时不知道成本也可以先记录。</p>
          {onTrade && <div className="hi-actions">
            <button type="button" onClick={()=>{onClose();onTrade();}}><ArrowLeftRight size={20}/><span>记一笔买卖<small>给已有基金加仓、减仓或清仓</small></span><ChevronRight size={17}/></button>
          </div>}
          {!!watching.length && <div className="hi-watching"><h3>从我的关注录入</h3>
            <div className="hi-results">{watching.map(({id,instrument,account})=>
              <button type="button" key={id} onClick={()=>{
                setTarget(account);pick(0,{kind:'security',name:instrument.name,code:instrument.id,instrument});
              }}><span>{instrument.name}<small>{instrument.symbol} · {account}</small></span><Plus size={17}/></button>)}</div>
          </div>}
          <div className="hi-actions">
            <button type="button" onClick={batchStart}><Copy size={20}/><span>批量录入<small>粘贴文字或导入表格</small></span><ChevronRight size={17}/></button>
            <button type="button" onClick={e=>onManual(e.currentTarget)}><Plus size={20}/><span>添加关注或其他资产<small>仅看行情、设置提醒或录入空头</small></span><ChevronRight size={17}/></button>
          </div>
        </>}
      </> : !rows.length ? <>
        <input hidden ref={tableInput} type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={fileChosen} aria-label="选择持仓表格"/>
        <label className="hi-field"><span>粘贴文字或表格</span>
          <textarea rows={5} disabled={locked} value={raw} maxLength={100000} autoComplete="off" spellCheck={false}
            placeholder={'基金代码 持有金额 持有收益\\n每行一只，收益可不填\\n\\n也可粘贴「证券代码 数量 成本价」表格'}
            onChange={e=>setRaw(e.target.value)}/></label>
        <button type="button" className="button hi-file" disabled={locked || !sheet} onClick={()=>tableInput.current?.click()}>
          <FileSpreadsheet size={18}/>选取 Excel / CSV / TSV 表格</button>
        <p className="hi-note"><ShieldCheck size={16}/>在设备上读取文件和文字，核对后只保存勾选的持仓。已有记录默认跳过。</p>
      </> : <fieldset disabled={saving}>
        {accountField}
        <p className="hi-explain">场外基金按对应日期的单位净值估算份额。请核对类别、金额及净值日。</p>
        {issues}
        {review.result.map(({row,problem,estimated,options,anchor,existing},i)=>{
          const current=row.pick;
          const byAmount=row.input==='amount';
          const costType=row.costType??(byAmount?'profit':'unit');
          const label=i+1+'';
          const hits=expanded===i && !current?[...found,...find(row.query,row.category).options]:[];
          return <section className="hi-item" key={i} id={'draft-'+i} aria-label={'持仓 '+label}>
            <div className="hi-row">
              {!editing && <label className="hi-check"><input type="checkbox" checked={row.checked} aria-label={'追踪第 '+label+' 行'}
                onChange={e=>change(i,{checked:e.target.checked})}/></label>}
              <button type="button" className="hi-open" aria-expanded={expanded===i} onClick={()=>open(expanded===i?null:i)}>
                <span><strong>{current?.name || row.name || row.query || '选择标的'}</strong>
                  <small>{current?.kind==='fund' ? current.code+' · 场外' : current?.instrument.symbol}
                    {anchor && ' · '+anchor.day.slice(5)+' 净值 '+anchor.value}</small></span>
                <span><b>{row.value || '待填'}{byAmount?' 元':current?.kind==='security'?' 单位':' 份'}</b>
                  <small>{row.cost?(costType==='profit'?'持有收益 ':costType==='total'?'总成本 ':'均价 ')+row.cost:'成本待补'}</small></span>
                <ChevronDown size={16}/></button>
            </div>
            {(problem || row.note || estimated || existing) && <button type="button" className="hi-confirm" data-issue={!!problem && row.checked || undefined} onClick={()=>open(i)}>
              {problem || ((existing?'更新已有 · ':'')+(estimated?'估算 '+Number(estimated).toLocaleString('zh-CN',{maximumFractionDigits:4})+' 份':'')+(row.note?' '+row.note:''))}<Pencil size={12}/></button>}
            {expanded===i && <div className="hi-editor">
              {!editing && <label className="hi-field"><span>基金、股票或 ETF 名称与代码</span><input value={row.query} autoComplete="off" maxLength={120}
                onChange={e=>{cancelSearch();change(i,{query:e.target.value,pick:undefined,category:undefined,name:undefined,day:undefined,update:false});}}/></label>}
              {!editing && !current && <>
                <div className="hi-results">{hits.map((hit,k)=><button type="button" key={hit.code+k} onClick={()=>pick(i,hit)}>
                  <span>{hit.name}</span><b>{hit.kind==='fund'?hit.code+' · 场外':hit.instrument.symbol}</b></button>)}</div>
                {!hits.length && !!row.query.trim() && <button type="button" className="text-button" disabled={searching} onClick={()=>querySecurity(i)}>{searching?'查询中…':'发送此名称或代码到站内行情搜索'}</button>}
              </>}
              <div className="hi-edit-grid">
                <label className="hi-field"><select aria-label="持仓输入方式" value={row.input} onChange={e=>change(i,{input:e.target.value as Draft['input'],value:'',cost:undefined,costType:undefined,day:undefined})}>
                  <option value="amount">持有金额</option><option value="units">实际数量 / 份额</option></select>
                  <input inputMode="decimal" aria-label="持仓数值" maxLength={60} value={row.value} onChange={e=>change(i,{value:e.target.value})}/></label>
                <label className="hi-field"><select aria-label="成本类型" value={costType} onChange={e=>change(i,{costType:e.target.value as Draft['costType'],cost:''})}>
                  {byAmount && <option value="profit">持有收益</option>}<option value="unit">单位成本</option><option value="total">总成本</option></select>
                  <input type="text" autoComplete="off" aria-label="成本或收益" placeholder="可后补" maxLength={60} value={row.cost??''} onChange={e=>change(i,{cost:e.target.value})}/></label>
              </div>
              {options.length>0 && byAmount && <label className="hi-field"><span>金额对应的净值日</span>
                <input type="date" min="1990-01-01" max={options[0].day} value={row.day??options[0].day}
                  onChange={e=>change(i,{day:e.target.value||undefined})}/>
                {dateError(row) && <small role="alert">{dateError(row)}</small>}
              </label>}
              {row.note && <p>{row.note}</p>}
              <Replacement item={review.result[i]} change={patch=>change(i,patch)}/>
              <div className="hi-alternate">
                {!editing && <button type="button" className="text-button" onClick={()=>{setRows(prev=>prev.filter((_,j)=>j!==i));open(null);}}><Trash2 size={15}/>移除此行</button>}
                <button type="button" className="text-button" onClick={()=>open(null)}><Check size={16}/>收起</button>
              </div>
            </div>}
          </section>;
        })}
        {!editing && rows.length<40 && <button className="text-button" type="button" onClick={()=>{setRows(prev=>[...prev,fresh()]);open(rows.length);}}><Plus size={15}/>再加一行</button>}
      </fieldset>}
    </div>
    {(batch || showSave || error) && <div className="hi-footer">
      <ErrorBox message={error||null}/>
      {progress ? <div role="status"><LoaderCircle className="spin" size={16}/>{progress}</div> : showSave ? <>
        {batch ? <p aria-live="polite">{review.invalid?<button type="button" className="hi-next" onClick={()=>open(review.result.findIndex(r=>r.row.checked && !!r.problem))}>
          还有 {review.invalid} 行待核对，前往第一处 <ChevronDown size={14}/></button>:review.selected.length+' 笔已选'+(review.total!=='0'?' · 持有金额 '+holdingAmount(review.total)+' 元':'')}</p>:
          review.result[0].problem && <p aria-live="polite">{review.result[0].problem}</p>}
        <div>
          <button type="button" className="button" disabled={saving} onClick={editing?close:batch?batchStart:showEntry}>
            <ArrowLeft size={16}/>{editing?'取消':'重选'}</button>
          <button type="button" className="button button--primary" disabled={saving || !target.trim() || !review.selected.length || !!review.invalid} onClick={()=>void save()}>
            {saving?<LoaderCircle size={16} className="spin"/>:<Check size={16}/>}{action}</button>
        </div>
      </> : batch && <div>
        <button type="button" disabled={locked} className="button" onClick={showEntry}>返回</button>
        <button type="button" className="button button--primary" disabled={!raw.trim() || !sheet || locked}
          onClick={()=>{try{begin(readText(raw));}catch(e){setError(message(e));}}}>核对粘贴内容</button>
      </div>}
    </div>}
  </Modal>;
}
