import {useState} from 'react';
import {CalendarDays, ChevronRight, Coins, ListPlus, Wallet} from 'lucide-react';
import {holdingAmount} from './HoldingValue.tsx';
import type {Draft,prepareReview} from './import-review.ts';
import type {Picked} from './parse-holdings.ts';

type Check=ReturnType<typeof prepareReview>['result'][number];
type Mode='unit'|'purchase'|'profit'|'unknown';
const modes=[
  ['unit','成本价',Coins],['purchase','买入日',CalendarDays],['profit','当前盈亏',Wallet],['unknown','只记持有',ListPlus],
] as const;
export function newEntry(pick:Picked):Draft {
  const fund=pick.kind==='fund';
  return {pick,checked:true,query:pick.code,input:fund?'amount':'units',value:'',
    costType:fund?'profit':'unit',requiredCost:true};
}

export function Replacement({item,change}:{item:Check;change:(patch:Partial<Draft>)=>void}) {
  const {existing,row}=item;
  if(!existing)return null;
  if('instrument' in existing && (existing.holdingSummary || existing.direction==='short' ||
    (row.costType==='purchase' && existing.holdingEnabled!==false)))return <p role="status">{item.problem}</p>;
  const label='units' in existing?existing.amount?'约 '+holdingAmount(existing.value)+' 元':existing.units+' 份':
    existing.holdingEnabled===false?'仅关注':existing.quantity+' 单位';
  return <label className="hi-replace"><input type="checkbox" checked={!!row.update}
    onChange={e=>change({update:e.target.checked,checked:e.target.checked})}/>
    {label+' · '+('instrument' in existing && existing.holdingEnabled===false?'将关注转为持仓':'确认更新已有记录')}</label>;
}

export function EntryFields({item,change,reset,editing,dayError}:{item:Check;change:(patch:Partial<Draft>)=>void;
  reset:()=>void;editing:boolean;dayError:string}) {
  const {row,anchor,estimated,options}=item;
  const pick=row.pick!;
  const fund=pick.kind==='fund';
  const [loss,setLoss]=useState(row.cost?.startsWith('-')??false);
  const mode:Mode=row.costType==='total'?'unit':row.costType??'unknown';
  const purchase=mode==='purchase';
  const profit=mode==='profit';
  const byAmount=row.input==='amount';
  const currency=fund?'元':pick.instrument.currency;
  const unit=fund?'份':pick.instrument.type==='stock'?'股':pick.instrument.type==='crypto'?pick.instrument.priceId.split('-')[0]:'份';
  const latest=options[0];
  const qty=(value:string)=>Number(value).toLocaleString('zh-CN',{maximumFractionDigits:4});
  function switchMode(next:Mode) {
    if(next===mode)return;
    const input=fund && (next==='profit' || next==='purchase' || (next==='unknown' && byAmount))?'amount':'units';
    change({costType:next==='unknown'?undefined:next,requiredCost:next!=='unknown',input,
      cost:'',tradeTime:'',referenceAmount:'',fee:'',day:undefined,
      value:input===row.input && (!byAmount || !purchase && next!=='purchase')?row.value:'',update:editing,checked:true});
    setLoss(false);
  }
  function direction(negative:boolean){
    setLoss(negative);
    if(row.cost)change({cost:(negative?'-':'')+row.cost.replace(/^[-+]/,'')});
  }
  const field=(label:string,key:'value'|'cost'|'referenceAmount'|'fee',hint?:string)=>
    <label className="hi-field"><span>{label}</span>
      <input aria-label={label} type="text" autoComplete="off" inputMode="decimal" maxLength={60} value={row[key]??''}
        placeholder={hint??'0.00'} onChange={e=>change({[key]:e.target.value})}/></label>;
  return <div className="hi-entry">
    <div className="hi-asset">
      <span><strong>{pick.name}</strong>
        <small>{fund?pick.code+' · 场外基金':pick.instrument.symbol+' · '+currency}
          {fund && latest && ' · '+latest.day.slice(5)+' 净值 '+latest.value}</small></span>
      {!editing && <button type="button" onClick={reset}>更换<ChevronRight size={15}/></button>}
    </div>
    <div className="hi-modes" role="group" aria-label="录入依据">
      {modes.map(([key,label,Icon])=><button type="button" key={key} aria-pressed={key===mode}
        onClick={()=>switchMode(key)}><Icon size={18}/>{label}</button>)}
    </div>
    {purchase && !fund && <label className="hi-field"><span>实际成交时间 · 本地时间</span>
      <input aria-label="实际成交时间" type="datetime-local" value={row.tradeTime??''} onChange={e=>change({tradeTime:e.target.value})}/></label>}
    {fund && !profit && <div className="hi-switch" role="group" aria-label="持仓输入方式">
      {(['units','amount'] as const).map(input=><button type="button" key={input} aria-pressed={input===row.input}
        onClick={()=>{if(input!==row.input)change({input,value:'',day:purchase?row.day:undefined});}}>
        {input==='units'?'实际份额':purchase?'买入金额':'持有金额'}</button>)}
    </div>}
    {fund && (purchase || byAmount) && <label className="hi-field hi-when">
      <span>{purchase?'份额确认日':'金额对应的净值日'}{anchor && <small>净值 {anchor.value}</small>}</span>
      <input type="date" aria-label={purchase?'份额确认日':'金额对应的净值日'} min="1990-01-01" max={latest?.day}
        value={row.day??(purchase?'':latest?.day??'')} onChange={e=>change({day:e.target.value||undefined})}/>
      {dayError && <small role="alert">{dayError}</small>}
    </label>}
    <div className={'hi-entry-values'+(profit || mode==='unknown'?' is-stack':'')}>
      {field(byAmount?purchase?'净买入金额（元）':'持有金额（元）':'持有数量（'+unit+'）','value')}
      {mode==='unit' && <label className="hi-field">
        <select aria-label="成本类型" value={row.costType} onChange={e=>change({costType:e.target.value as Draft['costType'],cost:''})}>
          <option value="unit">成本价（{currency}）</option><option value="total">总成本（{currency}）</option>
        </select>
        <input aria-label={row.costType==='total'?'总成本':'成本价'} inputMode="decimal" maxLength={60} value={row.cost??''}
          onChange={e=>change({cost:e.target.value})} autoComplete="off" placeholder="0.00"/>
      </label>}
      {purchase && !fund && field('成交单价（'+currency+'）','cost')}
      {purchase && field('手续费（'+currency+'）','fee','选填，默认 0')}
      {profit && !fund && field('当前市值（'+currency+'）','referenceAmount')}
      {profit && <div className="hi-field">
        <span>持有盈亏（{currency}）</span>
        <div className="hi-profit">
          <div className="hi-switch" role="group" aria-label="盈亏方向">
            <button type="button" aria-pressed={!loss} onClick={()=>direction(false)}>盈利</button>
            <button type="button" aria-pressed={loss} onClick={()=>direction(true)}>亏损</button>
          </div>
          <input aria-label="持有盈亏" autoComplete="off" inputMode="decimal" maxLength={60}
            value={(row.cost??'').replace(/^[+-]/,'')} placeholder="0.00" onChange={e=>{
              const raw=e.target.value.trim().replace(/[−－]/g,'-');
              const negative=raw.startsWith('-') || (loss && !raw.startsWith('+'));
              setLoss(negative);
              const unsigned=raw.replace(/^[+-]/,'');
              change({cost:unsigned?(negative?'-':'')+unsigned:''});
            }}/>
        </div>
      </div>}
    </div>
    {(estimated || item.basis!==null) && <p className="hi-estimate" aria-live="polite">
      {estimated && '约 '+qty(estimated)+' 份'}{estimated && item.basis!==null && ' · '}
      {item.basis!==null && '总成本 '+holdingAmount(item.basis)+' '+currency}</p>}
    <p className="hi-tip">{purchase?fund?'按确认日净值计算。净买入金额不含手续费，若有分红或后续交易，请核对现有份额。':'按实价保存一笔买入，之后可在成交记录里补充买卖。':
      profit?'填写同一时点的市值与持有盈亏，用于推算总成本。':
      mode==='unknown'?'先跟踪市值，补齐成本后再显示盈亏。':'多次买入可直接填写持仓均价或总成本。'}
      {byAmount && ' 金额会折算为估算份额。'}</p>
    {!editing && <Replacement item={item} change={change}/>}
  </div>;
}
