import { Decimal } from 'decimal.js';
import type { PositionView } from '../shared/contracts.ts';
import type { FundView } from '../shared/fund.ts';
import { hasOpenHolding } from '../shared/holding.ts';

const Amount = Decimal.clone({ precision: 96 });
type AmountField = 'marketValue' | 'profit' | 'costValue';

function fundRow(fund:FundView) {
  return { id:fund.id, account:fund.account, fund, quantity:fund.units, direction:'long' as const,
    averageCostKnown:fund.totalCost!==undefined,
    averageCost:fund.totalCost ? new Amount(fund.totalCost).div(fund.units).toDecimalPlaces(8).toFixed() : '0',
    costValue:fund.totalCost??null, marketValue:fund.value, profit:fund.profit,
    quote:{price:fund.nav.value,asOf:fund.nav.day,changePercent:fund.nav.change,quality:'nav' as const},
    instrument:{ name:fund.name,symbol:fund.code,currency:'CNY',market:'nav' as const,type:'fund' as const },
  };
}
export type PortfolioRow = (PositionView & {fund?:undefined}) | ReturnType<typeof fundRow>;

function total(rows: PortfolioRow[], field: AmountField) {
  // Absence of either a quote or a basis must not be interpreted as zero.
  if (!rows.length || rows.some(row => row[field] === null)) return null;
  return rows.reduce((n,row) => n.plus(row[field]!),new Amount(0)).toFixed();
}

export function portfolio(positions: PositionView[], account: string, preferredCurrency: string, funds:FundView[]=[]) {
  const available:PortfolioRow[] = [...positions.filter(hasOpenHolding), ...funds.map(fundRow)];
  const accounts = Array.from(new Set([...positions,...funds].map(p => p.account)));
  const selected = accounts.includes(account) ? account : '';
  const inScope = (p: {account:string}) => !selected || p.account === selected;
  const held = available.filter(inScope);
  const watching = positions.filter(p => inScope(p) && p.holdingEnabled === false);
  const currencies = Array.from(new Set(held.map(p => p.instrument.currency)));
  const currency = currencies.includes(preferredCurrency) ? preferredCurrency : currencies.includes('CNY') ? 'CNY' : currencies[0];
  const rows = held.filter(p => p.instrument.currency === currency);
  const marketValue = total(rows,'marketValue');
  const profit = total(rows,'profit');
  const cost = total(rows,'costValue');
  const missingQuote = rows.filter(p=>p.marketValue===null);
  const missingCost = rows.filter(p=>p.averageCostKnown===false);
  const allocations = rows.map(row=>({
    row,
    percent: marketValue && new Amount(marketValue).gt(0) && row.marketValue!==null
      ? new Amount(row.marketValue).div(marketValue).mul(100).toNumber() : null,
  })).sort((a,b) => (b.percent ?? 0) - (a.percent ?? 0));
  const returnRate=cost!==null && new Amount(cost).gt(0) && profit!==null
    ? new Amount(profit).div(cost).times(100).toFixed(2) : null;
  return { accounts, selected, available, held, watching, currencies, currency, rows, marketValue, cost, profit,
    allocations, returnRate, missingQuote, missingCost, hasShort:rows.some(row=>row.direction==='short') };
}

// Estimate the impact of a price change with the current number of units.
// A NAV date, a market close and a rolling 24-hour quote are different periods.
type Move={row:PortfolioRow;value:string;percent:string;triggered:boolean};
export type MovementGroup={key:string;day:string;basis:string;currency:string;total:string;items:Move[]};
export function movements(rows:PortfolioRow[],threshold:number,
  comparable:(row:PortfolioRow)=>boolean=row=>row.quote?.quality!=='stale') {
  const groups=new Map<string,MovementGroup>();
  for(const row of rows) {
    const q=row.quote;
    if(!q || row.marketValue===null || q.quality==='demo' || !comparable(row))continue;
    let value:Decimal;
    let percent:string;
    let day:string;
    let basis:string;
    if(row.fund) {
      const {nav,recent,needsReview,failedAt}=row.fund;
      if(needsReview || failedAt || nav.event || recent[0]?.day!==nav.day || !recent[1])continue;
      const difference=new Amount(nav.value).minus(recent[1].value);
      value=difference.mul(row.quantity);
      percent=nav.change??difference.div(recent[1].value).mul(100).toFixed(2);
      day=nav.day;
      basis='净值较前一期';
    } else {
      if(q.changePercent==null || !Number.isFinite(Number(q.changePercent)) || Number(q.changePercent)<=-100 ||
        !Number.isFinite(Date.parse(q.asOf)))continue;
      percent=q.changePercent;
      value=new Amount(row.marketValue).mul(percent).div(new Amount(100).plus(percent));
      if(row.direction==='short')value=value.negated();
      const crypto=row.instrument.market==='crypto';
      const zone=row.instrument.market==='us'?'America/New_York':'Asia/Shanghai';
      day=new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(new Date(q.asOf));
      basis=crypto?'近 24 小时':row.instrument.market==='us'?'美股较前收':
        row.instrument.market==='hk'?'港股较前收':'场内较前收';
    }
    const currency=row.instrument.currency;
    const key=day+' '+basis+' '+currency;
    const group=groups.get(key)??{key,day,basis,currency,items:[] as Move[],total:'0'};
    const rounded=value.toDecimalPlaces(2);
    group.total=new Amount(group.total).plus(rounded).toFixed();
    group.items.push({row,value:rounded.toFixed(),percent,triggered:threshold>0 && new Amount(percent).abs().gte(threshold)});
    groups.set(key,group);
  }
  const ordered=[...groups.values()].sort((a,b)=>b.day.localeCompare(a.day) || b.items.length-a.items.length);
  for(const group of ordered)group.items.sort((a,b)=>Math.abs(Number(b.value))-Math.abs(Number(a.value)));
  const alerts=ordered.flatMap(g=>g.items.filter(m=>m.triggered));
  return {groups:ordered,alerts,unavailable:rows.length-ordered.reduce((n,g)=>n+g.items.length,0)};
}
