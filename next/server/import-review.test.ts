import test from 'node:test';
import assert from 'node:assert/strict';
import type {Dashboard} from '../shared/contracts.ts';
import {valueFund} from '../shared/fund.ts';
import {editingFund,historyKey,prepareReview} from '../web/import-review.ts';

const code='000123',account='示例账户',name='示例基金';
const old={day:'2026-01-12',value:'1.2000',change:null};
const latest={day:'2026-11-19',value:'1.3000',change:null};
const prices=new Map([[code,{id:code,name,rows:[latest],checkedAt:'2026-11-19'}]]);
const original=valueFund({id:'a',code,account,name,anchor:old,units:'100',version:2,updatedAt:old.day,totalCost:'110'});
const base={positions:[],fundHoldings:[original]} as unknown as Dashboard;

test('核实实际份额使用新净值日，金额模式保留明确的日期并核对历史价格',()=>{
  const entry=editingFund(original);
  assert.equal(entry.day,undefined);
  const updated=prepareReview([entry],prices,base,account).balances[0];
  assert.equal(updated.day,latest.day);
  assert.deepEqual(updated.replace,{id:original.id,version:2});
  const amount=editingFund({...original,amount:'120'});
  assert.equal(amount.day,old.day);
  assert.equal(prepareReview([amount],prices,base,account).invalid,1);
  const history=new Map([[historyKey(code,old.day),old]]);
  assert.equal(prepareReview([amount],prices,base,account,history).balances[0].nav,old.value);
  assert.equal(prepareReview([amount],prices,base,'另一个账户',history).balances[0].replace,undefined);
});
