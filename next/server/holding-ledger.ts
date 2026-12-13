import type { HoldingLedger, HoldingTrade, Instrument, Position } from '../shared/contracts.ts';
import { holdingLedgerTotals, referencePriceOnly } from '../shared/holding.ts';
import { AppError, decimal } from './domain.ts';
import type { Store } from './store.ts';

const tradeIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function readHoldingLedger(store: Store, position: Position) {
  const instrument = store.get<Instrument>('instruments', position.instrumentId);
  if (!instrument || instrument.type==='index' || referencePriceOnly(instrument)) {
    throw new AppError('此标的仅支持观察价格', 400, 'LEDGER_UNAVAILABLE');
  }
  const ledger = store.get<HoldingLedger>('holdingLedgers', position.id);
  return ledger ?? {
    id:position.id,
    opening:position.holdingEnabled === false || position.averageCostKnown===false ? null : {
      quantity:position.quantity,averageCost:position.averageCost,
      ...(position.manualTotalCost!==undefined && {carryingCost:position.manualTotalCost}),
    },
    trades:[],
  };
}

export function readHoldingTrade(id: string, input: Record<string,unknown>, at: Date): HoldingTrade {
  if (!tradeIdPattern.test(id)) throw new AppError('成交编号无效');
  const { side, executedAt, inputMode } = input;
  if (side!=='buy' && side!=='sell') throw new AppError('请选择成交方向');
  if (inputMode!=='amount' && inputMode!=='quantity') throw new AppError('请选择成交金额或数量');
  const time = typeof executedAt==='string' && /^\d{4}-/.test(executedAt) ? Date.parse(executedAt) : NaN;
  if (typeof executedAt!=='string' || !Number.isFinite(time) || new Date(time).toISOString()!==executedAt || time>at.getTime()+60_000) {
    throw new AppError('请选择有效的成交时间，最晚可填当前时间');
  }
  return {
    id, side, executedAt, inputMode,
    input:decimal(input.input, inputMode==='amount'?'成交金额':'成交数量', {positive:true}),
    price:decimal(input.price, '成交单价', {positive:true}),
    fee:decimal(input.fee ?? '0', '手续费', {nonnegative:true}),
  };
}

export function applyHoldingLedger(ledger: HoldingLedger, position: Position, at: Date): Position {
  if (position.averageCostKnown===false) throw new AppError('请先补填现有持仓均价，再记录后续成交',409,'HOLDING_COST_REQUIRED');
  const direction = position.holdingEnabled===false ? 'long' : position.direction;
  const totals = holdingLedgerTotals(ledger, direction);
  if ('reason' in totals) {
    const message = {
      AMOUNT_RANGE:'该笔成交金额换算出的数量超出范围',
      OPENING_FEE:'空头开仓的手续费不能超过成交金额',
      INSUFFICIENT_QUANTITY:'该笔平仓超过成交时间点的可用数量，请核对日期或补录较早成交',
    }[totals.reason];
    throw new AppError(message, 400, totals.reason);
  }
  const {manualTotalCost: _openingCost,...saved} = position;
  return {...saved,...totals,direction,holdingEnabled:true,version:position.version+1,updatedAt:at.toISOString()};
}
