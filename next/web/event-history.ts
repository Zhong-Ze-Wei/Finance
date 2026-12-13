import type { EventPage, EventRecord } from '../shared/contracts.ts';
import { api } from './api.ts';

export interface EventQuery { kind: 'all' | 'activity' | EventRecord['kind']; issues: boolean; cursor: string | null; view?: 'all'|'inbox'|'unread'|'archived'; channelId?: string; }
export interface EventHistory extends EventPage { key: string; loaded: boolean; loading: boolean; error: string | null; }
export const eventQueryKey = (query: EventQuery) => JSON.stringify([query.kind, query.issues, query.cursor, query.view??'all',query.channelId??null]);
export const emptyEventHistory = (): EventHistory => ({ key: '', loaded: false, loading: false, error: null, events: [], deliveries: [], nextCursor: null });
type Reader = (path: string, options: RequestInit) => Promise<EventPage>;

/** A filter/page change cannot be overwritten by an older request. */
export class EventHistoryReader {
  private state = emptyEventHistory();
  private controller: AbortController | null = null;
  private generation = 0;
  private changed: (state: EventHistory) => void;
  private read: Reader;
  constructor(changed: (state: EventHistory) => void, read: Reader = api) { this.changed = changed; this.read = read; }
  async load(query: EventQuery) {
    this.cancel();
    const controller = new AbortController(), generation = this.generation, key = eventQueryKey(query);
    this.controller = controller;
    this.state = { ...(this.state.key === key ? this.state : emptyEventHistory()), key, loading: true, error: null };
    this.changed(this.state);
    const params = new URLSearchParams({ limit: '20', kind: query.kind, delivery: query.issues ? 'issues' : 'all' });
    if(query.view)params.set('view',query.view);
    if(query.channelId)params.set('channelId',query.channelId);
    if (query.cursor) params.set('cursor', query.cursor);
    try {
      const page = await this.read(`/events?${params}`, { signal: controller.signal });
      if (controller.signal.aborted || generation !== this.generation) return;
      this.state = { ...page, key, loaded: true, loading: false, error: null };
      this.changed(this.state);
    } catch (error) {
      if (controller.signal.aborted || generation !== this.generation) return;
      this.state = { ...this.state, loading: false, error: error instanceof Error ? error.message : '无法读取记录。' };
      this.changed(this.state);
    }
  }
  cancel() { this.generation++; this.controller?.abort(); this.controller = null; }
}
