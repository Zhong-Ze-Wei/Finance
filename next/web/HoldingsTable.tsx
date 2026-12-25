import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Bell, ChevronDown } from 'lucide-react';
import type { Dashboard } from '../shared/contracts.ts';
import { colorClass, formatPrice, signed } from './api.ts';
import AssetSparkline from './AssetSparkline.tsx';
import { fundTrend, holdingLines, quantity, quoteDay, symbol, type HoldingSort, type MovementGroup, type portfolio, type PortfolioRow } from './portfolio.ts';

type Props = {
  allocations: ReturnType<typeof portfolio>['allocations'];
  groups: MovementGroup[];
  trends: Dashboard['trends'];
  masked: boolean;
  money: (value:string|null, sign?:boolean)=>string;
  status: (row:PortfolioRow)=>{label:string;tone:string}|null;
  expanded: string;
  onToggle: (row:PortfolioRow)=>void;
  detail: (row:PortfolioRow, impact:string|null)=>ReactNode;
};

const columns:Record<HoldingSort,string>={
  marketValue:'市值',profit:'持有盈亏',profitPercent:'收益率',impact:'估算变动',change:'涨跌幅',
};
const compactAmount=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumSignificantDigits:4});

export default function HoldingsTable({allocations,groups,trends,masked,money,status,expanded,onToggle,detail}:Props) {
  const [sort,setSort]=useState<HoldingSort>('marketValue');
  const [metric,selectMetric]=useState('amounts');
  const [descending,setDescending]=useState(true);
  const lines=holdingLines(allocations,groups,sort,descending);
  const multipleAccounts=new Set(lines.map(({row})=>row.account)).size>1;
  const allFunds=lines.every(({row})=>row.fund);
  const anyFunds=lines.some(({row})=>row.fund);
  const tone=(value?:string|null)=>masked?'':colorClass(value);
  function amount(value:string|null,sign=false) {
    const exact=money(value,sign);
    if(masked || value===null || Math.abs(Number(value))<10_000)return exact;
    return <span className="ph-amount" title={exact}>
      <span className="ph-exact" data-wide={exact.length>10 || undefined}>{exact}</span>
      <span className="ph-abbr">{sign && Number(value)>0?'+':''}{compactAmount.format(Number(value))}</span>
    </span>;
  }

  function header(key:HoldingSort, narrow?:HoldingSort) {
    const active=sort===key;
    const Icon=descending?ArrowDown:ArrowUp;
    return <th scope="col" className={'ph-'+key} aria-sort={active?(descending?'descending':'ascending'):undefined}>
      <button type="button" onClick={()=>{
        setDescending(!active || !descending);
        setSort(key);
      }}>{columns[key]}{active && <Icon size={14} aria-hidden="true"/>}</button>
      {narrow && <span className="ph-narrow">{columns[narrow]}</span>}
    </th>;
  }

  return <section className="ph-list" aria-label="持仓明细" data-metric={metric}>
    <div className="pf-mobile-metrics" role="group" aria-label="明细指标">
      {[['amounts','持有'],['profit','盈亏'],['changes','最近一期']].map(([id,label])=>
        <button key={id} type="button" aria-pressed={metric===id} onClick={()=>selectMetric(id)}>{label}</button>)}
    </div>
    <table aria-label="持仓明细">
      <thead><tr>
        <th scope="col" className="ph-name">资产名称 <span>{lines.length}</span>
          {sort!=='marketValue' && <small className="pf-sorted">{columns[sort]} {descending?'↓':'↑'}</small>}
        </th>
        {header('marketValue','impact')}
        <th scope="col" className="ph-weight">占比</th>
        {header('profit','profitPercent')}
        {header('profitPercent')}
        {header('impact')}
        {header('change')}
        <th scope="col" className="ph-price">{allFunds?'单位净值':anyFunds?'净值 / 现价':'最近报价'}</th>
        <th scope="col" className="ph-day">{allFunds?'净值日':'报价日'}</th>
        <th scope="col" className="ph-trend">近期走势</th>
        <th className="ph-caret" aria-label="展开详情"/>
      </tr></thead>
      {lines.map(({row,percent,move})=>{
        const open=expanded===row.id;
        const label=status(row);
        const trend=row.fund?fundTrend(row.fund):trends?.[row.instrumentId];
        const day=move?.day??quoteDay(row);
        const stamp=day?<time dateTime={day} title={day}>{day.slice(5).replace('-','/')}</time>:'—';
        const impact=amount(move?.value??null,true);
        const rate=masked?'••••':row.profitPercent==null?'—':signed(row.profitPercent)+'%';
        const triggered=move?.triggered && <Bell size={13} aria-label="达到提醒幅度"/>;
        return <tbody key={row.id}>
          <tr className="ph-row" data-open={open || undefined} onClick={event=>{
            const selection=window.getSelection();
            if(event.detail && selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))return;
            onToggle(row);
          }}>
            <th scope="row" className="ph-name">
              <button id={'holding-'+row.id} type="button" className="ph-line" aria-expanded={open}>
                <b>{row.instrument.name}</b>
                <small>{row.direction==='short'?'空头 · ':''}{symbol(row)}
                  {multipleAccounts && ' · '+row.account}
                  {label ? <span className={'ph-label ph-label--'+label.tone}> · {label.label}</span>
                    : !masked && <span className="ph-qty"> · {quantity(row,true)}</span>}
                  {day && <span className="ph-stamp"> · {stamp}</span>}
                </small>
              </button>
            </th>
            <td className="ph-marketValue"><b>{amount(row.marketValue)}</b>
              <span className={'ph-narrow '+tone(move?.value)}>{triggered}{impact}</span></td>
            <td className="ph-weight">{masked?'••••':percent===null?'—':<span>
              <i aria-hidden="true"><i style={{width:percent+'%'}}/></i>{percent.toFixed(1)}%</span>}</td>
            <td className={'ph-profit '+tone(row.profit)}>{!masked && row.averageCostKnown===false?'成本待补':amount(row.profit,true)}
              <span className="ph-narrow">{rate}</span></td>
            <td className={'ph-profitPercent '+tone(row.profitPercent)}>{rate}</td>
            <td className={'ph-impact '+tone(move?.value)}>{impact}</td>
            <td className={'ph-change '+colorClass(move?.percent)}>{triggered}{move?signed(move.percent)+'%':'—'}</td>
            <td className="ph-price">{row.fund?row.fund.nav.value:formatPrice(row.quote?.price)}
              {day && <span className="ph-stamp">{stamp}</span>}</td>
            <td className="ph-day">{stamp}</td>
            <td className="ph-trend">{trend?<AssetSparkline compact nav={!!row.fund} trend={trend}/>:'—'}</td>
            <td className="ph-caret" aria-hidden="true"><ChevronDown size={16}/></td>
          </tr>
          {open && <tr><td colSpan={11}>{detail(row,move?.value??null)}</td></tr>}
        </tbody>;
      })}
    </table>
  </section>;
}
