import { Decimal } from 'decimal.js';
import type { HoldingLedger, HoldingSummary, HoldingTrade, Instrument, Position, PositionView } from './contracts.ts';

const HoldingDecimal = Decimal.clone({ precision:40 });
const LedgerDecimal = Decimal.clone({ precision:96 });
export const holdingMinimumQuantity = '0.000000000000000001';
export const holdingMaximum = '1e30';

export function referencePriceOnly(instrument: Pick<Instrument,'priceId'>) {
  return instrument.priceId==='hf_XAU' || /=(?:F|X)$/.test(instrument.priceId);
}

export function canRecordHolding(instrument: Pick<Instrument,'type'|'priceId'>) {
  return instrument.type!=='index' && !referencePriceOnly(instrument);
}

export function parseHoldingDraft(quantity: string, averageCost: string) {
  function parse(value:string, positive:boolean) {
    value = value.trim();
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return null;
    const amount = new HoldingDecimal(value);
    if (amount.gt(holdingMaximum) || amount.decimalPlaces()>18 || (positive && !amount.gt(0))) return null;
    return amount.toFixed();
  }
  const amount = parse(quantity,true);
  const cost = parse(averageCost,false);
  return amount && cost!==null ? {quantity:amount,averageCost:cost} : null;
}

export function holdingQuantityFromAmount(amount: string, price: string) {
  const parsed = parseHoldingDraft(amount,price);
  if (!parsed || parsed.averageCost==='0') return null;
  const quantity = new LedgerDecimal(parsed.quantity).div(parsed.averageCost).toDecimalPlaces(18,LedgerDecimal.ROUND_DOWN);
  return quantity.gt(0) && quantity.lte(holdingMaximum) ? quantity.toFixed() : null;
}

export function parseHoldingTotalCost(quantity: string, totalCost: string) {
  const draft = parseHoldingDraft(quantity, totalCost);
  if (!draft) return null;
  const average = new LedgerDecimal(draft.averageCost).div(draft.quantity);
  if (average.gt(holdingMaximum)) return null;
  return {quantity:draft.quantity, averageCost:average.toDecimalPlaces(18).toFixed(), manualTotalCost:draft.averageCost};
}

export function holdingTradeAmounts(trade: Pick<HoldingTrade,'inputMode'|'input'|'price'>) {
  if (trade.inputMode==='quantity') return {quantity:trade.input,gross:new LedgerDecimal(trade.input).times(trade.price).toFixed()};
  const quantity = holdingQuantityFromAmount(trade.input,trade.price);
  return quantity ? { quantity, gross:trade.input } : null;
}

export function hasOpenHolding(position: Pick<Position,'holdingEnabled'|'quantity'>) {
  return position.holdingEnabled !== false && Number(position.quantity)>0;
}

type LedgerCalculation = {quantity:string;averageCost:string;holdingSummary:HoldingSummary}
  | {trade:HoldingTrade;reason:'AMOUNT_RANGE'|'OPENING_FEE'|'INSUFFICIENT_QUANTITY'};
export function holdingLedgerTotals(ledger: HoldingLedger, direction: Position['direction']): LedgerCalculation {
  let quantity = new LedgerDecimal(ledger.opening?.quantity ?? 0);
  let carryingCost = ledger.opening?.carryingCost === undefined
    ? quantity.mul(ledger.opening?.averageCost ?? 0)
    : new LedgerDecimal(ledger.opening.carryingCost);
  let realizedProfit = new LedgerDecimal(0);
  const increase = direction==='long' ? 'buy' : 'sell';
  const trades = [...ledger.trades].sort((a,b)=>a.executedAt.localeCompare(b.executedAt));
  for (const trade of trades) {
    const amounts = holdingTradeAmounts(trade);
    if (!amounts) return {trade,reason:'AMOUNT_RANGE'} as const;
    const units = new LedgerDecimal(amounts.quantity);
    const gross = new LedgerDecimal(amounts.gross);
    if (trade.side===increase) {
      const basis = direction==='long' ? gross.plus(trade.fee) : gross.minus(trade.fee);
      if (basis.lt(0)) return {trade,reason:'OPENING_FEE'} as const;
      quantity = quantity.plus(units);
      carryingCost = carryingCost.plus(basis);
    } else {
      if (units.gt(quantity)) return {trade,reason:'INSUFFICIENT_QUANTITY'} as const;
      const allocated = units.eq(quantity) ? carryingCost : carryingCost.times(units).div(quantity);
      realizedProfit = realizedProfit.plus(direction==='long' ? gross.minus(allocated) : allocated.minus(gross)).minus(trade.fee);
      carryingCost = carryingCost.minus(allocated);
      quantity = quantity.minus(units);
    }
  }
  return { quantity:quantity.toFixed(), averageCost:quantity.isZero() ? '0' : carryingCost.div(quantity).toDecimalPlaces(18).toFixed(),
    holdingSummary: { carryingCost:carryingCost.toFixed(), realizedProfit:realizedProfit.toFixed(), tradeCount:trades.length } };
}

type Valuation = Pick<PositionView,'costValue'|'marketValue'|'profit'|'profitPercent'>;

export function valueHolding(position: Pick<Position,'quantity'|'averageCost'|'averageCostKnown'|'direction'|'holdingSummary'|'manualTotalCost'>, price?: string): Valuation {
  const quantity = new HoldingDecimal(position.quantity);
  if (position.holdingSummary && quantity.isZero()) return {costValue:'0',marketValue:'0',profit:null,profitPercent:null};
  if (position.averageCostKnown===false) {
    return {costValue:null,marketValue:price===undefined?null:quantity.mul(price).toFixed(),profit:null,profitPercent:null};
  }
  const exactCost = position.holdingSummary?.carryingCost ?? position.manualTotalCost;
  const cost = exactCost === undefined ? quantity.mul(position.averageCost) : new HoldingDecimal(exactCost);
  if (price===undefined) return {costValue:cost.toFixed(),marketValue:null,profit:null,profitPercent:null};
  const marketValue = quantity.mul(price);
  const profit = marketValue.minus(cost).mul(position.direction==='short' ? -1 : 1);
  return {
    costValue:cost.toFixed(),marketValue:marketValue.toFixed(),profit:profit.toFixed(),
    profitPercent:cost.gt(0) ? profit.div(cost).mul(100).toFixed() : null,
  };
}
