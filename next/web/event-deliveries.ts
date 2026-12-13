import type { Delivery } from '../shared/contracts.ts';
import { api } from './api.ts';

type DeliveryAttempt = Pick<Delivery, 'id' | 'status' | 'attempts' | 'lastError'> & { deliveryId: string; at: string };

export interface DeliveryHistory {
  eventId: string | null;
  deliveries: Delivery[] | null;
  attempts: DeliveryAttempt[];
  loading: boolean;
  error: string | null;
}
export const emptyDeliveryHistory = (): DeliveryHistory => ({ eventId: null, deliveries: null, attempts: [], loading: false, error: null });
export function eventDeliveryRevision(deliveries: Delivery[], eventId: string): string {
  return JSON.stringify(deliveries.filter(item => item.eventId === eventId)
    .map(({ id, status, attempts, lastError }) => [id, status, attempts, lastError]));
}

type Reader = (path: string, options: RequestInit) => Promise<{ deliveries: Delivery[]; attempts?: DeliveryAttempt[] }>;

/** Event detail has its own complete history; dashboard deliveries are only a recent window. */
export class EventDeliveryHistory {
  private state = emptyDeliveryHistory();
  private controller: AbortController | null = null;
  private generation = 0;
  private changed: (state: DeliveryHistory) => void;
  private read: Reader;
  constructor(changed: (state: DeliveryHistory) => void, read: Reader = api) {
    this.changed = changed;
    this.read = read;
  }
  async load(eventId: string) {
    this.cancel();
    const controller = new AbortController(), generation = this.generation;
    this.controller = controller;
    this.state = { ...(this.state.eventId === eventId ? this.state : emptyDeliveryHistory()), eventId, loading: true, error: null };
    this.changed(this.state);
    try {
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(12_000)]);
      const response = await this.read(`/events/${encodeURIComponent(eventId)}/deliveries`, { signal });
      if (controller.signal.aborted || generation !== this.generation) return;
      this.state = { eventId, deliveries: response.deliveries, attempts: response.attempts ?? [], loading: false, error: null };
      this.changed(this.state);
    } catch (error) {
      if (controller.signal.aborted || generation !== this.generation) return;
      const message = error instanceof Error ? error.name==='TimeoutError'?'投递记录读取超时。':error.message : '无法读取投递记录。';
      this.state = { ...this.state, loading: false, error: message };
      this.changed(this.state);
    }
  }
  applyRetryResult(delivery: Delivery) {
    if (this.state.eventId !== delivery.eventId || !this.state.deliveries?.some(item => item.id === delivery.id)) return;
    this.cancel();
    this.state = {
      ...this.state,
      deliveries: this.state.deliveries.map(item => item.id === delivery.id ? delivery : item),
      loading: false,
      error: null,
    };
    this.changed(this.state);
  }
  cancel() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }
}
