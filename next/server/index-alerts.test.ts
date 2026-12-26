import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { observationTime, parseCloses, parseLive } from './index-quotes.ts';
import { benchmark, estimateBasis, inferBenchmark, ladder, trialBasis, type IndexTape, type PlanInput } from '../shared/index-plans.ts';
import type { Channel, Delivery, EventRecord } from '../shared/contracts.ts';
import { valueFund } from '../shared/fund.ts';

const code='000905';
const index=benchmark(code)!;
const row=(tradeDate='20261117',close=4000)=>({indexCode:code,indexNameCnAll:index.fullName,tradeDate,close});
const body=(...data:object[])=>({code:'200',success:true,data});
const channel:Channel={id:'mail',name:'测试邮箱',kind:'email',version:1,enabled:true,config:{preview:true}};
const plan:PlanInput={version:0,channelId:'mail',channelVersion:1,basis:'close',levels:ladder('4000',5,3,'1000')};

function fixture() {
  const store=new Store();
  store.put('channels',channel);
  let at=new Date('2026-11-17T12:00:00Z'),provider=body(row()),calls=0;
  let active=true;
  const fetchImpl:typeof fetch=async input=>{
    calls++;
    const url=new URL(String(input));
    assert.equal(url.origin,'https://www.csindex.com.cn');
    assert.equal(url.searchParams.get('indexCode'),code);
    return Response.json(provider);
  };
  const app=createApplication({store,now:()=>at,fetchImpl,canDeliver:()=>active});
  const advance=(data=body(row('20261118',3500)))=>{at=new Date('2026-11-18T12:00:00Z');provider=data;};
  return {...app,advance,store,calls:()=>calls,stop:()=>{active=false;}};
}
test('只按明确的指数全称联想，窄基、其他类别和主动型不误绑定',()=>{
  assert.equal(inferBenchmark('示例中证500ETF联接A')?.code,code);
  assert.equal(inferBenchmark('示例创业板50ETF联接C')?.code,'399673');
  assert.equal(inferBenchmark('示例创业板ETF联接A')?.code,'399006');
  assert.equal(inferBenchmark('某中证全指证券公司ETF')?.code,'399975');
  for(const name of ['示例中证500指数增强A','某中证500低波ETF','示例中证500混合A','示例中证全指能源ETF','某精选成长基金','某中证海外中国互联网50指数','示例中证香港证券公司ETF','某港股通证券公司ETF','某证券公司ETF']) {
    assert.equal(inferBenchmark(name),undefined);
  }
});

test('按相同净值日折算多基金参考点，预算精确到分，试算不改变持仓',()=>{
  const tape:IndexTape={id:code,rows:[{day:'2026-11-17',close:'4000'}],checkedAt:'2026-11-17T12:00:00Z',stale:false,trading:false};
  const funds=['1','3'].map(value=>({...valueFund({id:value,account:'A',code:'000105',name:'测试中证500ETF联接A',
    units:'1000',anchor:{day:'2026-11-17',value,change:null},totalCost:'1800',version:1,updatedAt:tape.checkedAt}),checkedAt:tape.checkedAt}));
  const basis=estimateBasis(funds,tape);
  assert.equal(basis?.point,'3600.00');
  assert.deepEqual(estimateBasis(funds,{...tape,stale:true})?.days,['2026-11-17']);
  for(const price of [' ',' 4000 ','0x10','1e3','0.001','1,000'])assert.deepEqual(ladder(price,4,3,''),[]);
  assert.equal(estimateBasis(funds,{...tape,rows:[]}),undefined);
  assert.equal(estimateBasis([{...funds[0],needsReview:true}],tape),undefined);
  assert.deepEqual(plan.levels.map(l=>l.amount),['333.33','333.33','333.34']);
  assert.equal(trialBasis(basis,[{point:'3000',amount:'3000',direction:'down'}]),'3300.00');
  assert.equal(basis?.point,'3600.00');
  assert.deepEqual(ladder('4000',5,2,'','up').map(l=>l.point),['4200.00','4400.00']);
});

test('收盘只接受正确指数和交易日，严格检查盘中身份与时效',()=>{
  const parse=(...rows:object[])=>parseCloses(index,JSON.stringify(body(...rows)),'2026-11-17');
  assert.equal(parse(row(),row('20261118'))[0].day,'2026-11-17');
  for(const bad of [{close:-1},{tradeDate:'20261131'},{indexNameCnAll:'中证500全收益指数'},{indexCode:'000300'}])
    assert.throws(()=>parse({...row(),...bad}));
  assert.throws(()=>parse(row(),row()));
  const at=Date.parse('2026-11-17T10:02:00+08:00');
  const values=Array(32).fill('0');
  values[0]='中证500';values[3]='4012.30';values[30]='2026-11-17';values[31]='10:01:32';
  const text=()=>`var hq_str_sh000905="${values.join(',')}";`;
  assert.equal(parseLive(index,text(),at).price,'4012.30');
  assert.throws(()=>parseLive(index,text(),at+130000));
  values[0]='其他指数';
  assert.throws(()=>parseLive(index,text(),at));
});

test('保存先核价格方向，再核版本和邮件渠道，试算和旧价不触发',async()=>{
  const f=fixture();
  const {indices,store}=f;
  await assert.rejects(indices.board(['https://example.invalid']),/指数代码/);
  assert.equal(f.calls(),0);
  await assert.rejects(indices.save(code,{...plan,levels:[{point:'4000',direction:'down'}]}),/已经达到/);
  await assert.rejects(indices.save(code,{...plan,channelVersion:3}),/渠道/);
  await assert.rejects(indices.save(code,{...plan,levels:[plan.levels[0],plan.levels[0]]}),/同一/);
  assert.equal(store.list('indexPlans').length,0);
  const saved=await indices.save(code,plan);
  await assert.rejects(indices.save(code,plan),/已更新/);
  f.advance(body(row('20261117',3300)));
  await indices.tick();
  assert.equal((await indices.board([code])).tapes[0].stale,true);
  assert.equal(store.list('events').length,0);
  indices.disable(code,saved.version);
  assert.equal(indices.plans()[0].enabled,false);
  store.close();
});

test('跨两档只生成一封预览，重入、重启不重复，回执和工作区相互隔离',async()=>{
  const f=fixture(),other=fixture();
  const {indices,store}=f;
  await indices.save(code,plan);
  f.advance();
  await Promise.all([indices.tick(),indices.tick()]);
  await f.deliveries.drain();
  const events=store.list<EventRecord>('events');
  assert.equal(events.length,1);
  assert.equal(events[0].kind,'index');
  assert.match(events[0].body,/3800 点/);
  assert.match(events[0].body,/3600 点/);
  assert.doesNotMatch(events[0].body,/3400 点|盈亏|总市值/);
  const levels=indices.plans()[0].levels;
  assert.deepEqual(levels.map(l=>l.hit?.delivery),['preview','preview',undefined]);
  await indices.tick();
  assert.equal(f.calls(),2);
  const restarted=createApplication({store,now:()=>new Date('2026-11-18T12:03:00Z'),fetchImpl:async()=>Response.json(body(row('20261118',3500)))});
  await restarted.indices.tick();
  assert.equal(store.list('deliveries').length,1);
  assert.equal(other.indices.plans().length,0);
  assert.equal(other.store.list('events').length,0);
  store.close();other.store.close();
});
test('渠道变更或暂停只取消待发邮件，停用的工作区不再取行情',async()=>{
  for(const state of ['channel','pause','inactive']) {
    const f=fixture();
    const {indices,store}=f;
    await indices.save(code,plan);
    f.advance();
    if(state==='inactive')f.stop();
    await indices.tick();
    if(state==='inactive') {
      assert.equal(f.calls(),1);
      assert.equal(store.list('events').length,0);
    } else {
      if(state==='channel')store.put('channels',{...channel,version:2});
      else indices.disable(code,indices.plans()[0].version);
      await f.deliveries.drain();
      assert.equal(store.list<Delivery>('deliveries')[0].status,'failed');
    }
    store.close();
  }
});
test('午间及收盘发布前不能用昨收代替盘中价，保存前的采样不会补发',async()=>{
  const store=new Store();
  let at=new Date('2026-11-18T11:42:00+08:00');
  let price='4000',time='13:01:03';
  const fetchImpl:typeof fetch=async input=>{
    if(!String(input).includes('sinajs.cn'))return Response.json(body(row()));
    const values=Array(32).fill('0');
    values[0]='';values[3]=price;values[30]='2026-11-18';values[31]=time;
    // Provider response is GB18030 ("中证" followed by the index number).
    const bytes=Buffer.concat([Buffer.from('var hq_str_sh000905="'),Buffer.from('d6d0d6a4','hex'),
      Buffer.from('500'+values.join(',')+'";')]);
    at=new Date(+at+6000);
    return new Response(bytes);
  };
  const {indices}=createApplication({store,now:()=>at,fetchImpl});
  const input:PlanInput={version:0,basis:'market',levels:[{point:'3900',direction:'down'}]};
  await assert.rejects(indices.save(code,input),/待更新/);
  at=new Date('2026-11-18T13:00:57+08:00');
  const saved=await indices.save(code,input);
  assert.equal(saved.armedAt,at.toISOString());
  price='3800';
  at=new Date(+at+22000);
  await indices.tick();
  assert.equal(store.list('events').length,0);
  time='13:01:50';
  at=new Date('2026-11-18T13:01:55+08:00');
  await indices.tick(()=>false);
  assert.equal(store.list('events').length,0);
  await indices.tick();
  assert.equal(store.list('events').length,1);
  assert.equal(store.list('deliveries').length,0);
  at=new Date('2026-11-18T15:10:00+08:00');
  for(const basis of ['market','close'] as const)
    await assert.rejects(indices.save(code,{...input,basis,version:indices.plans()[0].version}),/待更新/);
  store.close();
});

test('港美共同休市沿用最后一次已公布收盘，正常工作日缺失则暂停',async()=>{
  assert.equal(observationTime('H11136','2026-11-18'),Date.parse('2026-11-19T05:00:00+08:00'));
  assert.equal(observationTime('H11136','2026-08-18'),Date.parse('2026-08-19T04:00:00+08:00'));
  assert.equal(observationTime('H11136','2026-12-24'),Date.parse('2026-12-25T02:00:00+08:00'));
  assert.equal(observationTime('H11136','2026-11-26'),Date.parse('2026-11-26T16:00:00+08:00'));
  const store=new Store();
  let at=new Date('2026-12-26T12:00:00+08:00');
  const hk=benchmark('H11136')!;
  const fetchImpl:typeof fetch=async()=>Response.json(body({...row('20261224'),indexCode:hk.code,indexNameCnAll:hk.fullName}));
  const {indices}=createApplication({store,now:()=>at,fetchImpl});
  assert.equal((await indices.board([hk.code])).tapes[0].stale,false);
  at=new Date('2026-12-29T08:00:00+08:00');
  assert.equal((await indices.board([hk.code])).tapes[0].stale,true);
  store.close();
});

test('指数点位支持选择非邮件渠道，跨档合并且只向已确认的渠道发送一次',async()=>{
  const f=fixture();
  const {store,indices}=f;
  try {
    store.put<Channel>('channels',{...channel,kind:'bark',config:{secret:'b'.repeat(24)}});
    await indices.save(code,plan);
    f.advance();
    await indices.tick();
    let payload='';
    let sent=0;
    const app=createApplication({store,now:()=>new Date('2026-11-18T13:00:00Z'),fetchImpl:async(url,options)=>{
      if(String(url)==='https://api.day.app/push'){
        sent++;
        payload=String(options?.body);
      }
      return Response.json({code:200});
    }});
    await app.deliveries.drain();
    await app.deliveries.drain();
    assert.equal(sent,1);
    assert.doesNotMatch(payload,/3800|3600|1000/);
    assert.equal(store.list<Delivery>('deliveries')[0].status,'accepted');
  }finally{store.close();}
});
