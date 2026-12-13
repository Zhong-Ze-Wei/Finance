import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChannelTestRecord } from '../shared/contracts.ts';
import { latestChannelReceipt } from '../web/channel-test.ts';

function receipt(id: string, occurredAt: string, status: NonNullable<ChannelTestRecord['delivery']>['status'], attempts = 1): ChannelTestRecord {
  return {
    event: { id, occurredAt, kind: 'test', title: '通知连接测试', body: '', channelIds: ['mail'], evidence: { channelVersion: 2 } },
    delivery: { id: `${id}:mail`, status, attempts },
  };
}

test('a newer successful response stays visible while the dashboard still reports the same test as sending', () => {
  const sent = receipt('same', '2026-11-18T11:00:00Z', 'accepted');
  const loading = receipt('same', sent.event.occurredAt, 'sending');
  assert.deepEqual(latestChannelReceipt(2, loading, { version: 2, ...sent }), sent);
  assert.deepEqual(latestChannelReceipt(2, sent, { version: 2, ...loading }), sent);
});

test('a later dashboard attempt or event wins and a request failure preserves the prior receipt', () => {
  const first = receipt('first', '2026-11-18T11:00:00Z', 'failed');
  const retried = receipt('first', first.event.occurredAt, 'accepted', 2);
  const later = receipt('later', '2026-11-18T11:10:00Z', 'sending');
  assert.deepEqual(latestChannelReceipt(2, retried, { version: 2, ...first }), retried);
  assert.deepEqual(latestChannelReceipt(2, later, { version: 2, ...retried }), later);
  assert.deepEqual(latestChannelReceipt(2, retried, { version: 2, error: '超时' }), retried);
  assert.deepEqual(latestChannelReceipt(3, later, { version: 2, ...retried }), later);
});
