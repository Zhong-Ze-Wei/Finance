import assert from 'node:assert/strict';
import test from 'node:test';
import { changedLiveFingerprints, liveFingerprints } from '../scripts/live-baseline.ts';
import { createPosition, validateRule } from './domain.ts';
import { CATALOGUE } from './market.ts';
import { validateChannel } from './notifications.ts';

test('release fingerprints ignore collection order and delivery counts but detect changes to saved rules and board order', () => {
  const instruments = CATALOGUE.slice(0, 2);
  const positions = instruments.map(instrument => createPosition({ holdingEnabled:false }, instrument.id));
  const rules = [validateRule({ positionId:positions[0].id, metric:'price', threshold:'100' })];
  const channel = validateChannel({ kind:'email', name:'Fixture', config:{preview:true} });
  const board = { version:1, order:positions.map(position => position.id), hiddenIds:[] };
  const data = { instruments, positions, rules, board, channels:[channel] };
  const baseline = { fingerprints:liveFingerprints(data) };
  const reordered = { ...data, positions:[...positions].reverse(), channels:[{...channel,deliveryIssues:3}] };
  assert.deepEqual(changedLiveFingerprints(liveFingerprints(reordered), baseline), []);
  const changed = { ...data, board:{...board,order:[...board.order].reverse()}, rules:[{...rules[0],threshold:'101'}] };
  assert.deepEqual(changedLiveFingerprints(liveFingerprints(changed), baseline), ['board','rules']);
  assert.throws(() => changedLiveFingerprints(baseline.fingerprints, { fingerprints:{board:'bad'} }), /Invalid production fingerprints/);
});
