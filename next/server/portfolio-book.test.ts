import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from './store.ts';
import { CATALOGUE } from './market.ts';
import { createPosition } from './domain.ts';
import { saveNav } from './fund-nav.ts';
import { seedDemo } from './engine.ts';
import { createApplication } from './app.ts';
import { recordFundTrade, reverseFundTrade } from './fund-trades.ts';
import { bookPeriod, type FundOrder } from '../shared/portfolio-book.ts';
import type { FundBalance, NavSeries } from '../shared/fund.ts';

function setup() {
  const store=new Store();
  let at=new Date('2026-11-17T12:00:00Z');
  const anchor={day:'2026-11-17',value:'2.0000',change:null};
  const fund:FundBalance={id:'fund-a',account:'A',name:'测试基金',code:'000111',version:1,updatedAt:at.toISOString(),anchor,units:'100',totalCost:'150'};
  const price=(value:string)=>{
    const row={day:at.toISOString().slice(0,10),value,change:null};
    store.put<NavSeries>('fundNav',{id:fund.code,rows:[row],checkedAt:at.toISOString()});
    return row;
  };
  store.put('fundHoldings',fund);
  price(anchor.value);
  const now=()=>at;
  const app=createApplication({store,now});
  const {book}=app;
  const current=()=>store.get<FundBalance>('fundHoldings',fund.id);
  const make=(changes:Partial<FundOrder>={}):FundOrder=>({id:randomUUID(),version:current()!.version,side:'buy',
    day:at.toISOString().slice(0,10),price:'2.0000',inputMode:'quantity',input:'50',fee:'1',...changes});
  const trade=(order:FundOrder)=>recordFundTrade(store,fund.id,order,at);
  const day=(date:string,value='2.0000')=>{at=new Date(date+'T12:00:00Z');price(value);};
  return {store,app,book,fund,current,make,day,trade,now,period:()=>bookPeriod(book.read('A','CNY').points,0)};
}

test('余额估值、已实现盈亏和含费用的净资金流分别计算，清仓仍有可核对的账',()=>{
  const {store,book,current,make,trade,period,day,now}=setup();
  book.capture();
  const first=make();
  assert.deepEqual(trade(first),{id:first.id,created:true});
  assert.equal(trade(first).created,false);
  assert.throws(()=>trade({...first,fee:'2'}),/编号/);
  assert.equal(current()?.totalCost,'251');
  assert.equal(period()?.change,'100');
  assert.equal(period()?.net,'101');
  assert.equal(period()?.result,'-1');
  book.capture();
  day('2026-11-18','3.0000');
  const redemption=make({side:'sell',input:'75',price:'3.0000',fee:'0.5'});
  trade(redemption);
  book.capture();
  assert.equal(current()?.units,'75');
  assert.equal(current()?.totalCost,'125.5');
  assert.equal(period()?.net,'-123.5');
  assert.equal(period()?.result,'148.5');
  const history=book.read('A','CNY');
  assert.equal(history.trades[0].realized,'99');
  assert.equal(history.trades[0].undoable,true);
  assert.equal(history.trades[1].undoable,false);
  assert.equal('before' in history.trades[1],false);
  const last=make({...redemption,id:randomUUID(),version:3});
  trade(last);
  assert.equal(current(),undefined);
  assert.equal(period()?.last.value,'0');
  assert.equal(period()?.fees,'2');
  assert.equal(period()?.result,'148');
  assert.throws(()=>reverseFundTrade(store,first.id,now()),/最后一笔/);
  reverseFundTrade(store,last.id,now());
  assert.equal(current()?.units,'75');
  assert.equal(current()?.version,5);
  assert.equal(period()?.result,'148.5');
  assert.throws(()=>trade(last),/编号/);
  assert.throws(()=>reverseFundTrade(store,last.id,now()),/最后一笔/);
  store.close();
});

test('现金流与市值使用相同账户、币种和记录区间，手工改数量不生成虚假收益',()=>{
  const {book,store,fund,make,trade,day,period}=setup();
  store.put('fundHoldings',{...fund,id:'other',account:'B'});
  book.capture();
  day('2026-11-18');
  trade(make({inputMode:'amount',input:'20',fee:'0'}));
  book.capture();
  assert.equal(period()?.result,'0');
  assert.equal(book.read('B','CNY').trades.length,0);
  assert.equal(book.read('','USD').points.length,0);
  assert.equal(bookPeriod(book.read('','CNY').points,0)?.last.value,'420');
  day('2026-11-19');
  store.put('fundHoldings',{...fund,units:'40',version:3});
  assert.equal(period()?.result,null);
  assert.equal(period()?.net,null);
  assert.equal(period()?.change,'-120');
  assert.equal(book.read('A','CNY').trades[0].undoable,false);
  store.close();
});

test('拒绝旧版本、未核对份额、超卖、过时或错日净值，不能负费用或以金额卖出',()=>{
  const {make,store,fund,current,trade,now}=setup();
  for(const change of [{version:2},{day:'2026-11-15'},{price:'2.1'},{fee:'-1'},{fee:'1.001'},{inputMode:'amount',input:'100.0049'},
    {side:'sell',input:'101'},{input:'0'},{side:'sell',inputMode:'amount'}] as Partial<FundOrder>[]) {
    assert.throws(()=>trade(make(change)));
  }
  for(const change of [{failedAt:now().toISOString()},{checkedAt:'2026-11-15T00:00:00Z'},{reviewAfter:'2026-11-18'}]) {
    store.put('fundNav',{id:fund.code,rows:[fund.anchor],checkedAt:now().toISOString(),...change});
    assert.throws(()=>trade(make()),/核对/);
  }
  assert.deepEqual(current(),fund);
  assert.equal(store.list('fundFills').length,0);
  store.close();
});

test('单批原始余额可作比较起点，绝不按当前份额补出中间的历史快照',()=>{
  const {store,book,fund,day,period}=setup();
  store.put('fundHoldings',{...fund,amount:'200'});
  day('2026-11-20','2.2500');
  book.capture();
  assert.equal(period()?.start.opening,true);
  assert.equal(period()?.start.value,'200');
  assert.equal(period()?.result,'25');
  assert.equal(period()?.net,'0');
  assert.deepEqual(period()?.period.map(p=>p.day),['2026-11-17','2026-11-20']);
  store.close();
});
test('仅中间一天缺报价仍可按首尾市值和累计现金流拆分，校准后停止跨期归因',()=>{
  const start={day:'2026-08-01',at:'',value:'120',net:'10',fees:'0',signature:'same',comparable:true};
  const gap={...start,day:'2026-08-02',value:null,comparable:false};
  const last={...start,day:'2026-08-03',value:'150',net:'35'};
  assert.equal(bookPeriod([start,gap,last],30)?.result,'5');
  assert.equal(bookPeriod([start,{...gap,signature:'changed'},last],30)?.result,null);
  assert.equal(bookPeriod([start,gap,{...last,comparable:false}],30)?.net,null);
  assert.equal(bookPeriod([{...start,value:null},{...gap,value:'130',comparable:true},last],0)?.change,'20');
});

test('按金额加仓后校验确认日净值修订，清仓流水不允许切到演示',()=>{
  const {store,app,make,day,trade,fund,now}=setup();
  day('2026-11-18');
  trade(make({inputMode:'amount',input:'100'}));
  const updated={day:'2026-11-18',value:'2.0100',change:null};
  saveNav(store,{id:fund.code,checkedAt:now().toISOString(),rows:[updated]});
  assert.ok(app.funds.views()[0].needsReview);
  assert.throws(()=>trade(make({price:updated.value})),/核对/);
  store.remove('fundHoldings',fund.id);
  assert.throws(()=>seedDemo(store,now()),/空持仓库/);
  store.close();
});

test('零期初的 ETF 逐笔买入计入净投入，更正或删除不制造当期损益',async()=>{
  for(const action of ['edit','remove','delete']) {
    const {store,book,app,now,day,period}=setup();
    const instrument=CATALOGUE[0];
    store.put('instruments',instrument);
    const position=createPosition({account:'A',holdingEnabled:false},instrument.id,now());
    store.put('positions',position);
    store.put('quotes',{id:instrument.id,instrumentId:instrument.id,price:'4',currency:'CNY',
      asOf:now().toISOString(),receivedAt:now().toISOString(),source:'test',quality:'fresh'});
    book.capture();
    const server=app.app.listen(0,'127.0.0.1');
    await new Promise<void>(resolve=>server.once('listening',resolve));
    try {
      const base='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/v1/positions/'+position.id;
      const request=async(method:string,path:string,body?:unknown)=>{
        const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        assert.ok(response.ok,await response.text());
      };
      day('2026-11-18');
      const trade={id:randomUUID(),side:'buy',inputMode:'quantity',input:'100',price:'3',fee:'1',
        executedAt:now().toISOString(),version:1};
      await request('POST','/trades',trade);
      assert.equal(period()?.net,'301');
      assert.equal(period()?.result,'99');
      day('2026-11-19');
      if(action==='edit')await request('PATCH','/trades/'+trade.id,{...trade,price:'2',version:2});
      if(action==='remove')await request('DELETE','/trades/'+trade.id+'?version=2');
      if(action==='delete')await request('DELETE','?version=2&removeLedger=true');
      assert.equal(period()?.net,null);
      assert.equal(period()?.result,null);
      assert.equal(bookPeriod(book.read('A','CNY').points,1)?.result,null);
      assert.equal(store.list('portfolioDays').length,3);
    } finally {server.close();store.close();}
  }
});
