import type { Channel, ChannelTestRecord, Delivery } from '../shared/contracts.ts';

export type DeliveryRetryReview = Pick<Delivery,'id'|'status'|'attempts'> & {channelVersion:number};

export function acceptedTestAfter(channel: Channel | undefined, test: ChannelTestRecord | undefined, after: string | undefined) {
  if (!after || !channel?.enabled || !test || test.event.evidence.channelVersion!==channel.version || test.delivery?.status!=='accepted') return null;
  return Date.parse(test.event.occurredAt)>Date.parse(after) ? test.event.occurredAt : null;
}

export function retryReviewMatches(review: DeliveryRetryReview, delivery: Delivery, channel: Channel) {
  return review.id===delivery.id && review.channelVersion===channel.version && review.status===delivery.status && review.attempts===delivery.attempts;
}
