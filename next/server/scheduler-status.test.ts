import assert from 'node:assert/strict';
import test from 'node:test';
import { monitoringHealth, schedulerStatus } from '../web/scheduler-status.ts';
import { ruleStatus } from '../web/rule-status.ts';

test('the dashboard distinguishes a completed, delayed, failed or missing scheduler tick', () => {
  const scheduler = { lastTickAt: '2026-11-17T00:00:00Z' };
  const start = Date.parse(scheduler.lastTickAt);
  assert.equal(schedulerStatus(undefined, start), '尚无调度记录');
  assert.equal(schedulerStatus(scheduler, start + 119_999), '最近调度已完成');
  assert.equal(schedulerStatus(scheduler, start + 120_001), '超过 2 分钟未完成调度');
  assert.equal(schedulerStatus({ ...scheduler, error: 'fixture' }, start), '最近一次调度出错');
});

test('homepage distinguishes browser disconnection, scheduler stall, overdue quote poll and healthy recovery', () => {
  const observedAt = '2026-11-18T04:40:00Z';
  const base = {observedAt,scheduler:{lastTickAt:'2026-11-18T04:39:58Z'},lastPoll:{at:'2026-11-18T04:35:00Z'}};
  assert.equal(monitoringHealth(base,300,true),null);
  assert.equal(monitoringHealth(base,300,true,true)?.kind,'connection');
  const stalled={...base,scheduler:{lastTickAt:'2026-11-18T04:37:58Z'}};
  assert.equal(monitoringHealth(stalled,300,true)?.kind,'scheduler');
  assert.equal(monitoringHealth({...base,scheduler:{...base.scheduler,error:'failure'}},300,true)?.kind,'scheduler');
  const delayed={...base,lastPoll:{at:'2026-11-18T04:32:59Z'}};
  assert.equal(monitoringHealth(delayed,300,true)?.kind,'poll');
  assert.equal(monitoringHealth(delayed,300,false),null);
  assert.equal(monitoringHealth({...base,lastPoll:null},300,true)?.kind,'initial');
  assert.equal(monitoringHealth({...base,scheduler:{lastTickAt:'2026-11-18T04:42:00Z'}},300,true)?.kind,'initial');
  const enabled={enabled:true,mode:'cross' as const};
  assert.equal(ruleStatus(enabled,undefined,undefined,'fresh',{monitoringUnverified:true}).kind,'unverified');
  assert.equal(ruleStatus({...enabled,enabled:false},undefined,undefined,'fresh',{monitoringUnverified:true}).kind,'paused');
});
