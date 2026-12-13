import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MarketBook} from './discovery/book.ts';
import {Store} from './store.ts';
import {getSettings,saveSettings,createPosition,validateRule} from './domain.ts';
import {createEngine} from './engine.ts';
import {intervalStudy,askInterval} from './research-interval.ts';
import {clientObservation,observation,observe} from './observation.ts';
import {rollBars,resolvePeriod,timeTicks} from '../web/chart-data.ts';
import {toBar} from './discovery/sources.ts';
import {mainlandPage,cachedCryptoBars,rememberOlderDailyPage} from './chart-history.ts';
import {watchInstrument,templates} from '../shared/screen.ts';
import type {EventRecord} from '../shared/contracts.ts';
import {screen} from './discovery/screener.ts';

const when=new Date('2026-07-08T10:00:00.000Z');
const daily=(n:number,close:number)=>({day:'2026-07-0'+n,open:close,close,high:close+.01,low:close-.01,volume:50000,amount:90000});
const bars=[daily(1,2.01),daily(2,2),daily(3,1.01),daily(6,1.02),daily(7,1.04)];
const instrument=watchInstrument({code:'512480',venue:'SSE',category:'sector',name:'样本ETF',values:{},issues:[],available:true,trail:[],comparable:5});
const span={from:'2026-07-02',to:'2026-07-06'};
const setup=()=>{
  const store=new Store(),book=new MarketBook();
  const p=getSettings(store);p.ai.enabled=true;p.news.enabled=true;saveSettings(store,p);
  store.put('instruments',instrument);
  store.put('positions',{id:'own',instrumentId:instrument.id,account:'不可外传'});
  const packageOf=(rows:typeof bars)=>({value:{source:'eastmoney' as const,rows,name:instrument.name,total:rows.length,rejected:0},received:when.toISOString()});
  book.save({id:instrument.priceId,history:packageOf(bars),adjusted:packageOf(bars.map((b,i)=>i<2?daily(i+1,b.close/2):b))});
  const news={id:'n',title:'同期报道',url:'https://example.invalid/n',source:'媒体',instrumentIds:[instrument.id],publishedAt:'2026-07-01T18:00:00Z',receivedAt:'2026-07-02T01:00:00Z',status:'pending'};
  store.put('newsItems',news);
  store.put('newsItems',{...news,id:'late',title:'补录',url:'javascript:bad',receivedAt:'2026-07-07T02:00:00Z'});
  store.put('newsItems',{...news,id:'future',title:'不在区间',url:'https://example.invalid/n2',publishedAt:'2026-07-06T17:00:00Z'});
  store.put('newsItems',{...news,id:'hidden',title:'不相关',url:'https://example.invalid/n3',instrumentIds:['other']});
  store.put('events',{id:'e',positionId:'own',kind:'rule',title:'工作区私有信息',occurredAt:'2026-07-03T10:00:00Z',channelIds:[]});
  return {store,book};
};
test('区间事件按市场日期、关联资产与归档时间筛选，折算时不展示虚假跌幅或泄漏提醒',async()=>{
  const {store,book}=setup();
  try{
    const id={position:'own'};
    const study=intervalStudy(store,book,id,span,when);
    assert.equal(study.prices?.change,null);assert.equal(study.prices?.count,3);
    assert.equal(study.news.count,2);
    assert.equal(study.moments.find(m=>m.title==='补录')?.url,undefined);
    assert.ok(study.moments.some(m=>m.kind==='action'&&m.title.includes('折算')));
    assert.ok(study.moments.some(m=>m.kind==='alert'));
    const adjusted=intervalStudy(store,book,id,{...span,basis:'adjusted',known:'then'},when);
    assert.equal(adjusted.prices?.change,2);
    assert.equal(adjusted.news.count,1);
    assert.equal(study.moments.find(m=>m.kind==='news')?.close,2);
    assert.equal(adjusted.moments.find(m=>m.kind==='news')?.close,1);
    assert.equal(adjusted.moments.find(m=>m.kind==='action')?.barIndex,1);
    assert.deepEqual(adjusted.prices?.series.map(v=>v.index),[0,1,2]);
    assert.equal(adjusted.moments.find(m=>m.kind==='news')?.date,'2026-07-02');
    assert.throws(()=>intervalStudy(store,book,id,{...span,to:'2026-08-01'},when));
    assert.throws(()=>intervalStudy(store,book,{position:'other'},span,when));
    const answer=await askInterval(store,book,id,{span,question:'复盘'},when,{complete:async m=>{
      assert.doesNotMatch(m.prompt,/不可外传|工作区私有信息|不相关|不在区间/);
      assert.match(m.prompt,/同期报道/);
      return {model:'offline',content:'本地回执'};
    }});
    assert.equal(answer.answer,'本地回执');
    store.put('newsItems',{...store.get<Record<string,unknown>>('newsItems','n'),id:'sat',url:'https://example.invalid/sat',
      title:'周末消息',publishedAt:'2026-07-04T08:00:00Z',receivedAt:'2026-07-04T08:01:00Z'});
    const weekend=intervalStudy(store,book,id,span,when).moments.find(m=>m.title==='周末消息');
    assert.ok(weekend && weekend.close===undefined && weekend.barIndex===undefined);
    const cfg=getSettings(store);cfg.news.enabled=false;saveSettings(store,cfg);
    const quiet=intervalStudy(store,book,id,span,when);
    assert.equal(quiet.news.count,0);
    assert.equal(quiet.moments.some(m=>m.kind==='news'),false);
  }finally{store.close();book.close();}
});
test('区间跨折算自动选用同日期可比价，数据缺口和可比价跳变均回落到原价且不造收益',()=>{
  const {store,book}=setup();
  try{
    const id={position:'own'};
    const auto={...span,basis:'auto'};
    const converted=intervalStudy(store,book,id,auto,when);
    assert.equal(converted.comparableAvailable,true);
    assert.equal(converted.basis,'adjusted');
    assert.equal(converted.prices?.change,2);
    assert.equal(intervalStudy(store,book,id,{...auto,from:'2026-07-03'},when).basis,'raw');
    assert.equal(intervalStudy(store,book,id,{...auto,basis:'raw'},when).prices?.change,null);
    const initial=book.packet(instrument.priceId);
    for(const rows of [initial.adjusted!.value.rows.slice(2),bars]){
      book.save({...initial,adjusted:{...initial.adjusted!,value:{...initial.adjusted!.value,rows}}});
      const partial=intervalStudy(store,book,id,{...auto,basis:'adjusted'},when);
      assert.equal(partial.comparableAvailable,false);
      assert.equal(partial.basis,'raw');
      assert.equal(partial.prices?.change,null);
      assert.equal(partial.prices?.count,3);
    }
  }finally{store.close();book.close();}
});
test('时间聚合遵循 OHLC，拉取更早收盘只读取早于游标的交易日',async()=>{
  const {store,book}=setup();
  try{
    const shown=rollBars(bars.map(toBar),'week');
    assert.equal(shown.length,2);assert.equal(shown[0].open,'2.01');assert.equal(shown[0].close,'1.01');
    assert.equal(shown[0].volume,'150000');
    assert.equal(resolvePeriod('day',380,bars.map(toBar),0),'day');
    const page=await mainlandPage(book,instrument,bars.map(toBar)[3].time,when);
    assert.equal(page.bars.length,3);assert.equal(page.exhausted,true);
    assert.equal(page.bars.at(-1)?.sessionDate,'2026-07-03');
  }finally{store.close();book.close();}
});
test('同一规则的两笔新报价各统计一次，重复、过期和回退报价分开且最近判断不串版本',()=>{
  const store=new Store();
  let time=+when;
  try{
    const p=createPosition({holdingEnabled:false},instrument.id);
    store.put('positions',p);store.put('instruments',instrument);
    const rule=validateRule({positionId:p.id,metric:'price',operator:'below',threshold:'1',mode:'cross',
      channelIds:[],initialTrigger:false});
    store.put('rules',rule);
    const q=(price:string)=>store.put('quotes',{id:instrument.id,instrumentId:instrument.id,price,
      currency:'CNY',quality:'fresh',source:'private',asOf:new Date(time).toISOString(),receivedAt:new Date(time).toISOString()});
    const engine=createEngine(store,{now:()=>new Date(time)});
    const report=()=>observation(store,new Date(time),1);
    q('2');engine.evaluateAll();
    assert.equal(report().rules?.outside,1);
    time+=60000;q('0.95');engine.evaluateAll();
    assert.equal(report().rules?.triggered,1);
    engine.evaluateAll();
    time+=60000;q('0.94');engine.evaluateAll();
    assert.equal(report().rules?.waitingReset,1);
    time+=3*3600000;
    engine.evaluateAll();
    store.put('marketHealth',{id:instrument.id,status:'older_quote'});
    engine.evaluateAll();
    const result=report();
    assert.equal(result.rules?.enabled,1);assert.equal(result.rules?.recordOnly,1);
    assert.equal(result.rules?.blocked,1);assert.equal(result.rules?.olderQuotes,1);
    assert.equal(result.totals.eligible,6);
    assert.equal(result.totals.evaluated,3);
    assert.equal(result.totals.staleQuote,1);
    assert.equal(result.totals.missingQuote,1);
    assert.equal(result.totals.duplicate,1);
    assert.equal(result.totals.triggers,1);
    assert.ok(!JSON.stringify(result).includes(instrument.id));
    store.put('rules',{...rule,version:rule.version+1});
    assert.equal(report().rules?.unobserved,1);assert.equal(report().rules?.waitingReset,0);
  }finally{store.close();}
});
test('匿名统计按上海日期分桶，排除测试、预览、敏感输入，跨日及工作区独立',()=>{
  const s=new Store(),other=new Store();
  try{
    const at=new Date('2026-07-07T16:01:00Z');
    assert.equal(clientObservation(s,+at,[{kind:'watch'}]),false);
    s.put('prefs',{id:'usage',enabled:true});
    assert.equal(clientObservation(s,+at,[{kind:'watch',code:'510300'}]),false);
    assert.equal(clientObservation(s,+at,[{kind:'watch',ms:123}]),true);
    observe(s,+at-120000,{http:1},{http:98});
    observe(s,+at,{http:1},{http:130});
    for(const [id,kind,status] of [['a','test','accepted'],['b','rule','preview'],['c','rule','accepted']] as const){
      s.put<EventRecord>('events',{id,kind,occurredAt:at.toISOString(),title:'私有标题',body:'test@example.invalid',channelIds:['ch'],evidence:{}});
      s.put('deliveries',{id:id+':ch',eventId:id,channelId:'ch',status,attempts:1,acceptedAt:at.toISOString()});
    }
    for(const [i,mode] of ['compared','correction'].entries()){
      s.put('screenChanges',{id:'a:1:1:snap'+i,snapshot:'snap'+i,screen:'a',day:'2026-07-08',at:when.toISOString(),
        mode,held:i,changes:[{kind:i?'replaced':'entered',name:'不可外传'}]});
    }
    const view=observation(s,when,1);
    assert.equal(view.totals['screen.runs'],1);
    assert.equal(view.totals['screen.replaced'],1);
    assert.equal(view.totals['screen.entered'],undefined);
    assert.equal(view.totals['screen.held'],1);
    assert.equal(view.series[0].p95?.http,150);
    assert.ok(!JSON.stringify(view).includes('不可外传'));
    assert.equal(view.totals['ui.watch'],1);assert.equal(view.totals.http,1);
    assert.equal(view.latency.http.p95,150);
    assert.equal(view.totals.triggers,2);assert.equal(view.totals.tests,1);
    assert.equal(view.totals['delivery.accepted'],1);assert.equal(view.totals.deliveries,1);
    assert.equal(observation(s,when,7).totals.http,2);
    assert.ok(!JSON.stringify(view).includes('example.invalid'));
    assert.deepEqual(observation(other,when,1).totals,{});
  }finally{s.close();other.close();}
});

test('十年图在真实年度首根 K 线上标注年份，小屏减少刻度，分时沿用 UTC',()=>{
  const months=Array.from({length:121},(_,k)=>{
    const time=new Date(Date.UTC(2016,k+11,26)).toISOString();
    return {open:'1',close:'1',high:'1',low:'1',time,sessionDate:time.slice(0,10)};
  });
  const annual=timeTicks(months,1300);
  assert.ok(annual.length>=7);
  for(const tick of annual)assert.equal(months[tick.index].sessionDate.slice(0,7),tick.label+'-01');
  assert.ok(timeTicks(months,275).length<annual.length);
  assert.deepEqual(timeTicks(months,210),[]);
  const hour=months.slice(0,24).map((m,k)=>({...m,time:new Date(Date.UTC(2026,2,4,k)).toISOString()}));
  for(const tick of timeTicks(hour,680,true))assert.equal(tick.label,hour[tick.index].time.slice(11,16));
});

test('数字资产缓存不越过缺口，不读取其他交易对，跨页只复用近期连续的 UTC 收盘',()=>{
  const store=new Store();
  const coin={id:'coin',market:'crypto' as const,priceId:'BTC-USDT'};
  const close=(k:number)=>({time:'2026-07-0'+k+'T00:00:00.000Z',open:'1',high:'1',low:'1',close:'1'});
  try{
    rememberOlderDailyPage(store,coin,close(5).time,[close(1),close(3),close(4)],+when);
    rememberOlderDailyPage(store,coin,close(7).time,[close(5),close(6)],+when);
    assert.deepEqual(cachedCryptoBars(store,coin,close(6).time,+when),[close(3),close(4),close(5)]);
    assert.equal(cachedCryptoBars(store,{...coin,priceId:'ETH-USDT'},close(7).time,+when).length,0);
    assert.equal(cachedCryptoBars(store,coin,close(7).time,+when+4*86400000).length,0);
  }finally{store.close();}
});
