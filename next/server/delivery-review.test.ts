import test from 'node:test';
import assert from 'node:assert/strict';
import type { Channel, ChannelTestRecord, Delivery } from '../shared/contracts.ts';
import { acceptedTestAfter, retryReviewMatches } from '../web/delivery-review.ts';

const channel: Channel = {id:'mail',name:'通知邮件',kind:'email',enabled:true,version:2,config:{}};
const previous = '2026-11-16T00:00:00.000Z', checked = '2026-11-18T00:00:00.000Z';
const testRecord: ChannelTestRecord = {
  event:{id:'check',kind:'test',title:'测试',body:'回归测试',channelIds:['mail'],occurredAt:checked,evidence:{channelVersion:2}},
  delivery:{id:'check:mail',status:'accepted',attempts:1},
};
test('only a later accepted test of the current enabled channel can accompany an older failure', ()=>{
  assert.equal(acceptedTestAfter(channel,testRecord,previous),checked);
  assert.equal(acceptedTestAfter(channel,testRecord,checked),null);
  assert.equal(acceptedTestAfter(channel,testRecord,undefined),null);
  assert.equal(acceptedTestAfter(channel,testRecord,'2026-11-19T00:00:00.000Z'),null);
  assert.equal(acceptedTestAfter({...channel,enabled:false},testRecord,previous),null);
  assert.equal(acceptedTestAfter({...channel,version:3},testRecord,previous),null);
  assert.equal(acceptedTestAfter(channel,{...testRecord,delivery:{...testRecord.delivery!,status:'preview'}},previous),null);
});
test('retry review becomes stale after a new attempt or channel edit', ()=>{
  const delivery: Delivery = {id:'failed:mail',eventId:'failed',channelId:'mail',status:'failed',attempts:1,nextAttemptAt:previous};
  const review = {id:delivery.id,channelVersion:channel.version,status:delivery.status,attempts:delivery.attempts};
  assert.ok(retryReviewMatches(review,delivery,channel));
  assert.equal(retryReviewMatches(review,{...delivery,attempts:2},channel),false);
  assert.equal(retryReviewMatches(review,{...delivery,status:'unknown'},channel),false);
  assert.equal(retryReviewMatches(review,delivery,{...channel,version:3}),false);
});
