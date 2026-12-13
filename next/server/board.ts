import type { Board, Position, StoreLike } from '../shared/contracts.ts';
import { AppError } from './domain.ts';

/** Layout is independent of the positions: reordering must not reset alert state. */
export function getBoard(store: StoreLike): Board {
  const ids = store.list<Position>('positions').map(position => position.id);
  const available = new Set(ids);
  const saved = store.get<Board>('meta', 'board');
  const order = [...new Set((saved?.order ?? []).filter(id => available.has(id)))];
  const included = new Set(order);
  order.push(...ids.filter(id => !included.has(id)));
  return { version: saved?.version ?? 0, order, hiddenIds: [...new Set((saved?.hiddenIds ?? []).filter(id => available.has(id)))] };
}

export function saveBoard(store: StoreLike, input: unknown): Board {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('卡片排列必须是对象');
  const { version, order, hiddenIds } = input as Record<string, unknown>;
  if (!Number.isSafeInteger(version) || Number(version) < 0) throw new AppError('卡片排列版本无效');
  for (const list of [order, hiddenIds]) {
    if (!Array.isArray(list) || list.length > 100 || list.some(id => typeof id !== 'string' || !id || id.length > 200) || new Set(list).size !== list.length) throw new AppError('卡片列表必须包含不重复的有效编号');
  }
  return store.transaction(() => {
    const current = getBoard(store);
    if (version !== current.version) throw new AppError('卡片排列已被其他页面修改，请重新打开管理后再保存', 409, 'VERSION_CONFLICT');
    const ids = new Set(current.order);
    const nextOrder = order as string[], nextHidden = hiddenIds as string[];
    if (nextOrder.length !== ids.size || nextOrder.some(id => !ids.has(id)) || nextHidden.some(id => !ids.has(id))) throw new AppError('关注列表已发生变化，请刷新后重新排列', 409, 'BOARD_MEMBERSHIP_CHANGED');
    const next = { version: current.version + 1, order: [...nextOrder], hiddenIds: [...nextHidden] };
    store.put('meta', { id: 'board', ...next });
    return next;
  });
}
