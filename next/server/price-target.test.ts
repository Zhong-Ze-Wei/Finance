import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingPriceRules, priceAlertFromClose, priceConditionMatched, priceTargetDistance, targetPlacement } from '../web/price-target.ts';
import type { Rule } from '../shared/contracts.ts';

test('draft price condition uses inclusive exact decimal comparisons and excludes unsupported inputs', () => {
  const condition = { metric: 'price' as const, operator: 'above' as const, threshold: '0.100000000000000001' };
  assert.equal(priceConditionMatched('0.1', condition), false);
  assert.equal(priceConditionMatched(condition.threshold, condition), true);
  assert.equal(priceConditionMatched('0.1', {...condition,operator:'below'}), true);
  assert.equal(priceConditionMatched('0.1', {...condition,threshold:'0'}), true);
  for (const price of [undefined,'',' ','0','-1','NaN','Infinity']) assert.equal(priceConditionMatched(price,condition),null);
  for (const threshold of ['',' ','-1','NaN','Infinity','oops']) assert.equal(priceConditionMatched('0.1',{...condition,threshold}),null);
  assert.equal(priceConditionMatched('0.1',{...condition,metric:'rsi'}),null);
});

test('a selected close creates an exact threshold and only a fresh quote suggests direction', () => {
  const close = '0.100000000000000001', price = '0.1';
  assert.deepEqual(priceAlertFromClose(close,{price,quality:'fresh'}),{threshold:close,operator:'above'});
  assert.deepEqual(priceAlertFromClose(close,{price,quality:'stale'}),{threshold:close,operator:'below'});
  assert.deepEqual(priceAlertFromClose('2e-8',{price:'unavailable',quality:'fresh'}),{threshold:'0.00000002',operator:'below'});
  assert.deepEqual(priceAlertFromClose(close,{price:close,quality:'fresh'}),{threshold:close,operator:'below'});
  for (const invalid of ['NaN','Infinity',' ','-1','0','1e31','1e-19']) assert.equal(priceAlertFromClose(invalid),null);
});

test('chart drafts match exact price and direction on the same asset, including stopped rules', () => {
  const condition = {positionId:'btc', metric:'price', operator:'below', threshold:'0.1'} as const;
  const live: Rule = {...condition,id:'live',name:'BTC',mode:'cross',initialTrigger:false,cooldownMinutes:240,
    enabled:true,channelIds:[],version:1,createdAt:'2026-11-19T00:00:00Z'};
  const paused: Rule = {...live,id:'paused',threshold:'0.1000',enabled:false};
  const candidates: Rule[] = [live, paused,{...live,positionId:'eth'}, {...live,operator:'above'},
    {...live,metric:'profit'}, {...live,threshold:'0.100000000000000001'}, {...live,threshold:'invalid'}];
  assert.deepEqual(matchingPriceRules(candidates, condition),[live,paused]);
  assert.deepEqual(matchingPriceRules(candidates,{...condition,threshold:'1e-1'}),[live,paused]);
  assert.deepEqual(matchingPriceRules(candidates,{...condition,threshold:''}),[]);
  assert.deepEqual(matchingPriceRules(candidates,{...condition,metric:'profit'}),[]);
});

test('target distance is exact, directional and does not claim rule execution', () => {
  assert.equal(priceTargetDistance('0.1', '0.11'), '目标高于现价 10.00%');
  assert.equal(priceTargetDistance('100', '90'), '目标低于现价 10.00%');
  assert.equal(priceTargetDistance('100', '100'), '与目标价相同');
  assert.equal(priceTargetDistance('100', '100.0001'), '目标高于现价 <0.01%');
  assert.equal(priceTargetDistance('100', '90', '最近保存报价'), '目标低于最近保存报价 10.00%');
  assert.equal(priceTargetDistance('100', '100', '最近保存报价'), '最近保存报价与目标价相同');
  for (const value of [undefined, '', ' ', 'NaN', 'Infinity', '0', '-1']) assert.equal(priceTargetDistance(value, '10'), null);
  assert.equal(priceTargetDistance('100', 'bad'), null);
});
test('off-chart targets clamp only their marker, not the target or chart scale', () => {
  assert.deepEqual(targetPlacement(110, 90, 100), { value: 100, outside: 'above' });
  assert.deepEqual(targetPlacement(80, 90, 100), { value: 90, outside: 'below' });
  assert.deepEqual(targetPlacement(95, 90, 100), { value: 95, outside: null });
  assert.deepEqual(targetPlacement(100, 90, 100), { value: 100, outside: null });
  assert.equal(targetPlacement(Infinity, 90, 100), null);
  assert.equal(targetPlacement(100, 100, 100), null);
});
