import { createHash } from 'node:crypto';
import type { Instrument, NewsEvent, NewsItem } from '../shared/contracts.ts';
import { newsMatcher, newsTime, newsImportance, type NewsQueryOptions } from '../shared/news-query.ts';
import { storedArticleMatchesInstrument } from '../shared/news-relevance.ts';
import { AppError } from './domain.ts';
import type { Store } from './store.ts';
import { topicsForScope } from './news-topics.ts';

/** Filter the full archive in SQLite; only one bounded page enters application memory.
 * A cursor excludes later inserts, but analyses updated between pages are live data. */
export function newsArchivePage(store: Store, query: Record<string, unknown>, timezone: string, includeEvents = true) {
  function string(key: string, fallback = '', max = 200) {
    const value = query[key] ?? fallback;
    if (typeof value !== 'string' || value.length > max) throw new AppError(`新闻参数 ${key} 无效`);
    return value;
  }
  function choice<T extends string>(key: string, values: readonly T[], fallback: T): T {
    const value = string(key, fallback);
    if (!values.includes(value as T)) throw new AppError(`新闻参数 ${key} 无效`);
    return value as T;
  }
  const instrumentId=string('instrumentId'), topicId=string('topicId');
  if(Boolean(instrumentId)===Boolean(topicId))throw new AppError('请选择一个标的或主题范围。');
  const instrument=instrumentId?store.get<Instrument>('instruments',instrumentId):undefined;
  if(instrumentId&&!instrument)throw new AppError('标的不存在',404);
  const topicIds=topicId?topicsForScope(store,topicId).map(topic=>topic.id).sort():undefined;
  const options: NewsQueryOptions = {
    ...(instrumentId?{instrumentId}:{topicIds}), search: string('search').trim(), timezone,
    sentiment: choice('sentiment', ['all','bullish','bearish','neutral'], 'all'),
    impact: choice('impact', ['all','strong','unreviewed'], 'all'),
    sort: choice('sort', ['newest','oldest','importance'], 'newest'),
    fromDate: string('fromDate'), toDate: string('toDate'),
  };
  for (const day of [options.fromDate, options.toDate]) {
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day)) throw new AppError('新闻日期无效');
  }
  if (options.fromDate && options.toDate && options.fromDate > options.toDate) throw new AppError('起始日期不能晚于结束日期');
  const limit = Number(string('limit', '40'));
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new AppError('新闻每页条数须为1至100的整数');
  const identity = createHash('sha256').update(JSON.stringify(topicId?{...options,topicId}:options)).digest('hex');
  let snapshot = Number(store.db.prepare("SELECT coalesce(max(rowid),0) AS n FROM records WHERE collection='newsItems'").get()!.n);
  let cursor: { rank: number; time: number; id: string } | null = null;
  if (query.cursor !== undefined) {
    try {
      const raw = string('cursor', '', 2000);
      if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
      const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString());
      if (decoded.v !== 1 || decoded.identity !== identity || !Number.isSafeInteger(decoded.snapshot) || decoded.snapshot < 0 || !Number.isFinite(decoded.rank) || !Number.isFinite(decoded.time) || typeof decoded.id !== 'string' || !decoded.id || decoded.id.length > 500) throw new Error();
      snapshot = decoded.snapshot; cursor = decoded;
    } catch { throw new AppError('新闻翻页位置无效或筛选已改变，请重新查询', 400, 'INVALID_CURSOR'); }
  }
  const matches = newsMatcher(options);
  store.db.function('news_archive_match', {deterministic:true}, value => {
    const item = JSON.parse(String(value)) as NewsItem;
    return Number(matches(item) && (!instrument || storedArticleMatchesInstrument(item,instrument)));
  });
  store.db.function('news_archive_time', {deterministic:true}, value => newsTime(JSON.parse(String(value))));
  store.db.function('news_archive_rank', {deterministic:true}, value => {
    const item = JSON.parse(String(value)) as NewsItem;
    return options.sort === 'importance' ? newsImportance(item) : newsTime(item) * (options.sort === 'oldest' ? -1 : 1);
  });
  const after = cursor ? 'WHERE (rank < ? OR (rank = ? AND time < ?) OR (rank = ? AND time = ? AND id > ?))' : '';
  const values=topicIds??[instrumentId];
  const scope=topicId?'$.topicIds':'$.instrumentIds';
  const selected=values.map(()=>'?').join(',')||'NULL';
  const parameters = [snapshot,scope,...values,...(cursor?[cursor.rank,cursor.rank,cursor.time,cursor.rank,cursor.time,cursor.id]:[]),limit+1];
  const rows = store.db.prepare(`WITH candidates AS (
    SELECT id,value,news_archive_time(value) AS time,news_archive_rank(value) AS rank FROM records
    WHERE collection='newsItems' AND rowid<=? AND EXISTS (SELECT 1 FROM json_each(records.value,?) WHERE json_each.value IN (${selected})) AND news_archive_match(value)=1
  ) SELECT * FROM candidates ${after} ORDER BY rank DESC,time DESC,id ASC LIMIT ?`).all(...parameters);
  const page = rows.slice(0,limit), items = page.map(row => JSON.parse(String(row.value)) as NewsItem);
  const events = includeEvents ? [...new Set(items.map(item => item.eventId).filter((id): id is string => Boolean(id)))].map(id => store.get<NewsEvent>('newsEvents',id)).filter((event): event is NewsEvent => Boolean(event)) : [];
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify({v:1,identity,snapshot,rank:Number(last.rank),time:Number(last.time),id:last.id})).toString('base64url') : null;
  return {items, events, nextCursor};
}
