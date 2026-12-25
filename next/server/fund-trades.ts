import type { StoreLike } from '../shared/contracts.ts';
import { valueFund, type FundBalance, type NavSeries } from '../shared/fund.ts';
import { fillFund, type FundFill, type FundOrder } from '../shared/portfolio-book.ts';
import { AppError, decimal } from './domain.ts';

export interface StoredFill extends FundFill { before:FundBalance }

function readOrder(input:FundOrder):FundOrder {
  if(!input || typeof input.id!=='string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.id) ||
    !Number.isSafeInteger(input.version) || typeof input.day!=='string' || !/^\d{4}-\d\d-\d\d$/.test(input.day) ||
    typeof input.price!=='string' || input.price.length>24 || !['buy','sell'].includes(input.side) ||
    !['quantity','amount'].includes(input.inputMode))throw new AppError('请核对成交方向、日期和编号。');
  return {id:input.id,version:input.version,day:input.day,price:input.price,side:input.side,inputMode:input.inputMode,
    input:decimal(input.input,'成交数量或金额',{positive:true}),fee:decimal(input.fee,'费用',{nonnegative:true})};
}

export function recordFundTrade(store:StoreLike,fundId:string,body:FundOrder,at:Date) {
  const order=readOrder(body);
  return store.transaction(()=>{
    const existing=store.get<StoredFill>('fundFills',order.id);
    if(existing) {
      if(existing.reversedAt || existing.fundId!==fundId || JSON.stringify(readOrder(existing))!==JSON.stringify(order))
        throw new AppError('成交编号已使用，请刷新后核对。',409,'VERSION_CONFLICT');
      return {id:order.id,created:false};
    }
    const fund=store.get<FundBalance>('fundHoldings',fundId);
    if(!fund || fund.version!==order.version)throw new AppError('持仓已变化，请刷新后重新核对。',409,'VERSION_CONFLICT');
    const series=store.get<NavSeries>('fundNav',fund.code);
    const nav=series?.rows.find(row=>row.day===order.day);
    if(!series || !nav || nav.value!==order.price || series.failedAt || +at-Date.parse(series.checkedAt)>90*60000 ||
       valueFund(fund,series).needsReview)throw new AppError('净值或份额需核对，请刷新后再登记。',409,'NAV_CHANGED');
    const fill=fillFund(order,fund,nav);
    if('error' in fill && fill.error!==undefined)throw new AppError(fill.error);
    const recordedAt=at.toISOString();
    const record:StoredFill={...order,...fill,recordedAt,fundId,account:fund.account,code:fund.code,name:fund.name,before:fund};
    store.put('fundFills',record);
    if(fill.balance==='0')store.remove('fundHoldings',fundId);
    else {
      const tradeNavs=Object.fromEntries(Object.entries(fund.tradeNavs??{}).filter(([day])=>day>=series.rows.at(-1)!.day));
      tradeNavs[order.day]=order.price;
      store.put<FundBalance>('fundHoldings',{...fund,units:fill.balance,totalCost:fill.remainingCost,updatedAt:recordedAt,
        tradeNavs,lastTradeDay:order.day,estimatedTrade:fund.estimatedTrade || order.inputMode==='amount',version:fund.version+1});
    }
    return {id:order.id,created:true};
  });
}

export function canUndo(fill:StoredFill,funds:FundBalance[],fills:StoredFill[]) {
  if(fill.reversedAt)return false;
  const current=funds.find(f=>f.code===fill.code && f.account===fill.account);
  if(!current)return fill.balance==='0' && funds.length<100 &&
    fills.findLast(row=>row.code===fill.code && row.account===fill.account)?.id===fill.id;
  return fill.fundId===current.id && current.version===fill.version+1 && current.updatedAt===fill.recordedAt;
}

export function reverseFundTrade(store:StoreLike,id:string,at:Date) {
  return store.transaction(()=>{
    const row=store.get<StoredFill>('fundFills',id);
    if(!row || !canUndo(row,store.list('fundHoldings'),store.list('fundFills')))
      throw new AppError('只能撤销当前余额对应的最后一笔成交。',409,'VERSION_CONFLICT');
    const reversedAt=at.toISOString();
    store.put<FundBalance>('fundHoldings',{...row.before,version:row.version+2,updatedAt:reversedAt});
    store.put<StoredFill>('fundFills',{...row,reversedAt});
    return {ok:true};
  });
}
