import type { DeliverySummary, EventPage, EventRecord, EventView } from '../shared/contracts.ts';
import { AppError } from './domain.ts';
import type { Store } from './store.ts';

export function eventView(store: Store, id: string): EventView {
  if (!store.get('events',id)) throw new AppError('事件不存在',404,'EVENT_NOT_FOUND');
  return store.get<EventView>('eventViews',id) || {id,read:false,archived:false,version:0,updatedAt:null};
}
export function updateEventView(store: Store, id:string, input:Record<string,unknown>, now:Date):EventView {
  if (!input || typeof input!=='object' || Array.isArray(input) || !Number.isSafeInteger(input.version) || Number(input.version)<0 || !['read','archived'].some(key=>input[key]!==undefined)) throw new AppError('请提供记录状态和版本');
  for(const key of ['read','archived'])if(input[key]!==undefined&&typeof input[key]!=='boolean')throw new AppError('记录状态必须为布尔值');
  return store.transaction(()=>{
    const current=eventView(store,id);
    if(input.version!==current.version)throw new AppError('记录状态已被其他页面修改，请刷新后再操作',409,'VERSION_CONFLICT');
    if((input.read??current.read)===current.read&&(input.archived??current.archived)===current.archived)return current;
    return store.put('eventViews',{...current,read:(input.read??current.read) as boolean,archived:(input.archived??current.archived) as boolean,version:current.version+1,updatedAt:now.toISOString()});
  });
}

export function deliveryIssueCount(store: Store): number {
  const row = store.db.prepare("SELECT count(*) AS count FROM records WHERE collection='deliveries' AND json_extract(value,'$.status') IN ('failed','unknown')").get();
  return Number(row?.count || 0);
}

/** Counts unresolved historical deliveries, not a claim about current channel health. */
export function channelDeliveryIssues(store: Store): Map<string, number> {
  const rows = store.db.prepare("SELECT json_extract(value,'$.channelId') AS channelId,count(*) AS count FROM records WHERE collection='deliveries' AND json_extract(value,'$.status') IN ('failed','unknown') GROUP BY json_extract(value,'$.channelId')").all();
  return new Map(rows.map(row => [String(row.channelId),Number(row.count)]));
}

/** Active issues shown in the inbox exclude test messages and archived events. */
export function activeDeliveryIssues(store: Store): Map<string, number> {
  const rows = store.db.prepare(`
    SELECT json_extract(d.value,'$.channelId') AS channelId, count(*) AS count
    FROM records d
    JOIN records e ON e.collection='events' AND e.id=json_extract(d.value,'$.eventId')
    LEFT JOIN records v ON v.collection='eventViews' AND v.id=e.id
    WHERE d.collection='deliveries' AND json_extract(d.value,'$.status') IN ('failed','unknown')
      AND json_extract(e.value,'$.kind')<>'test' AND coalesce(json_extract(v.value,'$.archived'),0)<>1
    GROUP BY json_extract(d.value,'$.channelId')
  `).all();
  return new Map(rows.map(row => [String(row.channelId), Number(row.count)]));
}

/** Keyset pagination is stable when new events arrive between page requests.
 * Delivery labels are fetched for the actual page, never from a recent window. */
export function eventHistoryPage(store: Store, query: Record<string, unknown>): EventPage {
  const limit = query.limit === undefined ? 1000 : Number(query.limit);
  if ((query.limit !== undefined && typeof query.limit !== 'string') || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new AppError('每页条数须为 1 至 1000 的整数');
  const kind = query.kind === undefined || query.kind === 'all' ? null : query.kind;
  if (kind !== null && !['activity', 'rule', 'index', 'movement', 'external', 'test', 'report'].includes(String(kind))) throw new AppError('记录类型无效');
  if (kind !== null && typeof kind !== 'string') throw new AppError('记录类型无效');
  const issues = query.delivery === 'issues';
  if (query.delivery !== undefined && query.delivery !== 'all' && !issues) throw new AppError('投递筛选无效');
  const view=query.view??'all';
  if(typeof view!=='string'||!['all','inbox','unread','archived'].includes(view))throw new AppError('阅读状态筛选无效');
  const channelId = query.channelId ?? null;
  if (channelId!==null && (typeof channelId!=='string' || !channelId.trim() || channelId.length>200)) throw new AppError('通知渠道筛选无效');
  const clauses = ["e.collection='events'"], parameters: (string | number)[] = [];
  if (kind === 'activity') clauses.push("json_extract(e.value,'$.kind')<>'test'");
  else if (kind) { clauses.push("json_extract(e.value,'$.kind')=?"); parameters.push(kind); }
  if (issues || channelId) {
    const deliveryClauses = ["d.collection='deliveries'", "json_extract(d.value,'$.eventId')=e.id"];
    if (issues) deliveryClauses.push("json_extract(d.value,'$.status') IN ('failed','unknown')");
    if (channelId) {
      deliveryClauses.push("json_extract(d.value,'$.channelId')=?");
      parameters.push(channelId);
    }
    clauses.push(`EXISTS (SELECT 1 FROM records d WHERE ${deliveryClauses.join(' AND ')})`);
  }
  const archived="EXISTS (SELECT 1 FROM records v WHERE v.collection='eventViews' AND v.id=e.id AND json_extract(v.value,'$.archived')=1)";
  if(view==='archived')clauses.push(archived);
  if(view==='inbox'||view==='unread')clauses.push(`NOT ${archived}`);
  if(view==='unread')clauses.push("NOT EXISTS (SELECT 1 FROM records v WHERE v.collection='eventViews' AND v.id=e.id AND json_extract(v.value,'$.read')=1)");
  if (query.cursor !== undefined) {
    try {
      if (typeof query.cursor !== 'string' || query.cursor.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(query.cursor)) throw new Error();
      const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
      if (!Array.isArray(cursor) || ![5,6,7].includes(cursor.length) || cursor[0] !== 1 || cursor[1] !== kind || cursor[2] !== issues || (cursor[5]??'all')!==view || (cursor[6]??null)!==channelId || typeof cursor[3] !== 'string' || !Number.isFinite(Date.parse(cursor[3])) || typeof cursor[4] !== 'string' || !cursor[4] || cursor[4].length > 500) throw new Error();
      clauses.push("(json_extract(e.value,'$.occurredAt')<? OR (json_extract(e.value,'$.occurredAt')=? AND e.id<?))");
      parameters.push(cursor[3], cursor[3], cursor[4]);
    } catch { throw new AppError('翻页位置无效或与当前筛选不一致，请重新读取记录', 400, 'INVALID_CURSOR'); }
  }
  parameters.push(limit + 1);
  const rows = store.db.prepare(`SELECT e.value FROM records e WHERE ${clauses.join(' AND ')} ORDER BY json_extract(e.value,'$.occurredAt') DESC,e.id DESC LIMIT ?`).all(...parameters);
  const events = rows.slice(0, limit).map(row => JSON.parse(String(row.value)) as EventRecord);
  const last = events.at(-1);
  const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify([1, kind, issues, last.occurredAt, last.id,view,...(channelId?[channelId]:[])])).toString('base64url') : null;
  const deliveries = events.length ? store.db.prepare(`
    SELECT d.id,json_extract(d.value,'$.eventId') AS eventId,json_extract(d.value,'$.channelId') AS channelId,
      json_extract(d.value,'$.status') AS status,json_extract(a.value,'$.at') AS lastAttemptAt,
      json_extract(d.value,'$.lastError') AS lastError
    FROM records d
    LEFT JOIN records a ON a.collection='deliveryAttempts'
      AND a.id=d.id || ':attempt:' || json_extract(d.value,'$.attempts')
      AND json_extract(d.value,'$.status') IN ('failed','unknown')
    WHERE d.collection='deliveries' AND json_extract(d.value,'$.eventId') IN (${events.map(() => '?').join(',')})
    ORDER BY d.id`
  ).all(...events.map(event => event.id)).map(row => {
    const failureHttpStatus = row.status==='failed' && typeof row.lastError==='string'
      ? /\bHTTP ([45]\d{2})\b/.exec(row.lastError)?.[1] : undefined;
    return {id:String(row.id),eventId:String(row.eventId),channelId:String(row.channelId),status:row.status as DeliverySummary['status'],
      ...(typeof row.lastAttemptAt==='string' && {lastAttemptAt:row.lastAttemptAt}), ...(failureHttpStatus && {failureHttpStatus})};
  }) : [];
  return { events, deliveries, nextCursor, views:events.map(event=>eventView(store,event.id)) };
}
