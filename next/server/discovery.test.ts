import test from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {once} from 'node:events';
import type {Channel,Delivery,EventRecord} from '../shared/contracts.ts';
import {type DiscoveryRow} from '../shared/discovery.ts';
import {type SavedScreen,templates,atom} from '../shared/screen.ts';
import {examples} from '../shared/screen-draft.ts';
import {MarketBook} from './discovery/book.ts';
import {Store} from './store.ts';
import {createApplication} from './app.ts';
import {createDeliveryService} from './notifications.ts';
import {parseHistory,parseCloses,parseShanghai,loadShanghai,loadUniverse,loadHistory,DataError} from './discovery/sources.ts';
import {parseSecondary} from './discovery/secondary.ts';
import {priceFactors,aligned,benchmarkId,matchesListing} from './discovery/factors.ts';
import {mergeHistory,slotAt,provisionalDirectory,afterReviewTime} from './discovery/update.ts';
import {calendarConflicts} from './discovery/calendar.ts';
import {readSpec} from './discovery/spec.ts';
import {compile} from './discovery/expression.ts';
import {draftScreen,simpleDraft} from './discovery/draft.ts';
import {screen,evaluate} from './discovery/screener.ts';
import {observation} from './observation.ts';
import {reviewChange,screenTick,deliveryDue,saveSubscription,viewSubscription} from './discovery/subscriptions.ts';

const row=(code:string,amount:number,benchmark='沪深300指数',price=1):DiscoveryRow=>({
  name:'样本'+code,code,category:'broad',venue:code.startsWith('5')?'SSE':'SZSE',available:true,values:{med20:amount,price,dd252:-16,above60:3,fee:.24,rank756:17},
  benchmark,issues:[],trail:[1,2],comparable:900,
});
const day=(i:number)=>'2026-12-'+String(i).padStart(2,'0');
const at=(i:number,hour=12)=>new Date(day(i)+'T'+String(hour).padStart(2,'0')+':00:00.000Z');
function publish(b:MarketBook,i:number,rows:DiscoveryRow[],complete=true) {
  const counts={listed:rows.length,total:rows.length,priced:rows.length};
  return b.publish({day:day(i),universe:rows.length,coverage:1,venues:{SSE:counts,SZSE:counts},
    mapped:rows.length,actions:rows.length,adjusted:rows.length,baseDays:[day(i-2),day(i-1),day(i)],
    calendarFrom:'2021-01-01',calendarTo:'2026-12-31',problems:[],complete},rows,at(i));
}
const standard=()=>structuredClone(templates[0].spec);
const saved=():SavedScreen=>({id:'a',version:1,name:'观察',createdAt:at(7).toISOString(),updatedAt:at(7).toISOString(),spec:{...standard(),where:atom('med20','gte',100)}});
const destination:Channel={id:'notify',enabled:true,version:1,name:'隔离测试',kind:'email',config:{to:'test@example.invalid',preview:false}};
const options={screenVersion:1,version:0,mode:'change',enabled:true,channelIds:['notify'],versions:{notify:1},quiet:true,hour:21,afterDays:2,changes:['entered','left','replaced','retained','restored']};
function setup(){
  const s=new Store();
  const b=new MarketBook();
  const f=saved();
  s.put('channels',destination);
  s.put('screens',f);
  const sub=saveSubscription(s,f,options,at(7));
  return {s,b,sub,f};
}
test('历史数据拒绝串码、长度错误和未来数据，份额换算与补缺不改变价格口径',()=>{
  const packet={data:{market:1,code:'510300',dktotal:4,klines:[
    '2026-12-07,1,1,1,1,500,50000','2026-12-08,1,3,2,1,10,10','2026-12-09,1,2,2,1,200,30000','2026-12-10,1,1,1,1,1,100',
  ]}};
  const history=parseHistory(JSON.stringify(packet),'sh510300',day(9));
  assert.equal(history.rows.length,2);assert.equal(history.rejected,1);
  assert.equal(history.rows[0].volume,50000);
  assert.throws(()=>parseHistory(JSON.stringify(packet),'sz510300',day(9)));
  assert.equal(aligned(history.rows,[day(7),day(8),day(9)]).length,1);
  assert.equal(calendarConflicts(history.rows,day(7),day(9)).length,1);
  const sh=JSON.stringify({pageHelp:{total:1,data:[{STAT_DATE:day(9),SEC_CODE:'510300',SEC_NAME:'样本',TOT_VOL:'1,234.00'}]}});
  assert.equal(parseShanghai(sh,day(9))[0].shares,12340000);
  assert.throws(()=>parseShanghai(sh,day(8)));
  assert.equal(parseCloses('v_sh510300="~foo~510300"',['sh510300'],day(9)).size,0);
  assert.equal(slotAt(+at(10,13)),'2026-12-10@1245');
  const newTail={...history,rows:history.rows.slice(-1)};
  assert.equal(mergeHistory(history,newTail).rows.length,2);
  assert.equal(mergeHistory(history,newTail,true).rows.length,1);
});
test('目录断线仅重试一次，成功后仍须核对交易日',async()=>{
  const failure=new TypeError('fetch failed',{cause:Object.assign(new Error(),{code:'ETIMEDOUT'})});
  const result=(date:string)=>new Response(JSON.stringify({pageHelp:{total:1,data:[
    {SEC_CODE:'510300',SEC_NAME:'测试',STAT_DATE:date,TOT_VOL:'120'}
  ]}}));
  let attempts=0;
  const rows=await loadShanghai(day(7),{fetchImpl:async()=>{
    if(!attempts++)throw failure;
    return result(day(7));
  }});
  assert.equal(attempts,2);
  assert.equal(rows[0].shares,1_200_000);
  attempts=0;
  await assert.rejects(loadShanghai(day(7),{fetchImpl:async()=>{attempts++;throw failure;}}),/上交所目录连接中断/);
  assert.equal(attempts,2);
  attempts=0;
  await assert.rejects(loadShanghai(day(7),{fetchImpl:async()=>{attempts++;return result(day(8));}}),/日期|交易日/);
  assert.equal(attempts,1);
});
test('双栈连接检查各地址的失败原因，证书错误、未知原因或只有连接拒绝时不重试',async()=>{
  for(const [codes,expected] of [
    [['ENETUNREACH','ETIMEDOUT','EHOSTUNREACH'],2],
    [['ECONNREFUSED','ENETUNREACH'],1],
    [['ETIMEDOUT','CERT_HAS_EXPIRED'],1],
    [['ECONNRESET','OTHER'],1],
  ] as const) {
    const cause=Object.assign(new AggregateError(codes.map(code=>({code}))),{code:codes[0]});
    let attempts=0;
    await assert.rejects(loadShanghai(day(7),{fetchImpl:async()=>{
      attempts++;
      throw new TypeError('fetch failed',{cause});
    }}),expected===2?/上交所目录连接中断/:/fetch failed/);
    assert.equal(attempts,expected);
  }
});
test('目录遇到限流、禁止访问、证书错误或主动中止时立即停止，行情逐条采集不增发请求',async()=>{
  for(const status of [429,403,500]) {
    let calls=0;
    await assert.rejects(loadShanghai(day(7),{fetchImpl:async()=>{calls++;return new Response('',{status});}}),
      (e:unknown)=>e instanceof DataError&&e.status===status);
    assert.equal(calls,1);
  }
  let calls=0;
  const fail=async()=>{calls++;throw new TypeError('lost',{cause:{code:'ECONNRESET'}});};
  await assert.rejects(loadHistory('sh000001',{fetchImpl:fail}),/lost/);
  assert.equal(calls,1);
  const controller=new AbortController();
  const task=loadShanghai(day(7),{fetchImpl:fail,signal:controller.signal});
  setImmediate(()=>controller.abort());
  await assert.rejects(task,{name:'AbortError'});
  assert.equal(calls,2);
  await assert.rejects(loadShanghai(day(7),{fetchImpl:async()=>{
    calls++;throw new TypeError('certificate',{cause:{code:'CERT_HAS_EXPIRED'}});
  }}),/certificate/);
  assert.equal(calls,3);
});
test('一个来源拒绝后中止另外两份目录的下载和等待重试',async()=>{
  const others:AbortSignal[]=[];
  await assert.rejects(loadUniverse(day(7),{fetchImpl:async(url,init)=>{
    if(String(url).includes('query.sse.com.cn'))return new Response('',{status:403});
    others.push(init!.signal!);
    throw new TypeError('lost',{cause:{code:'ETIMEDOUT'}});
  }}),e=>e instanceof DataError&&e.status===403);
  assert.equal(others.length,2);
  assert(others.every(signal=>signal.aborted));
});
test('晚到的目录只能沿用相邻交易日名单，份额与已发布的原始目录不能被覆盖',()=>{
  const b=new MarketBook();
  try{
    assert.equal(afterReviewTime(Date.parse(day(7)+'T12:44Z'),day(7)),false);
    assert.equal(afterReviewTime(Date.parse(day(7)+'T12:45Z'),day(7)),true);
    assert.equal(afterReviewTime(+at(8,1),day(7)),true);
    const one={day:day(7),received:at(7).toISOString(),sh:1,sz:0,
      funds:[{code:'510300',name:'测试',venue:'SSE' as const,shares:3000,shareDay:day(7)}]};
    b.saveDirectory(one);
    const temp=provisionalDirectory(b,day(8),day(7));
    assert.equal(temp?.provisionalFrom,day(7));
    assert.equal(temp?.funds[0].shares,undefined);
    assert.equal(b.directory(day(8)),undefined);
    assert.equal(provisionalDirectory(b,day(9),day(8)),undefined);
    assert.deepEqual(b.directory(day(7)),one);
  }finally{b.close();}
});
test('重试和次日仍以最近完整目录核对各市场，另一市场扩容不能遮住缺报',()=>{
  const b=new MarketBook();
  try{
    const entry=(i:number,sse:number,szse:number,complete:boolean)=>{
      const counts=(n:number)=>({total:n,priced:n,listed:n});
      const total=sse+szse;
      b.publish({day:day(i),universe:total,coverage:1,venues:{SSE:counts(sse),SZSE:counts(szse)},
        mapped:total,actions:total,adjusted:total,baseDays:[day(i-1),day(i)],calendarFrom:day(1),calendarTo:day(11),
        problems:complete?[]:['目录数量异常减少'],complete},[],at(i));
    };
    entry(7,700,500,true);
    assert.equal(b.directoryShrank(day(8),665,475),false);
    assert.equal(b.directoryShrank(day(8),740,460),true);
    entry(8,740,460,false);
    assert.equal(b.directoryShrank(day(8),740,460),true);
    assert.equal(b.directoryShrank(day(9),740,460),true);
    entry(9,800,540,true);
    assert.equal(b.directoryShrank(day(10),700,500),true);
    assert.equal(b.directoryShrank(day(8),700,500),false);
  }finally{b.close();}
});
test('备用日线按前收参考校正份额折算，保留原价，不凭空产生分红',()=>{
  const result=parseSecondary(JSON.stringify([{code:'cn_512480',status:0,hq:[
    ['2026-07-03','1','1.01','.01','1%','1','1.02','123','12'],
    ['2026-07-02','2','2','0','0%','2','2','200','18'],
  ]}]),['sh512480'],'2026-07-03').get('sh512480')!;
  assert.equal(result.history?.value.rows[0].close,2);
  assert.equal(result.adjusted?.value.rows[0].close,1);
  assert.equal(result.actions,undefined);
});
test('相对指数比较只接受核对过的准确名称和对应代码，保留双市场代码',()=>{
  assert.equal(benchmarkId('创业板指数(价格)'),'sz399006');
  assert.equal(benchmarkId('中证银行指数'),'sz399986');
  assert.equal(benchmarkId('沪深300增强'),undefined);
  assert.equal(benchmarkId('constructor'),undefined);
  assert.equal(matchesListing('sh000300','399300'),true);
  assert.equal(matchesListing('sh000300','399905'),false);
  assert.equal(matchesListing('sh000903','399903'),true);
});
test('长期、趋势、回归因子不使用未来值，短历史保持未知',()=>{
  const flat=Array(2520).fill(10);
  assert.equal(priceFactors(flat).rank2520,50);
  assert.equal(priceFactors(flat.slice(1)).rank2520,undefined);
  assert.equal(priceFactors(flat).z60,undefined);
  const close=[...Array(20).fill(10),9,9,11,11];
  assert.equal(priceFactors(close.slice(0,-1)).trend,-1);
  assert.equal(priceFactors(close).turn,0);
  assert.equal(priceFactors(close).trend,1);
  const regression=Array.from({length:60},(_,i)=>10+i*.03+(i%2)*.01);
  assert.ok(priceFactors([...regression,6]).z60!<0);
  assert.equal(priceFactors([...regression,6]).fit60,priceFactors([...regression,30]).fit60);
});
test('公式拒绝非法单位、代码、循环引用、未知字段及超预算条件，缺失经过排除仍为未知',()=>{
  for(const t of templates)assert.deepEqual(readSpec(t.spec),t.spec);
  const formula=(formula:string)=>[{name:'因子',key:'f_test',formula}];
  const score=compile(formula('abs(dd252) / vol60'));
  assert.equal(score({dd252:-15,vol60:12}).f_test,1.25);
  assert.equal(score({dd252:-15,vol60:0}).f_test,undefined);
  for(const f of ['med20 + fee','fetch(1)','price.constructor','process.env','f_test+1','1e999'])assert.throws(()=>compile(formula(f)),f);
  for(const where of [{field:'constructor',op:'eq',value:0},{any:[]},{all:Array(55).fill(atom('price','gt',0))},{during:{days:22,atLeast:1,where:atom('price','gt',1)}}])
    assert.throws(()=>readSpec({...standard(),where}));
  assert.equal(evaluate({not:atom('fee','lt',.3)},()=>undefined),null);
  assert.equal(evaluate({any:[atom('fee','lt',.3),atom('price','gte',1)]},k=>k==='price'?1:undefined),true);
});
test('多日筛选固定历史版本，回放不读后来修订，缺失与未进入排名分开',()=>{
  const b=new MarketBook();
  try {
    const a=row('510300',500),c=row('159919',400),e=row('510500',250,'中证500指数');
    const old=publish(b,7,[a,c,e]);
    assert.equal(old.id,publish(b,7,[a,c,e]).id);
    assert.equal(old.id,publish(b,7,[a],false).id);
    const next=publish(b,8,[c,a,e]);
    const spec=readSpec({...standard(),where:{during:{days:2,atLeast:2,where:atom('med20','gte',300)}}});
    assert.equal(screen(b,b.snapshot(old.id)!,spec).uncertainCodes.size,2);
    const ranked=screen(b,b.snapshot(next.id)!,spec);
    assert.equal(ranked.groups.length,1);assert.equal(ranked.groups[0].count,2);
    assert.equal(ranked.groups[0].representative.code,'510300');
    assert.equal(ranked.explain('510500')?.result,false);
    b.publish({...old,day:day(7)},[row('510300',50)],at(9));
    assert.equal(screen(b,b.snapshot(next.id)!,spec).groups[0].count,2);
    const top=screen(b,b.snapshot(next.id)!,readSpec({...standard(),group:false,top:{n:1,by:'index'}}));
    assert.equal(top.groups.length,2);
    assert.match(top.explain(c.code)!.unknown.join(''),/排名/);
  }finally{b.close();}
});
test('多日回放越过最近百条修订，保留当时能见的公式值与缺失状态',()=>{
  const b=new MarketBook();
  try{
    const x=row('510300',500),y=row('159919',200);
    const missing=row('510500',110,'中证500指数');
    delete missing.values.dd252;
    publish(b,7,[x,y,missing]);
    const ref=publish(b,8,[x,y,{...missing,values:{dd252:-16,med20:120}}]);
    const spec=readSpec({...standard(),formulas:[{key:'f_depth',name:'距高点',formula:'abs(dd252)'}],
      where:{during:{days:2,atLeast:2,where:{field:'f_depth',op:'gte',value:10}}}});
    const visible=b.snapshot(ref.id)!;
    const late=row('510300',5);late.values.dd252=-1;
    for(let i=0;i<105;i++)publish(b,8,[{...late,values:{...late.values,med20:i}}]);
    publish(b,7,[late]);
    for(let i=0;i<2;i++){
      const result=screen(b,visible,spec);
      assert.equal(result.groups[0].count,2);
      assert.ok(result.uncertainCodes.has(missing.code));
      assert.equal(result.uncertainCodes.size,1);
    }
  }finally{b.close();}
});
test('常用中文请求离线可解释，AI 只生成有界条件，缺字段不能删去后执行',async()=>{
  for(const phrase of examples)assert.ok(simpleDraft(phrase)?.spec,phrase);
  const d=simpleDraft(examples[0])!.spec!;
  assert.deepEqual(d.where,{all:[atom('above60','gte',2),atom('dd252','lte',-15),atom('med20','gt',3000)]});
  const m=simpleDraft('成交额中位数大于1.2亿')!.spec!;
  assert.deepEqual(m.where,{all:[atom('med20','gt',12000)]});
  assert.equal(simpleDraft('一年回撤超过20%，并且必须神秘指标合格'),undefined);
  let requests=0;
  const answer=(v:unknown)=>({complete:async()=>{requests++;return {model:'offline',content:JSON.stringify({assumptions:[],issues:[],spec:v})};}});
  for(const s of ['回撤超过20%同时估值低','资金净流入','开通订阅发邮件','港股ETF'])assert.equal((await draftScreen({prompt:s},answer(d))).spec,undefined);
  assert.equal(requests,0);
  assert.deepEqual((await draftScreen({prompt:'复杂条件',method:'ai'},answer(d))).spec,d);
  await assert.rejects(()=>draftScreen({prompt:'复杂条件',method:'ai'},answer({...d,channelIds:['x']})),/未通过/);
});
test('首次不发、静默到八点、同日修订和重跑不重复发送，停订阻止队列外发',async()=>{
  const {s,b,sub,f}=setup();
  try {
    publish(b,7,[row('510300',700)]);
    screenTick(b,s,at(7));
    assert.equal(viewSubscription(s,f.id).latest?.mode,'baseline');
    assert.equal(s.list('events').length,0);
    publish(b,8,[row('159919',800),row('510300',500)]);
    screenTick(b,s,at(8,15));
    assert.equal(viewSubscription(s,f.id).latest?.changes[0].kind,'replaced');
    assert.equal(viewSubscription(s,f.id).due,at(9,0).toISOString());
    screenTick(b,s,at(9,0));screenTick(b,s,at(9,1));
    assert.equal(s.list<Delivery>('deliveries').length,1);
    publish(b,8,[row('159919',804),row('510300',500)]);
    screenTick(b,s,at(9,3));
    assert.equal(s.list('events').length,1);
    assert.equal(s.list<EventRecord>('events')[0].kind,'report');
    assert.equal(deliveryDue(at(8),{...sub,mode:'weekly'},day(8)),at(11,13).toISOString());
    saveSubscription(s,f,{...options,enabled:false,version:1},at(9));
    const service=createDeliveryService({store:s,now:()=>at(9,13),isDemo:()=>false,canDeliver:()=>true,
      transportFactory:(()=>{throw new Error('must not call transport');}) as never});
    await service.drain();
    assert.match(s.list<Delivery>('deliveries')[0].lastError!,/已取消/);
  }finally{s.close();b.close();}
});
test('缺报价、旧渠道和重复调度不会误判退出，恢复与有效退出分开',()=>{
  const {s,b,f}=setup();
  try{
    publish(b,7,[row('510300',800)]);screenTick(b,s,at(7));
    publish(b,8,[{...row('510300',700),available:false}]);screenTick(b,s,at(8));
    assert.equal(viewSubscription(s,f.id).latest?.held,1);
    assert.equal(s.list('events').length,0);
    publish(b,9,[row('510300',400)]);screenTick(b,s,at(9));
    assert.equal(viewSubscription(s,f.id).latest?.changes[0].kind,'restored');
    publish(b,10,[row('510300',40)]);screenTick(b,s,at(10));
    assert.equal(viewSubscription(s,f.id).latest?.changes[0].kind,'left');
    s.put('channels',{...destination,version:2});
    assert.ok(viewSubscription(s,f.id).blocked);
    assert.throws(()=>saveSubscription(s,f,{...options,version:1},at(11)),/收件配置/);
    publish(b,11,[row('510300',900)],false);screenTick(b,s,at(11));
    assert.equal(s.list('events').length,2);
  }finally{s.close();b.close();}
});

test('变化手动复核按原记录和七日到期日统计，修订不继承旧版的复核',()=>{
  const {s,b,f}=setup();
  try{
    publish(b,7,[row('510300',50)]);screenTick(b,s,at(7));
    const initial=viewSubscription(s,f.id).latest!;
    assert.throws(()=>reviewChange(s,f.id,initial.id,at(7)),/没有需要复核/);
    publish(b,8,[row('510300',400)]);
    assert.equal(observation(s,at(8),1,b).screens?.waiting,1);
    screenTick(b,s,at(8));
    const first=viewSubscription(s,f.id).latest!;
    assert.equal(observation(s,at(8),1,b).totals['screen.changed'],1);
    assert.equal(observation(s,at(8),1,b).screens?.current,1);
    assert.throws(()=>reviewChange(s,'other',first.id,at(8)),/找不到/);
    assert.throws(()=>reviewChange(s,f.id,first.id,at(7)),/记录时间/);
    assert.equal(reviewChange(s,f.id,first.id,at(9)).reviewedAt,at(9).toISOString());
    assert.equal(reviewChange(s,f.id,first.id,at(10)).reviewedAt,at(9).toISOString());
    assert.equal(observation(s,at(14),7,b).totals['screen.due7d'],undefined);
    assert.equal(observation(s,at(15),1,b).totals['screen.reviewed7d'],1);
    publish(b,8,[row('510300',405)]);
    assert.equal(observation(s,at(9),7,b).screens?.waiting,1);
    screenTick(b,s,at(9));
    const second=viewSubscription(s,f.id).latest!;
    assert.notEqual(second.id,first.id);
    assert.equal(second.reviewedAt,undefined);
    reviewChange(s,f.id,second.id,at(17));
    const view=observation(s,at(17),30,b);
    assert.equal(view.totals['screen.due7d'],1);
    assert.equal(view.totals['screen.reviewed7d'],undefined);
    assert.equal(view.totals['screen.reviewed'],1);
    assert.equal(view.totals['screen.changed'],1);
    s.put('channels',{...destination,version:2});
    assert.equal(observation(s,at(17),30,b).screens?.blocked,1);
    assert.equal(s.list('events').length,1);
  }finally{s.close();b.close();}
});
test('独立邮箱回执只执行一次，不把本地规则事件当测试',async()=>{
  const {s,b}=setup();
  try{
    publish(b,7,[row('510300',50)]);screenTick(b,s,at(7));
    publish(b,8,[row('510300',200)]);screenTick(b,s,at(8));screenTick(b,s,at(8));
    const sent:string[]=[];
    const transportFactory=()=>({sendMail:async(m:{to:string;text:string})=>{
      assert.equal(m.to,'test@example.invalid');sent.push(m.text);return {messageId:'stub',rejected:[]};
    },close:()=>{}});
    const service=createDeliveryService({store:s,isDemo:()=>false,now:()=>at(8),transportFactory:transportFactory as never});
    await service.drain();await service.drain();
    assert.equal(sent.length,1);assert.match(sent[0],/新入选/);
    assert.equal(s.list<Delivery>('deliveries')[0].status,'accepted');
  }finally{s.close();b.close();}
});
test('私有发现 API 对照手配、草稿与保存版本，受限令牌与不同工作区均不能读取订阅',async()=>{
  const market=new MarketBook();
  const token='only-authorized-test-workspace-1234';
  const alert='only-for-alerts-1234567890';
  publish(market,7,[row('510300',5000),row('159919',3400),row('510500',50,'中证500指数')]);
  const work=async()=>{
    const store=new Store();
    const {app}=createApplication({store,market,token,alertApiToken:alert,now:()=>at(7)});
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/v1';
    const call=async(path:string,method='GET',body?:unknown,key=token,status=200)=>{
      const response=await fetch(url+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
      const data=await response.json() as any;
      assert.equal(response.status,status,path+' '+JSON.stringify(data).slice(0,120));return data;
    };
    return {store,call,close:()=>{server.close();store.close();}};
  };
  const a=await work(),c=await work();
  try {
    await a.call('/discovery/catalog','GET',undefined,'',401);
    await a.call('/discovery/catalog','GET',undefined,alert,403);
    const explore={strategy:'low',page:1,size:5};
    await a.call('/discovery/opportunities','POST',explore,alert,403);
    await a.call('/discovery/opportunities','POST',{...explore,size:48},token,422);
    const overview=await a.call('/discovery/opportunities','POST',explore);
    assert.equal(overview.counts.low,1);
    assert.equal(overview.groups[0].count,2);
    const plan={name:'等企稳',spec:{...templates[1].spec,group:false,query:'510300'}};
    await a.call('/screens','POST',{...plan,subscription:options},token,422);
    assert.deepEqual(await a.call('/screens'),[]);
    const request={...plan,subscription:{...options,mode:'record',channelIds:[]}};
    const started=await a.call('/screens','POST',request,token,201);
    await a.call('/screens','POST',request,token,409);
    const wait=(await a.call('/screens?summary=waiting'))[0];
    assert.equal(wait.tracking.phase,'baseline');
    assert.equal(wait.progress.checks.filter((x:any)=>x.result).length,3);
    assert.equal(wait.progressDay,day(7));
    assert.equal(a.store.list('deliveries').length,0);
    assert.deepEqual(await c.call('/screens?summary=waiting'),[]);
    await a.call('/screens/'+started.id+'?version=1','DELETE');
    const draft=await a.call('/discovery/drafts','POST',{prompt:examples[0]});
    assert.equal(draft.availability.count,1);
    assert.deepEqual(await a.call('/screens'),[]);
    const manual=await a.call('/discovery/preview','POST',{spec:draft.spec});
    const code=manual.groups[0].representative.code;
    assert.equal(code,'510300');
    const explain='/discovery/runs/'+manual.runId+'/explain/'+code;
    assert.ok((await a.call(explain)).included);
    await c.call(explain,'GET',undefined,token,410);
    const id=(await a.call('/screens','POST',{name:'低位',spec:draft.spec},token,201)).id;
    const path='/screens/'+id;
    assert.deepEqual((await a.call(path+'/runs','POST',{})).groups,manual.groups);
    const sub=await a.call(path+'/subscription','PUT',{...options,mode:'record',channelIds:[],versions:{}});
    assert.equal(sub.latest.matched,manual.total);assert.equal(a.store.list('events').length,0);
    const summary=(await a.call('/screens?summary=1'))[0].tracking;
    assert.equal(summary.phase,'baseline');
    assert.equal(summary.matched,manual.total);assert.equal(summary.changed,0);
    assert.equal(summary.channelIds,undefined);assert.equal(summary.active,true);
    assert.equal((await a.call('/screens'))[0].tracking,undefined);
    assert.deepEqual(await c.call('/screens?summary=1'),[]);
    const beforeReview=sub.latest.id;
    await a.call(path+'/changes/'+encodeURIComponent(beforeReview)+'/review','PUT',{},token,409);
    const fixture={...sub.latest,id:id+':review',mode:'compared',changes:[{kind:'entered',code:'510300',name:'样本'}]};
    a.store.put('screenChanges',fixture);
    const review=path+'/changes/'+encodeURIComponent(fixture.id)+'/review';
    await c.call(review,'PUT',{},token,404);
    await a.call(review,'PUT',{},alert,403);
    await a.call(review,'PUT',{reviewedAt:'2030'},token,422);
    assert.equal((await a.call(review,'PUT',{})).reviewedAt,at(7).toISOString());
    assert.equal((await a.call(path+'/changes')).find((v:{id:string})=>v.id===fixture.id).reviewedAt,at(7).toISOString());
    await a.call('/discovery/preview','POST',{spec:draft.spec,page:2});
    const samples=(await a.call('/observation?days=7')).totals;
    assert.equal(samples['screen.previews'],3);
    assert.equal(samples['screen.eligible'],6+overview.eligible);
    assert.equal(samples['screen.matched'],4+overview.matched);
    assert.equal(samples['screen.empty'],0);
    await c.call(path+'/changes','GET',undefined,token,404);
    await c.call(path+'/runs','POST',{},token,404);
    await a.call(path,'PATCH',{version:1,name:'改版',spec:draft.spec});
    assert.equal((await a.call(path+'/versions')).length,2);
    assert.equal((await a.call(path+'/subscription')).subscription,undefined);
    await a.call(path,'PATCH',{version:1,name:'冲突',spec:draft.spec},token,409);
    await a.call(path+'?version=2','DELETE');
    assert.equal(a.store.list('screenChanges').length,0);
  }finally{a.close();c.close();market.close();}
});
