import { createHash } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type { HoldingLedger, PositionView, StoreLike } from '../shared/contracts.ts';
import { getSettings } from './domain.ts';
import type { FundView } from '../shared/fund.ts';
import { hasOpenHolding, holdingTradeAmounts } from '../shared/holding.ts';
import { mainlandTime } from '../shared/mainland-session.ts';
import type { BookPoint, PortfolioHistory } from '../shared/portfolio-book.ts';
import { canUndo, type StoredFill } from './fund-trades.ts';

const D=Decimal.clone({precision:96});
type Scope=Omit<BookPoint,'day'|'at'> & {account:string;currency:string};
type Snapshot={id:string;at:string;scopes:Scope[];opening?:boolean};
type Correction={id:string;account:string;currency:string;revision:number};
const hash=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('base64url');
// Quotes change independently of trades. Align the dashboard and history
// using the underlying inventory, not a price equality test.
function revision(positions:PositionView[],funds:FundView[]) {
  return hash([positions.map(p=>[p.id,p.version]),funds.map(f=>[f.id,f.version,f.nav.day,f.checkedAt,f.failedAt,f.needsReview])]);
}

// A change in opening units without a matching cash entry is a balance correction.
// Its effect on market value can be shown, but must never be described as return.
function snapshot(positions:PositionView[],funds:FundView[],fills:StoredFill[],store:StoreLike,at:Date):Snapshot {
  function fresh(account:string,currency:string) {
    return {account,currency,correction:0,units:new Map<string,Decimal>(),net:new D(0),fees:new D(0),value:new D(0),missing:false,comparable:true};
  }
  const groups=new Map<string,ReturnType<typeof fresh>>();
  function group(account:string,currency:string) {
    const id=JSON.stringify([account,currency]);
    if(!groups.has(id))groups.set(id,fresh(account,currency));
    return groups.get(id)!;
  }
  for(const marker of store.list<Correction>('portfolioCorrections')) {
    group(marker.account,marker.currency).correction=marker.revision;
  }
  for(const fund of funds) {
    const scope=group(fund.account,'CNY');
    scope.value=scope.value.plus(fund.value);
    scope.units.set(fund.id,new D(fund.units));
    if(fund.failedAt || fund.needsReview || !fund.checkedAt || +at-Date.parse(fund.checkedAt)>90*60000 ||
       +at-Date.parse(fund.nav.day)>14*86400000)scope.comparable=false;
  }
  for(const fill of fills) {
    if(fill.reversedAt)continue;
    const scope=group(fill.account,'CNY');
    const units=scope.units.get(fill.fundId)??new D(0);
    scope.units.set(fill.fundId,fill.side==='buy'?units.minus(fill.quantity):units.plus(fill.quantity));
    scope.net=scope.net.plus(fill.cash);
    scope.fees=scope.fees.plus(fill.fee);
  }
  for(const row of positions) {
    if(!hasOpenHolding(row) && !row.holdingSummary)continue;
    const scope=group(row.account,row.instrument.currency);
    if(hasOpenHolding(row)) {
      if(row.marketValue===null)scope.missing=true;
      else scope.value=scope.value.plus(row.marketValue);
    }
    if(row.direction==='short' || (hasOpenHolding(row) && (!row.quote || row.quote.quality==='demo' ||
      +at-Date.parse(row.quote.asOf)>10*86400000)))scope.comparable=false;
    const ledger=row.holdingSummary && store.get<HoldingLedger>('holdingLedgers',row.id);
    scope.units.set(row.id,new D(ledger?(ledger.opening?.quantity??'0'):row.quantity));
    if(ledger)for(const trade of ledger.trades) {
      const amount=holdingTradeAmounts(trade);
      if(!amount){scope.comparable=false;continue;}
      const gross=new D(amount.gross);
      scope.net=scope.net.plus(trade.side==='buy'?gross:gross.negated()).plus(trade.fee);
      scope.fees=scope.fees.plus(trade.fee);
    }
  }
  const scopes=[...groups].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,scope])=>{
    const {account,currency,net,fees,missing,value,units,comparable,correction}=scope;
    const opening=[...units].filter(([,u])=>!u.isZero()).map(([key,u])=>[key,u.toFixed()]).sort();
    return {account,currency,net:net.toFixed(),fees:fees.toFixed(),value:missing?null:value.toFixed(),comparable:comparable&&!missing,
      signature:opening.length||correction?hash([opening,correction]):''};
  });
  return {id:mainlandTime(+at).date,at:at.toISOString(),scopes};
}

function point(daily:Snapshot,account:string,currency:string):BookPoint|undefined {
  const rows=daily.scopes.filter(r=>r.currency===currency && (!account||account===r.account));
  if(!rows.length)return;
  const sum=(key:'value'|'net'|'fees')=>rows.reduce((total,row)=>total.plus(row[key]??0),new D(0)).toFixed();
  return {day:mainlandTime(Date.parse(daily.at)).date,at:daily.at,...(daily.opening&&{opening:true}),
    value:rows.some(row=>row.value===null)?null:sum('value'),net:sum('net'),fees:sum('fees'),
    signature:hash(rows.flatMap(r=>r.signature?[[r.account,r.signature]]:[])),comparable:rows.every(row=>row.comparable)};
}

export function portfolioBook(store:StoreLike,now:()=>Date,positions:()=>PositionView[],funds:()=>FundView[]) {
  // A deleted / edited trade must not masquerade as a new cash flow. Keep a
  // per-account generation even for ledgers that started and ended at zero.
  function correct(account:string,currency:string) {
    if(getSettings(store).demoMode)return;
    const id=hash([account,currency]);
    const old=store.get<Correction>('portfolioCorrections',id);
    store.put<Correction>('portfolioCorrections',{id,account,currency,revision:(old?.revision??0)+1});
  }
  function update<T>(write:()=>T) {
    return store.transaction(()=>{
      capture();
      const result=write();
      capture();
      return result;
    });
  }
  function capture() {
    if(getSettings(store).demoMode)return;
    const held=positions(),balances=funds(),fills=store.list<StoredFill>('fundFills');
    const current=snapshot(held,balances,fills,store,now());
    if(!current.scopes.length)return;
    const last=store.get<Snapshot>('portfolioDays',current.id);
    if(last && JSON.stringify(last.scopes)===JSON.stringify(current.scopes))return;
    store.transaction(()=>{
      if(!store.get('portfolioBase','first')) {
        // A single initial import of existing monetary balances is an actual
        // opening observation. Never backfill its intervening market values.
        const first=balances[0]?.updatedAt;
        const imported=!!first && Number.isFinite(Date.parse(first)) && first<=current.at && !fills.length &&
          !held.some(p=>hasOpenHolding(p)||p.holdingSummary) && balances.every(f=>f.updatedAt===first &&
            f.version===1 && f.amount && f.purchaseFee===undefined && !f.needsReview);
        const base=imported?snapshot([],balances.map(f=>({...f,value:f.amount!,checkedAt:first,
          failedAt:undefined,nav:f.anchor})),[],store,new Date(first)):current;
        store.put('portfolioBase',{...base,id:'first',opening:imported});
      }
      store.put('portfolioDays',current);
    });
  }
  function read(account:string,currency:string):PortfolioHistory {
    const holdings=funds();
    const fills=store.list<StoredFill>('fundFills');
    const held=positions();
    const live=snapshot(held,holdings,fills,store,now());
    const base=store.get<Snapshot>('portfolioBase','first');
    const days=store.list<Snapshot>('portfolioDays',{newestFirst:true,limit:367}).filter(d=>d.id<live.id).sort((a,b)=>a.id.localeCompare(b.id));
    const points=[...days,live].flatMap(day=>point(day,account,currency)??[]);
    const first=base && point(base,account,currency);
    // Preserve the opening reading even when the first purchase is on day one.
    if(first && points.length && first.at<=points[0].at &&
       (first.day<points[0].day || first.net!==points[0].net || first.value!==points[0].value))points.unshift(first);
    const trades=currency==='CNY'?fills.filter(f=>!account||f.account===account).slice(-100).reverse()
      .map(({before,...trade})=>({...trade,undoable:canUndo({...trade,before},holdings,fills)})):[];
    return {revision:revision(held,holdings),points,trades};
  }
  return {capture,read,correct,update,revision};
}
