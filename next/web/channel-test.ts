import type { ChannelTestRecord } from '../shared/contracts.ts';

export type ChannelTest = { version: number; error?: string; reused?: boolean } & Partial<ChannelTestRecord>;

export function latestChannelReceipt(version: number, saved?: ChannelTestRecord, local?: ChannelTest) {
  const active = local?.version === version ? local : undefined;
  if (!active?.event) return saved;
  const receipt = { event: active.event, delivery: active.delivery };
  if (!saved) return receipt;
  if (saved.event.id !== receipt.event.id) return saved.event.occurredAt >= receipt.event.occurredAt ? saved : receipt;

  const savedDelivery = saved.delivery;
  const received = receipt.delivery;
  if (!received) return saved;
  if (!savedDelivery) return receipt;
  if (savedDelivery.attempts !== received.attempts) return savedDelivery.attempts > received.attempts ? saved : receipt;
  const inProgress = (status: NonNullable<ChannelTestRecord['delivery']>['status']) => status === 'pending' || status === 'sending';
  return inProgress(savedDelivery.status) && !inProgress(received.status) ? receipt : saved;
}
