import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bar } from '../shared/contracts.ts';
import { CATALOGUE } from './market.ts';
import { newsPriceWindow, savedNewsPriceContext } from './news-price-context.ts';

const bar = (sessionDate: string, time: string, close = '20'): Bar => ({sessionDate,time,open:'20',high:'24',low:'19',close});
const friday = bar('2026-11-13','2026-11-13T07:00:00Z');
const monday = bar('2026-11-16','2026-11-16T07:00:00Z','22');
const tuesday = bar('2026-11-17','2026-11-17T07:00:00Z','21');
const observedAt = new Date('2026-11-17T08:00:00Z');

test('daily news context follows actual closes across mainland hours and weekends',()=>{
  const cases = [
    ['2026-11-13T15:00:00+08:00',friday,monday],
    ['2026-11-14T11:00:00+08:00',friday,monday],
    ['2026-11-16T14:59:59+08:00',friday,monday],
    ['2026-11-16T15:00:01+08:00',monday,tuesday],
  ] as const;
  for (const [publishedAt,before,after] of cases) {
    const window = newsPriceWindow([friday,monday,tuesday],publishedAt,observedAt);
    assert.equal(window.status,'available');
    assert.equal(window.before,before);
    assert.equal(window.after,after);
  }
});

test('crypto context uses UTC closing time and retains the separate trading-day label',()=>{
  const bars = Array.from({length:18},(_,i)=>bar(
    new Date(Date.UTC(2026,10,i+1)).toISOString().slice(0,10), new Date(Date.UTC(2026,10,i+2)).toISOString(), String(20+i)
  ));
  const context = savedNewsPriceContext(CATALOGUE[3],bars,'2026-11-11T00:30:00+08:00',observedAt);
  assert.equal(context.status,'available');
  assert.equal(context.source,'OKX');
  assert.equal(context.comparison.closeAtOrBefore.session,'2026-11-09');
  assert.equal(context.comparison.closeAfter?.session,'2026-11-10');
  assert.equal(context.candles.length,10,'up to five bars on each side');
  assert.ok(context.candles.every(row=>Date.parse(row[0]) <= observedAt.getTime()));
});

test('news context reports missing publication, missing history and no subsequent close distinctly',()=>{
  assert.deepEqual(newsPriceWindow([friday,monday],null,observedAt),{status:'missing-publication'});
  assert.deepEqual(newsPriceWindow([friday,monday],'invalid',observedAt),{status:'missing-publication'});
  assert.deepEqual(newsPriceWindow([friday,monday],'2027-01-01T00:00:00Z',observedAt),{status:'missing-publication'});
  assert.deepEqual(newsPriceWindow([friday],'2026-11-13T06:59:59Z',observedAt),{status:'before-history',earliest:'2026-11-13'});
  assert.deepEqual(newsPriceWindow([friday],'2026-11-13T06:59:59Z',new Date('2026-11-13T06:59:59Z')),{status:'no-history'});
  const afterMonday = savedNewsPriceContext(CATALOGUE[0],[friday,monday,tuesday],'2026-11-16T07:30:00Z',new Date('2026-11-16T08:30:00Z'));
  assert.equal(afterMonday.status,'available');
  assert.equal(afterMonday.comparison.closeAtOrBefore.session,'2026-11-16');
  assert.equal(afterMonday.comparison.closeAfter,null);
  assert.equal(afterMonday.candles.length,2,'only daily closes ready at observation time are included');
});
