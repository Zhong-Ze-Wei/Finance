import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from './store.ts';
import {readDirectory,readNav,fundService} from './fund-nav.ts';
import {importBalances} from './holding-import.ts';
import type {BalanceInput,ImportPlan} from '../shared/holding-import.ts';
import type {FundBalance} from '../shared/fund.ts';
import {CATALOGUE} from './market.ts';
import {AppError,getSettings} from './domain.ts';
import {seedDemo} from './engine.ts';

const listing='var r = [["000111","","示例成长混合A","混合"],["000112","","示例成长混合C","混合"]];';
const clock=new Date('2026-11-25T05:00:00Z');
const point=(day='2026-11-18',price='1.5000')=>({FSRQ:day,DWJZ:price,JZZZL:'-2.00',NAVTYPE:'1'});
const series=(...rows:object[])=>JSON.stringify({ErrCode:0,Data:{LSJZList:rows}});
const deposit:BalanceInput={kind:'fund',input:'amount',code:'000111',day:'2026-11-18',nav:'1.5000',value:'100',costType:'profit',cost:'-2.35'};
const plan=(...rows:BalanceInput[]):ImportPlan=>({account:'新组合',rows});

function fixture() {
  const store=new Store();
  let at=clock,body=series(point(),point('2026-11-17','1.5310')),requests=0;
  const fetcher:typeof fetch=async(input)=>{
    const url=new URL(String(input));
    if(url.href==='https://fund.eastmoney.com/js/fundcode_search.js')return new Response(listing);
    assert.equal(url.origin,'https://api.fund.eastmoney.com');
    assert.equal(url.pathname,'/f10/lsjz');
    assert.deepEqual(Array.from(url.searchParams.keys()),['fundCode','pageIndex','pageSize']);
    requests++;
    return new Response(body);
  };
  const now=()=>at;
  const funds=fundService(store,now,fetcher);
  const save=(data:ImportPlan,active=()=>true)=>importBalances(store,funds,data,now,()=>{},active);
  const advance=(value:string,minutes=25)=>{body=value;at=new Date(+at+minutes*60000);};
  return {store,funds,save,advance,requests:()=>requests};
}
test('目录只解析 JSON，排除外币份额、货币产品和场内 ETF',()=>{
  assert.deepEqual([...readDirectory(listing).keys()],['000111','000112']);
  for(const text of ['var r = [];alert("no")','{}','[]','[["000001","","A","债券"],["000001","","B","债券"]]'])assert.throws(()=>readDirectory(text));
  const names=readDirectory(JSON.stringify([['000001','','示例ETF联接A','指数'],['000002','','示例ETF','指数'],
    ['000003','','示例港币','股票'],['000004','','示例现汇','股票'],['000005','','示例现金','货币型-普通货币']]));
  assert.deepEqual([...names.keys()],['000001']);
});
test('净值响应拒绝错码、错日、负数、万份收益与不完整结果',()=>{
  for(const row of [point('2026-11-26'),point('2026-02-30'),point('2026-11-10','-1.0'),point('2026-11-10','0'),
    {...point(),FCODE:'000112'},{...point(),NAVTYPE:'2'}])assert.throws(()=>readNav(series(row),'000111',clock));
  for(const body of [series(),series(point(),point()),series(point(),point('2026-11-19')),'{"ErrCode":1}'])
    assert.throws(()=>readNav(body,'000111',clock));
  const result=readNav(series({...point(),FHSP:'分红'}),'000111',clock);
  assert.equal(result.rows[0].event,true);
  assert.equal(result.rows[0].change,'-2.00');
});

test('服务端按确认日估算份额，不重复写入，不覆盖新版本，不丢弃原成本',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  const prices=await Promise.all([f.funds.preview([deposit.code]),f.funds.preview([deposit.code])]);
  assert.equal(f.requests(),1);
  assert.deepEqual(prices[0],prices[1]);
  await assert.rejects(f.save(plan(deposit),()=>false),{status:403});
  assert.equal(f.funds.views().length,0);
  const receipt=await f.save(plan(deposit));
  const first=f.funds.views()[0];
  assert.equal(receipt.added,1);
  assert.deepEqual([first.value,first.amount,first.profit,first.totalCost,first.daily],['100','100','-2.35','102.35',null]);
  await assert.rejects(f.save(plan(deposit)),{status:409});
  const update:BalanceInput={...deposit,replace:{id:first.id,version:first.version},input:'units',value:'66.24',costType:'total',cost:'102.35'};
  await assert.rejects(f.save(plan({...update,costType:undefined,cost:undefined})),{status:409});
  const second=await f.save(plan(update));
  assert.equal(second.changed,1);
  assert.equal(f.funds.views()[0].amount,undefined);
  await assert.rejects(f.save(plan(update)),{code:'VERSION_CONFLICT'});
  assert.equal(f.funds.views()[0].version,2);
  assert.equal(f.requests(),1);
});

test('多行写入原子性，场内场外不能相互冒名，无成本不算收益',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  const instrument=CATALOGUE[0];
  const security:BalanceInput={kind:'security',code:instrument.id,input:'units',value:'23',instrument};
  for(const invalid of [{...deposit,nav:'1.6000'},{...deposit,day:'2026-11-20'},{...deposit,cost:'101'},
      {...deposit,costType:'unit' as const,cost:'-2'},{...deposit,value:'0'},{...deposit,input:'units' as const}]) {
    await assert.rejects(f.save(plan(security,invalid)),AppError);
    assert.equal(f.store.list('positions').length,0);
    assert.equal(f.store.list('instruments').length,0);
    assert.equal(f.store.list('firstQuotes').length,0);
  }
  await assert.rejects(f.save(plan(deposit,deposit)),{code:'DUPLICATE'});
  await assert.rejects(f.save(plan({...security,code:deposit.code})),AppError);
  await assert.rejects(f.save(plan({...security,input:'amount'})),AppError);
  await assert.rejects(f.save(plan({...deposit,code:'000999'})),{code:'FUND_NOT_FOUND'});
  await f.save(plan(security,{...deposit,costType:undefined,cost:undefined}));
  assert.equal(f.funds.views()[0].profit,null);
  assert.equal(f.store.list<{averageCostKnown:boolean}>('positions')[0].averageCostKnown,false);
  assert.equal(f.store.list('firstQuotes').length,1);
});

test('净值更新独立于行情，失败保持旧值，重试不回退，跨分红后持续提示',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  await f.save(plan(deposit));
  const snapshot=f.store.list<FundBalance>('fundHoldings')[0];
  f.advance(series(point('2026-11-19','1.6200'),point()));
  await f.funds.refresh();
  const fresh=f.funds.views()[0];
  assert.deepEqual([fresh.value,fresh.profit,fresh.daily],['108','5.65','8']);
  f.advance(series(point()));
  await f.funds.refresh();
  assert.ok(f.funds.views()[0].failedAt);
  assert.equal(f.funds.views()[0].value,'108');
  f.advance('broken',2);
  await f.funds.refresh();
  assert.equal(f.requests(),3);
  f.advance(series({...point('2026-11-20'),FHFCZ:'0.12'},point('2026-11-19')),4);
  await f.funds.refresh();
  assert.equal(f.funds.views()[0].failedAt,undefined);
  assert.equal(f.funds.views()[0].needsReview,true);
  f.advance(series(point('2026-11-23'),point('2026-11-22')));
  await f.funds.refresh();
  assert.equal(f.funds.views()[0].needsReview,true);
  assert.equal(f.funds.views()[0].daily,null);
  assert.deepEqual(f.store.list('fundHoldings'),[snapshot]);
  f.advance(series(point('2026-11-24')));
  await f.funds.refresh(()=>false);
  assert.equal(f.funds.views()[0].nav.day,'2026-11-23');
});


test('按确认日净买入额与手续费估算场外基金，不能拿最近净值代填其他日期',async t=>{
  const store=new Store();t.after(()=>store.close());
  const fetcher:typeof fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('.js'))return new Response(listing);
    const day=url.searchParams.get('startDate');
    assert.equal(day,url.searchParams.get('endDate'));
    return new Response(day?series(point('2025-09-15','1.2000')):series(point()));
  };
  const now=()=>clock;
  const service=fundService(store,now,fetcher);
  const purchase:BalanceInput={kind:'fund',input:'amount',code:'000111',costType:'purchase',value:'96',fee:'1.5',day:'2025-09-15',nav:'1.2000'};
  await assert.rejects(service.onDay('000111','2027-02-30'),AppError);
  await assert.rejects(service.onDay('000111','2025-09-14'),{code:'NAV_DATE'});
  await assert.rejects(importBalances(store,service,plan({...purchase,nav:'1.3000'}),now,()=>{}),{code:'NAV_CHANGED'});
  await importBalances(store,service,plan(purchase),now,()=>{});
  const fund=service.views()[0];
  assert.deepEqual([fund.units,fund.totalCost,fund.value,fund.profit,fund.anchor.day,fund.nav.day],
    ['80','97.5','120','22.5','2025-09-15','2026-11-18']);
  assert.equal(fund.recent.length,1);
});
test('场内成交按真实价格和时间记一笔买入，当前盈亏可反推同一时点的总成本',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  const asset=CATALOGUE[0];
  const entry:BalanceInput={kind:'security',input:'units',code:asset.id,instrument:asset,value:'200',
    costType:'purchase',cost:'4.182',executedAt:'2026-09-17T02:10:00.000Z',fee:'2.60'};
  await assert.rejects(f.save(plan({...entry,executedAt:'2099-01-01T00:00:00.000Z'})),AppError);
  assert.equal(f.store.list('holdingLedgers').length,0);
  const receipt=await f.save(plan(entry));
  const holding=f.store.get<import('../shared/contracts.ts').Position>('positions',receipt.ids[0])!;
  const ledger=f.store.get<import('../shared/contracts.ts').HoldingLedger>('holdingLedgers',holding.id)!;
  assert.deepEqual([holding.quantity,holding.holdingSummary?.carryingCost,ledger.opening,ledger.trades.length,ledger.trades[0].executedAt],
    ['200','839',null,1,entry.executedAt]);
  const profit:BalanceInput={...entry,costType:'profit',cost:'-9.52',referenceAmount:'819.48'};
  await assert.rejects(f.save(plan({...profit,replace:{id:holding.id,version:holding.version}})),{status:409});
  const receipt2=await f.save({account:'其他组合',rows:[profit]});
  const updated=f.store.get<import('../shared/contracts.ts').Position>('positions',receipt2.ids[0])!;
  assert.deepEqual([updated.quantity,updated.manualTotalCost,updated.holdingSummary],['200','829',undefined]);
});

test('同一基金修正净值只影响以旧价估算的账户，补入实际份额后清除标记',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  await f.save(plan(deposit));
  f.advance(series(point('2026-11-18','1.5100'),point('2026-11-17','1.5310')));
  await f.funds.refresh();
  const revised={...deposit,nav:'1.5100'};
  await f.save({account:'另一组合',rows:[revised]});
  const old=f.funds.views().find(b=>b.account==='新组合')!;
  assert.ok(old.needsReview);
  assert.equal(f.funds.views().find(b=>b.account==='另一组合')!.needsReview,false);
  await f.save(plan({...revised,input:'units',value:'66.24',costType:'total',cost:'102.35',
    replace:{id:old.id,version:old.version}}));
  assert.ok(f.funds.views().every(b=>!b.needsReview));
  f.advance(series(point('2026-11-19','1.5032'),point('2026-11-18','1.5100')));
  await f.funds.refresh();
  assert.ok(f.funds.views().every(b=>!b.needsReview));
});

test('只持有场外基金的工作区不能被初始化为演示账户',async t=>{
  const f=fixture();t.after(()=>f.store.close());
  await f.save(plan(deposit));
  assert.throws(()=>seedDemo(f.store),{status:409});
  assert.equal(getSettings(f.store).demoMode,false);
  assert.equal(f.store.list('positions').length,0);
  assert.equal(f.funds.views().length,1);
});
