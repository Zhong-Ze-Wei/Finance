import type { PositionView } from '../shared/contracts.ts';
import { assetCategory, type AssetCategory } from './asset-categories.ts';

export interface BoardPreferences { version: number; order: string[]; hiddenIds: string[]; }

export function orderedIds(ids: string[], order: string[]): string[] {
  const available = new Set(ids);
  return [...new Set([...order.filter(id => available.has(id)), ...ids])];
}

export function visibleIds(ids: string[], board: Pick<BoardPreferences, 'order' | 'hiddenIds'>): string[] {
  const hidden = new Set(board.hiddenIds);
  return orderedIds(ids, board.order).filter(id => !hidden.has(id));
}

export function selectedVisibleId(selected: string | null, visible: string[]): string | null {
  return selected && visible.includes(selected) ? selected : visible[0] || null;
}

export function nearbyVisibleId(selected: string | null, previous: string[], remaining: string[]): string | null {
  const available = new Set(remaining);
  const index = selected ? previous.indexOf(selected) : -1;
  if (selected && available.has(selected)) return selected;
  if (index >= 0) {
    for (let offset = 1; offset < previous.length; offset++) {
      if (available.has(previous[index + offset])) return previous[index + offset];
      if (available.has(previous[index - offset])) return previous[index - offset];
    }
  }
  return remaining[0] ?? null;
}

export function assetSearchKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s:._-]/g, '');
}

export function matchesAsset(position: PositionView, query: string): boolean {
  const {name, symbol, priceId, ohlcId} = position.instrument;
  return !query || [name, symbol, priceId, ohlcId ?? ''].some(value => assetSearchKey(value).includes(query));
}

export function boardCardLists(positions: PositionView[], order: string[], hiddenIds: string[], category: AssetCategory, search: string) {
  const byId = new Map(positions.map(position => [position.id, position]));
  const hidden = new Set(hiddenIds);
  const visible = order.filter(id => byId.has(id) && !hidden.has(id));
  const stored = order.flatMap(id => hidden.has(id) && byId.has(id) ? [byId.get(id)!] : []);
  const query = assetSearchKey(search);
  const inCategory = (position: PositionView) => category === 'all' || assetCategory(position.instrument) === category;
  const sortable = visible.filter(id => inCategory(byId.get(id)!));
  return {
    visible, stored, byId, sortable,
    shown: sortable.filter(id => matchesAsset(byId.get(id)!,query)),
    library: stored.filter(position => inCategory(position) && matchesAsset(position,query)),
  };
}

export function moveCard(order: string[], source: string, target: string): string[] {
  const from = order.indexOf(source), to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return [...order];
  const next = [...order];
  next.splice(from, 1); next.splice(to, 0, source);
  return next;
}

export function toggleCard(order: string[], hiddenIds: string[], id: string): string[] {
  if (!order.includes(id)) return [...hiddenIds];
  return hiddenIds.includes(id) ? hiddenIds.filter(value => value !== id) : [...hiddenIds, id];
}

/** Reorder only the visible slots offered by the active category. */
export function moveVisibleCard(order: string[], hiddenIds: string[], source: string, target: string, categoryIds = order): string[] {
  const hidden = new Set(hiddenIds), included = new Set(categoryIds);
  const movable = (id: string) => included.has(id) && !hidden.has(id);
  const moved = moveCard(order.filter(movable), source, target);
  let index = 0;
  return order.map(id => movable(id) ? moved[index++] : id);
}

/** Apply only changed relative positions and visibility to the newest board. */
export function mergeBoardDraft(base: BoardPreferences, draft: BoardPreferences, latest: BoardPreferences): BoardPreferences | null {
  const ranks = (ids: string[]) => new Map(ids.map((id, index) => [id, index]));
  const before = ranks(base.order), local = ranks(draft.order);
  const ids = latest.order;
  const links = ids.map(() => [] as number[]), incoming = ids.map(() => 0);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = ids[i], b = ids[j];
    const beforeA = before.get(a), beforeB = before.get(b), localA = local.get(a), localB = local.get(b);
    const changed = beforeA !== undefined && beforeB !== undefined && localA !== undefined && localB !== undefined &&
      (beforeA < beforeB) !== (localA < localB);
    const reverse = changed && localA > localB;
    const from = reverse ? j : i, to = reverse ? i : j;
    links[from].push(to);
    incoming[to]++;
  }
  const order: string[] = [];
  const available = incoming.flatMap((count,index)=>count === 0 ? [index] : []);
  while (available.length) {
    const index = available.pop()!;
    order.push(ids[index]);
    for (const next of links[index]) if (--incoming[next] === 0) available.push(next);
  }
  // The combined pairwise moves are inconsistent; keep the draft for manual resolution.
  if (order.length !== ids.length) return null;
  const originalHidden = new Set(base.hiddenIds), draftHidden = new Set(draft.hiddenIds), serverHidden = new Set(latest.hiddenIds);
  const hiddenIds = ids.filter(id => before.has(id) && local.has(id) && originalHidden.has(id) !== draftHidden.has(id)
    ? draftHidden.has(id)
    : serverHidden.has(id));
  return {version:latest.version,order,hiddenIds};
}
