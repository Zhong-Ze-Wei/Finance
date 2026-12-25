import {useEffect, useState, type ReactNode} from 'react';
import { ArrowRight, ChevronRight, Eye, EyeOff, History, Plus } from 'lucide-react';
import { Decimal } from 'decimal.js';
import type { PortfolioHistory } from '../shared/portfolio-book.ts';
import { bookPeriod } from '../shared/portfolio-book.ts';
import { api, colorClass, json, signed } from './api.ts';
import { holdingsReplay, type MovementGroup, type PortfolioRow, type portfolio } from './portfolio.ts';
import { PortfolioCurve, shortDay } from './PortfolioCurve.tsx';

export function useBook(account:string,currency:string,revision:string,enabled:boolean) {
  const [state,set]=useState<{scope:string;history?:PortfolioHistory;failed?:boolean}>();
  const [counter,bump]=useState(0);
  const scope=JSON.stringify({account,currency});
  useEffect(()=>{
    if(!enabled)return;
    const request=new AbortController();
    api<PortfolioHistory>('/portfolio/history',{...json({account,currency}),signal:request.signal}).then(history=>{
      if(!request.signal.aborted)set({scope,history});
    }).catch(()=>{if(!request.signal.aborted)set({scope,failed:true});});
    return ()=>request.abort();
  },[scope,account,currency,revision,counter,enabled]);
  return {...(state?.scope===scope?state:{}),reload:()=>bump(n=>n+1)};
}

type Money=(value:string|null,sign?:boolean)=>string;
type Props={
  data:ReturnType<typeof portfolio>;
  groups:MovementGroup[];
  history?:PortfolioHistory;
  revision?:string;
  failed?:boolean;
  masked:boolean;
  money:Money;
  toggleMask:()=>void;
  status:(row:PortfolioRow)=>{label:string;tone:string}|null;
  detail:(row:PortfolioRow)=>void;
  all:()=>void;
  changes:(button:HTMLButtonElement)=>void;
  journal:()=>void;
  entry:()=>void;
  notice:ReactNode;
  onRetry:()=>void;
};

function Movements({groups,masked,money,detail,changes}:Pick<Props,'groups'|'masked'|'money'|'detail'|'changes'>) {
  const [pick,choose]=useState('');
  const active=groups.find(g=>g.key===pick)??groups[0];
  const peak=Math.max(.01,...(active?.items??[]).map(m=>Math.abs(Number(m.value))));
  const shown=active?.items.slice(0,3)??[];
  const rest=active?.items.slice(3).reduce((sum,m)=>sum.plus(m.value),new Decimal(0)).toFixed();
  return <section className="pf-effects pf-sheet">
    <div className="pf-title"><h3>谁影响了市值</h3>
      <button type="button" onClick={e=>changes(e.currentTarget)}>全部波动<ChevronRight size={15}/></button></div>
    {active?<><div className="pf-dates" role="group" aria-label="按更新日查看估算影响">
      {groups.map(g=><button key={g.key} type="button" aria-pressed={active===g} onClick={()=>choose(g.key)}>
        <span>{shortDay(g.day)} · {g.items.length} 只</span>
        <b className={masked?'':colorClass(g.total)}>{money(g.total,true)}</b>
      </button>)}
    </div>
    <div className="pf-bars">
      {shown.map(({row,value,percent})=>{
        const width=100*Math.abs(Number(value))/peak;
        return <button type="button" key={row.id} onClick={()=>detail(row)}>
          <span>{row.instrument.name}</span><small className={colorClass(percent)}>{signed(percent)}%</small>
          <i aria-hidden="true">{!masked&&<i className={colorClass(value)} style={{width:width+'%'}}/>}</i>
          <b className={masked?'':colorClass(value)}>{money(value,true)}</b>
        </button>;
      })}
      {active.items.length>shown.length && rest && <button type="button" className="pf-others" onClick={e=>changes(e.currentTarget)}>
        <span>其余 {active.items.length-shown.length} 只合计 <ChevronRight size={13}/></span>
        <b className={masked?'':colorClass(rest)}>{money(rest,true)}</b>
      </button>}
    </div>
    <p className="pf-footnote">{active.basis} · 按现有份额估算</p>
    </>:<p className="pf-pending">有连续两期可比报价后显示每笔影响。</p>}
  </section>;
}

export default function PortfolioOverview(props:Props) {
  const {data,groups,history,failed,masked,money,toggleMask,status,detail,all,journal,entry,notice,onRetry}=props;
  const [days,period]=useState(0);
  const [mode,setMode]=useState<'actual'|'trial'>();
  const [sort,rank]=useState(false);
  const replay=holdingsReplay(data.rows);
  const records=history?.points??[];
  const recent=records.at(-1);
  const synced=!!recent && data.marketValue!==null && (props.revision?history?.revision===props.revision:
    recent.value!==null && new Decimal(recent.value).eq(data.marketValue));
  // Cash flows are stable for a given revision. Align the terminal value with
  // the quote used by the headline, even if the next tick has arrived.
  const points=synced?[...records.slice(0,-1),{...recent,value:data.marketValue}]:records;
  const book=synced?bookPeriod(points,days):null;
  const trial=!!replay.length && (mode==='trial' || (!mode && !!history && points.length<2));
  const start=book?.start;
  const daysLabel=start?(start.opening?'自录入':'自 '+shortDay(start.day)):'记录以来';
  const values=book?.period.flatMap(p=>p.value===null?[]:[{day:p.day,opening:p.opening,value:p.value,
    ...(book.net!==null && {base:new Decimal(book.start.value!).plus(p.net).minus(book.start.net).toFixed()})}])??[];
  const plot=trial?replay:values;
  const showPlot=plot.length>1;
  const color=(value:string|null)=>masked?'':colorClass(value);
  const total=data.marketValue;
  const personalFunds=data.rows.some(row=>row.fund);
  const magnitude=(row:PortfolioRow)=>row.profit===null?-1:Math.abs(Number(row.profit));
  const lines=sort?[...data.allocations].sort((a,b)=>magnitude(b.row)-magnitude(a.row)):data.allocations;
  const waiting=data.rows.filter(r=>status(r)?.tone==='warning');
  const estimated=data.rows.filter(r=>r.fund?.amount||r.fund?.estimatedTrade);
  return <div className="pf-overview">
    <section className="pf-wealth pf-sheet">
      <div className="pf-hero">
        <div className="pf-label">{data.hasShort?'多空市值绝对值合计':'总市值'} · {data.currency}
          <button type="button" aria-label={masked?'显示金额和数量':'隐藏金额和数量'} aria-pressed={masked} onClick={toggleMask}>
            {masked?<EyeOff size={16}/>:<Eye size={16}/>}</button>
        </div>
        <div className="pf-headline"><strong className="ph-total">{money(total)}</strong>
          {book && <span>{daysLabel} <b className={color(book.change)}>{money(book.change,true)}</b></span>}
        </div>
        <div className="pf-costline">
          <span>持有盈亏 <b className={color(data.profit)}>{!masked && data.missingCost.length?'待补成本':money(data.profit,true)}
            {!masked && data.returnRate!==null && <em>{signed(data.returnRate)}%</em>}</b></span>
          <span>持仓成本 <b>{money(data.cost)}</b></span>
        </div>
      </div>
      <div className="pf-graph">
        <div className="pf-graph-head">
          <div className="pf-toggles" role="group" aria-label="走势口径">
            <button type="button" aria-pressed={!trial} onClick={()=>setMode('actual')}>实录市值</button>
            {!!replay.length && <button type="button" aria-pressed={trial} onClick={()=>setMode('trial')}>份额回看</button>}
          </div>
          {!trial && <div className="pf-range" role="group" aria-label="市值记录区间">
            {[[7,'7 天'],[30,'30 天'],[90,'90 天'],[0,'全部']] .map(([n,label])=>
              <button key={n} type="button" aria-pressed={days===n} onClick={()=>period(Number(n))}>{label}</button>)}
          </div>}
          {trial&&<span>按现有份额试算</span>}
        </div>
        {masked?<div className="pf-pending"><EyeOff size={21}/> 已隐藏市值曲线</div>
          :showPlot?<PortfolioCurve label={trial?'固定当前份额的回看试算':'记录市值'} points={plot} unit={data.currency==='CNY'?'元':data.currency}/>
          :<div className="pf-pending">{failed?<button type="button" onClick={onRetry}>未读到记录，重试</button>:!history?'正在读取市值记录…':
              data.missingQuote.length?'报价不全，市值暂不合计。':!synced?<button type="button" onClick={onRetry}>持仓有更新，刷新市值和流水</button>:
              days && points.length>1?<button type="button" onClick={()=>period(0)}>区间记录不足，查看全部</button>:
              '从 '+(recent?shortDay(recent.day):'今天')+' 开始记录，下一次市值变化后显示曲线。'}</div>}
        {showPlot && !masked && <p className="pf-footnote">{trial?'用各日已公布净值回看，未更新时沿用上期。未还原历史买卖。':
          book?.net!=null?'实线为市值，虚线为期初市值加后续净投入。':'按记录日显示持仓市值。'}
          {!trial && book && values.length<book.period.length?'已跳过缺报价日。':''}</p>}
      </div>
      <div className="pf-breakdown">
        <div className="pf-break-title"><span>{start?shortDay(start.day)+' – '+shortDay(book.last.day)+' · '+(start.opening?'自录入':'按记账日'):'按记账日拆分'}</span>
          {data.currency==='CNY' && <button type="button" onClick={journal}><History size={14}/>基金流水<ChevronRight size={13}/></button>}
        </div>
        <dl>
          <div><dt>市值变化</dt><dd className={color(book?.change??null)}>{money(book?.change??null,true)}</dd></div>
          <div><dt>净投入</dt><dd>{money(book?.net??null,true)}</dd></div>
          <div><dt>投资损益</dt><dd className={color(book?.result??null)}>{money(book?.result??null,true)}</dd></div>
        </dl>
        {book && book.result===null && <p>期间改过余额或有数据待核，暂不拆分。</p>}
        {book && Number(book.fees)>0 && <p>已扣除费用 {money(book.fees)}，不重复扣减。</p>}
        {failed && <button type="button" onClick={onRetry}>读取记录失败，重试</button>}
      </div>
    </section>
    <Movements {...{groups,masked,money,detail,changes:props.changes}}/>
    <section className="pf-assets pf-sheet">
      <div className="pf-title">
        <h3>持有资产 <small>{data.rows.length}</small></h3>
        <div>{personalFunds && <button type="button" onClick={entry}><Plus size={15}/>记买卖</button>}
          <button type="button" onClick={all}>明细<ArrowRight size={15}/></button></div>
      </div>
      <div className="pf-columns"><span>资产</span>
        <button type="button" aria-pressed={!sort} onClick={()=>rank(false)}>市值{!sort?' ↓':''} / 占比</button>
        <button type="button" aria-pressed={sort} onClick={()=>rank(true)} title="按盈亏绝对值排序">持有盈亏{sort?' ↓':''}</button>
      </div>
      <div className="pf-positions">{lines.map(({row,percent})=>{
        const badge=status(row);
        return <button type="button" key={row.id} onClick={()=>detail(row)}>
          <span><b title={row.instrument.name}>{row.instrument.name}</b>
            <small>{row.instrument.symbol.split(':').at(-1)} {badge?' · '+badge.label:data.accounts.length>1&&!data.selected?' · '+row.account:
              row.fund?' · '+shortDay(row.fund.nav.day)+' 净值':''}</small></span>
          <span><b>{money(row.marketValue)}</b>
            <small>{masked?'••••':percent===null?'—':<><i aria-hidden="true"><i style={{width:percent+'%'}}/></i>{percent.toFixed(1)}%</>}</small></span>
          <span className={color(row.profit)}><b>{!masked && row.averageCostKnown===false?'待补成本':money(row.profit,true)}</b>
            <small>{masked?'••••':row.profitPercent===null?'—':signed(row.profitPercent)+'%'}</small></span>
        </button>;
      })}</div>
      <div className="pf-assets-foot">
        {!!estimated.length && <span>{estimated.length} 只按金额估算份额</span>}
        {!!waiting.length && <button type="button" onClick={()=>detail(waiting[0])}>{waiting.length} 只需核对<ChevronRight size={14}/></button>}
        {!waiting.length && !data.missingQuote.length && notice}
      </div>
    </section>
  </div>;
}
