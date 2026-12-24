import test from 'node:test';
import assert from 'node:assert/strict';
import {valueFund} from '../shared/fund.ts';
import { fundTrend, holdingLines, movements, portfolio, quoteDay } from '../web/portfolio.ts';
import { createPosition, positionView } from './domain.ts';
import { CATALOGUE } from './market.ts';

function held(index:number,account='A',cost=true,quoted=true,direction='long') {
  const asset=CATALOGUE[index];
  return positionView(createPosition({account,quantity:'0.24',averageCostKnown:cost,
    ...(cost && {averageCost:'1.2'}),direction},asset.id),asset,quoted?{
    instrumentId:asset.id,currency:asset.currency,asOf:'',receivedAt:'',price:'2',quality:'fresh',source:'fixture',
  }:null);
}
test('按原币与组合看持仓，隐藏的卡片仍计入，不计入关注或清仓记录',()=>{
  const data=[held(0),held(1,'B'),held(3),{...held(2),holdingEnabled:false},{...held(0),quantity:'0'}];
  const all=portfolio(data,'','');
  assert.equal(all.rows.length,2);
  assert.equal(all.held.length,3);
  assert.equal(all.watching.length,1);
  assert.equal(all.marketValue,'0.96');
  assert.equal(all.cost,'0.576');
  assert.equal(all.profit,'0.384');
  assert.equal(all.allocations[0].percent,50);
  assert.equal(portfolio(data,'','USDT').marketValue,'0.48');
  assert.equal(portfolio(data,'B','USDT').currency,'CNY');
  assert.equal(portfolio(data,'B','').marketValue,'0.48');
  assert.equal(portfolio([],'','').marketValue,null);
});
test('无报价不展示完整市值，无成本不推断盈亏，空头沿用单项损益',()=>{
  const partial=portfolio([held(0),held(1,'A',true,false)],'','');
  assert.equal(partial.marketValue,null);
  assert.equal(partial.profit,null);
  assert.equal(partial.allocations[0].percent,null);
  const pending=portfolio([held(0),held(1,'A',false)],'','');
  assert.equal(pending.marketValue,'0.96');
  assert.equal(pending.profit,null);
  assert.equal(pending.cost,null);
  assert.equal(pending.missingCost.length,1);
  assert.equal(portfolio([held(0),held(1,'A',true,true,'short')],'','').profit,'0');
});
test('按净值日期与市场分开回看当前持仓，阈值按单笔涨跌绝对值比较',()=>{
  function fund(code:string,day:string,current:string,change:string) {
    const anchor={day,value:current,change};
    return valueFund({id:code,name:'示例基金',account:'A',code,anchor,units:'100',version:1,updatedAt:day},
      {id:code,rows:[anchor,{day:'2026-11-15',value:'1',change:null}],checkedAt:day});
  }
  const one=fund('000001','2026-11-18','0.97','-3'),two=fund('000002','2026-11-18','1.02','2');
  const other=fund('000003','2026-11-17','1.01','1');
  const pending={...other,id:'pending',failedAt:'2026-11-19'};
  const data=portfolio([],'','',[one,two,other,pending]);
  const view=movements(data.rows,2);
  assert.deepEqual(view.groups.map(g=>[g.day,g.total,g.items.length]),[['2026-11-18','-1',2],['2026-11-17','1',1]]);
  assert.deepEqual(view.alerts.map(m=>m.value),['-3','2']);
  assert.equal(view.unavailable,1);
  assert.equal(movements(data.rows,0).alerts.length,0);
  assert.equal(movements(data.rows,3).alerts.length,1);
});
test('回看价格影响处理多空方向、不完整报价和币种，按总成本求持仓收益率',()=>{
  const long=held(0),short=held(1,'B',true,true,'short'),other=held(3);
  for(const row of [long,short,other])Object.assign(row.quote!,{changePercent:'-20',asOf:'2026-11-18T05:00:00.000Z'});
  const missing=held(2);
  const data=portfolio([other,long,short,missing],'','');
  assert.equal(data.currency,'CNY');
  assert.equal(data.returnRate,'22.22');
  const view=movements(data.rows,1);
  assert.equal(view.unavailable,1);
  assert.equal(view.groups[0].total,'0');
  assert.deepEqual(view.alerts.map(m=>m.value),['-0.12','0.12']);
});

test('正常休市可回看前收，全部账户提醒跨筛选与币种且不混加',()=>{
  const local=held(0),other=held(3,'B');
  for(const row of [local,other])Object.assign(row.quote!,{asOf:'2026-11-18T08:00:00Z',changePercent:'-20'});
  local.quote!.quality='stale';
  const view=portfolio([local,other],'A','CNY');
  assert.equal(movements(view.rows,2).alerts.length,0);
  const paused=movements(view.available,2,()=>true);
  assert.equal(paused.alerts.length,2);
  assert.deepEqual(paused.groups.map(g=>[g.currency,g.total]),[['CNY','-0.12'],['USDT','-0.12']]);
  assert.deepEqual(movements(view.available,2,row=>row.account!=='A').alerts.map(a=>a.row.account),['B']);
});

test('明细排序按有符号金额比较，成本未知和无报价都排在最后',()=>{
  const gain={...held(0),profit:'9.19',marketValue:'200.01'};
  const loss={...held(1),profit:'-11.17',marketValue:'200.02'};
  const unknown=held(2,'B',false,false);
  const {allocations}=portfolio([unknown,gain,loss],'','');
  assert.deepEqual(holdingLines(allocations,[],'profit',true).map(l=>l.row),[gain,loss,unknown]);
  assert.deepEqual(holdingLines(allocations,[],'profit',false).map(l=>l.row),[loss,gain,unknown]);
  assert.deepEqual(holdingLines(allocations,[],'marketValue',true).map(l=>l.row),[loss,gain,unknown]);
});

test('每笔基金的收益率以自身成本为分母，变动与对应净值日的汇总一致',()=>{
  const nav={day:'2026-11-16',value:'1.2',change:null};
  const rows=[nav,{...nav,day:'2026-11-15',value:'1.1'},{...nav,day:'2026-11-14',value:'1'}];
  const fund=valueFund({id:'a',account:'A',code:'000001',name:'示例',units:'100',anchor:nav,totalCost:'150',
    version:1,updatedAt:nav.day},{id:'000001',checkedAt:nav.day,rows});
  const data=portfolio([],'','',[fund,{...fund,id:'b',totalCost:'0',profit:'120',failedAt:nav.day},
    {...fund,id:'c',totalCost:undefined,profit:null,needsReview:true}]);
  const {groups}=movements(data.rows,2);
  const lines=holdingLines(data.allocations,groups,'impact',false);
  assert.deepEqual(lines.map(l=>l.row.profitPercent),['-20',null,null]);
  assert.equal(holdingLines(data.allocations,groups,'profitPercent',true)[0].row.id,'a');
  assert.equal(holdingLines(data.allocations,groups,'profit',true)[0].row.id,'b');
  assert.deepEqual(lines.map(l=>l.move?.value),['10',undefined,undefined]);
  assert.equal(lines[0].move?.day,nav.day);
  assert.equal(lines[0].move?.value,groups[0].total);
  assert.deepEqual(fundTrend(fund),{from:'2026-11-14',to:nav.day,values:['1','1.1','1.2']});
  assert.deepEqual(fundTrend({...fund,recent:[nav,{...rows[1],event:true},rows[2]]})?.values,['1.1','1.2']);
  assert.equal(fundTrend({...fund,needsReview:true}),undefined);
  assert.equal(fundTrend({...fund,recent:[nav]}),undefined);
  assert.equal(fundTrend({...fund,recent:rows.slice(1)}),undefined);
});

test('变动按持仓方向排序，涨跌幅按行情排序，日期采用交易地时区',()=>{
  const long=held(0),short=held(1,'B',true,true,'short'),missing=held(2);
  const asOf='2026-11-18T02:30:00Z';
  Object.assign(long.quote!,{asOf,changePercent:'-2.3'});
  Object.assign(short.quote!,{asOf,changePercent:'-5'});
  Object.assign(missing.quote!,{asOf,changePercent:' '});
  assert.equal(quoteDay(long),'2026-11-18');
  assert.equal(quoteDay({...long,instrument:{...long.instrument,market:'us'}}),'2026-11-17');
  const {allocations,rows}=portfolio([missing,long,short],'','');
  const {groups,unavailable}=movements(rows,2);
  assert.equal(unavailable,1);
  assert.deepEqual(holdingLines(allocations,groups,'impact',true).map(l=>l.row),[short,long,missing]);
  assert.deepEqual(holdingLines(allocations,groups,'change',true).map(l=>l.row),[long,short,missing]);
  assert.equal(quoteDay({...long,quote:{...long.quote!,asOf:'invalid'}}),undefined);
});
