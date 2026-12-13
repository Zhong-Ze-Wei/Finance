import test from 'node:test';
import assert from 'node:assert/strict';
import {fullReplayWindow,recentReplayWindow,replayWindowData} from '../web/replay-window.ts';

test('replay dates use market sessions and slice both timeline and signals without changing prior history',()=>{
  const points=[
    {time:'2026-11-02T00:00:00Z',sessionDate:'2026-11-01',value:'12'},
    {time:'2026-11-03T00:00:00Z',sessionDate:'2026-11-02',value:'13'},
    {time:'2026-11-04T00:00:00Z',value:'14'},
  ];
  const events=[{time:points[0].time},{time:points[1].time}];
  const eventTime=(event:typeof events[number])=>event.time;
  const filtered=replayWindowData(points,events,eventTime,{from:'2026-11-02',to:'2026-11-02'});
  assert.deepEqual(filtered,{valid:true,points:[points[1]],events:[events[1]]});
  assert.equal(replayWindowData(points,events,eventTime,{from:'2026-11-04',to:'2026-11-03'}).valid,false);
  assert.equal(replayWindowData(points,events,eventTime,{from:'2026-11-04',to:''}).events.length,0);
  assert.equal(replayWindowData(points,events,eventTime,fullReplayWindow).points,points);
  assert.deepEqual(recentReplayWindow('2026-11-18',30),{from:'2026-10-20',to:'2026-11-18'});
});
