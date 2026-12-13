import test from 'node:test';
import assert from 'node:assert/strict';
import type { NewsItem } from '../shared/contracts.ts';
import { newsArchivePage } from './news-archive.ts';
import { Store } from './store.ts';
import { CATALOGUE } from './market.ts';
import { createApplication } from './app.ts';
import { addNewsTopic, removeNewsTopic } from './news-topics.ts';
import type { AddressInfo } from 'node:net';

const instrument = CATALOGUE[0];
const base = {instrumentId:instrument.id};
function item(id:string, date='2026-11-17T02:00:00Z', overrides:Partial<NewsItem>={}):NewsItem {
  return {id,title:`报道 ${id}`,content:'',url:`https://example.com/${id}`,source:'媒体',tier:'media',publishedAt:date,receivedAt:date,instrumentIds:[instrument.id],status:'pending',...overrides};
}
function store() { const store=new Store();store.put('instruments',instrument);return store; }
const analysis:NonNullable<NewsItem['analysis']>={title:'重要分析',summary:'',relevance:5,importance:4,sentiment:'bullish',intensity:3,reason:'',facts:[],promptVersion:'test',model:'test'};

test('topic history has independent cursors and remains available on re-subscribe',()=>{
 const s=store(); const now=new Date('2026-11-18T03:00:00Z');
 try{
  const a=addNewsTopic(s,'ＡＩ 设备',now),b=addNewsTopic(s,'机器人',now);
  assert.throws(()=>addNewsTopic(s,'设备 ai',now),/已关注/);
  s.put('newsItems',item('both-topics',undefined,{instrumentIds:[],topicIds:[a.id,b.id]}));
  s.put('newsItems',item('topic-only',undefined,{instrumentIds:[],topicIds:[a.id]}));
  s.put('newsItems',item('asset-only'));
  const first=newsArchivePage(s,{topicId:'all',limit:'1'},'UTC');
  assert.equal(first.items[0].id,'both-topics');
  assert.ok(first.nextCursor);
  assert.throws(()=>newsArchivePage(s,{topicId:a.id,cursor:first.nextCursor},'UTC'),/翻页位置/);
  assert.deepEqual(newsArchivePage(s,base,'UTC').items.map(i=>i.id),['asset-only']);
  assert.throws(()=>newsArchivePage(s,{...base,topicId:a.id},'UTC'),/请选择一个/);
  removeNewsTopic(s,a.id,a.version);
  assert.throws(()=>newsArchivePage(s,{topicId:a.id},'UTC'),/不存在/);
  assert.throws(()=>newsArchivePage(s,{topicId:'all',cursor:first.nextCursor},'UTC'),/翻页位置/);
  assert.ok(s.get('newsItems','topic-only'));
  const readded=addNewsTopic(s,'ai 设备',now);
  assert.equal(readded.id,a.id);
  assert.throws(()=>removeNewsTopic(s,a.id,a.version),/已更新/);
  assert.deepEqual(newsArchivePage(s,{topicId:readded.id},'UTC').items.map(i=>i.id),['both-topics','topic-only']);
 }finally{s.close();}
});

test('archive HTTP endpoint paginates saved news without enabling workers or calling providers',async()=>{
 const s=store();let outbound=0;
 for(let i=0;i<45;i++)s.put('newsItems',item(`id-${i}`));
 const {app}=createApplication({store:s,fetchImpl:(async()=>{outbound++;throw new Error('No network');}) as typeof fetch});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/news/archive?instrumentId=${encodeURIComponent(instrument.id)}`;
 try {
  const response=await fetch(origin);assert.equal(response.status,200);const first=await response.json();assert.equal(first.items.length,40);assert.ok(first.nextCursor);
  const second=await (await fetch(`${origin}&cursor=${first.nextCursor}`)).json();assert.equal(second.items.length,5);assert.equal(second.nextCursor,null);
  assert.equal((await fetch(`${origin}&fromDate=invalid`)).status,400);assert.equal(outbound,0);assert.equal(s.list('events').length,0);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));s.close();}
});

test('archive filtering reaches older than the recent 200, before limiting the page',()=>{
 const s=store();try {
  s.put('newsItems',item('old','2025-01-01T00:00:00Z',{title:'长期目标报道',analysis,eventId:'old-event'}));
  s.put('newsEvents',{id:'old-event',title:'旧事件',summary:'',itemIds:['old'],instrumentIds:[instrument.id],firstSeenAt:'2025-01-01',updatedAt:'2025-01-01'});
  for(let i=0;i<240;i++)s.put('newsItems',item(`recent-${i}`));
  const result=newsArchivePage(s,{...base,search:'长期',sentiment:'bullish',impact:'strong',toDate:'2025-01-01',limit:'1'},'Asia/Shanghai');
  assert.deepEqual(result.items.map(i=>i.id),['old']);assert.equal(result.events[0]?.id,'old-event');assert.equal(result.nextCursor,null);
  assert.equal(newsArchivePage(s,{...base,sort:'oldest',limit:'1'},'UTC').items[0]?.id,'old');
 }finally{s.close();}
});

test('keyset pagination handles ties and all sorts; later inserts are excluded and filters bind cursors',()=>{
 const s=store();try {
  for(const id of ['b','a','c','d','e'])s.put('newsItems',item(id,`2026-11-17T0${id==='e'?3:2}:00:00Z`,{analysis:{...analysis,importance:id==='c'?5:4}}));
  for(const sort of ['newest','oldest','importance']){
   const expected=newsArchivePage(s,{...base,sort,limit:'100'},'UTC').items.map(i=>i.id);
   let page=newsArchivePage(s,{...base,sort,limit:'2'},'UTC'),ids=page.items.map(i=>i.id);
   const cursor=page.nextCursor!;
   assert.throws(()=>newsArchivePage(s,{...base,sort,search:'changed',cursor},'UTC'),/翻页位置/);
   while(page.nextCursor){page=newsArchivePage(s,{...base,sort,limit:'2',cursor:page.nextCursor},'UTC');ids.push(...page.items.map(i=>i.id));}
   assert.deepEqual(ids,expected);assert.equal(new Set(ids).size,5);
  }
  const first=newsArchivePage(s,{...base,limit:'2'},'UTC');s.put('newsItems',item('new-old','2024-01-01T00:00:00Z'));
  const rest=newsArchivePage(s,{...base,cursor:first.nextCursor!,limit:'100'},'UTC');assert.equal(rest.items.some(i=>i.id==='new-old'),false);
 }finally{s.close();}
});

test('archive uses inclusive local calendar days across DST and rejects invalid queries',()=>{
 const s=store();try {
  s.put('newsItems',item('start','2026-11-01T04:00:00Z'));s.put('newsItems',item('end','2026-11-02T04:59:59Z'));s.put('newsItems',item('outside','2026-11-02T05:00:00Z'));
  const result=newsArchivePage(s,{...base,fromDate:'2026-11-01',toDate:'2026-11-01'},'America/New_York');
  assert.deepEqual(result.items.map(i=>i.id),['end','start']);
  for(const q of [{fromDate:'2026-02-30'},{fromDate:'2026-11-02',toDate:'2026-11-01'},{limit:'101'},{limit:['2']},{sort:'invalid'},{sentiment:'other'},{cursor:'invalid'},{search:['two']}])assert.throws(()=>newsArchivePage(s,{...base,...q},'UTC'));
 }finally{s.close();}
});

test('archive separates assets, retains unreviewed items and applies Apple identity before pagination',()=>{
 const s=store();try {
  const apple={...instrument,id:'apple',market:'us' as const,symbol:'NASDAQ:AAPL',name:'苹果',newsKeywords:['苹果']};s.put('instruments',apple);
  s.put('newsItems',item('fruit',undefined,{title:'苹果丰收',instrumentIds:['apple']}));s.put('newsItems',item('company',undefined,{title:'苹果公司财报',instrumentIds:['apple']}));s.put('newsItems',item('ours',undefined,{analysis}));
  assert.deepEqual(newsArchivePage(s,{instrumentId:'apple',limit:'1'},'UTC').items.map(i=>i.id),['company']);
  assert.equal(newsArchivePage(s,{...base,impact:'unreviewed'},'UTC').items.length,0);
  assert.deepEqual(newsArchivePage(s,base,'UTC').items.map(i=>i.id),['ours']);
 }finally{s.close();}
});

test('scoped archives filter archived code collisions and conflicting notices before filling the page',()=>{
 const s=store();try {
  const index={...instrument,id:'shanghai',market:'cn' as const,type:'index' as const,symbol:'SSE:000001',name:'上证指数',newsKeywords:['上证综指','000001']};
  const fund={...instrument,id:'semis',market:'cn' as const,type:'etf' as const,symbol:'SSE:512480',name:'半导体ETF',newsKeywords:[]};
  s.put('instruments',index);s.put('instruments',fund);
  s.put('newsItems',item('bank','2026-11-18T02:00:00Z',{title:'平安银行(000001):发行债券',instrumentIds:[index.id]}));
  s.put('newsItems',item('index',undefined,{title:'上证综指上涨',instrumentIds:[index.id]}));
  s.put('newsItems',item('other-fund','2026-11-18T02:00:00Z',{title:'半导体ETF博时 (159582): 基金产品资料概要更新',instrumentIds:[fund.id]}));
  s.put('newsItems',item('old-attachment',undefined,{title:'此前已核对的存档',instrumentIds:[fund.id]}));
  for(const [id,expected] of [[index.id,'index'],[fund.id,'old-attachment']]) {
   const page=newsArchivePage(s,{instrumentId:id,limit:'1'},'UTC');
   assert.deepEqual(page.items.map(i=>i.id),[expected]);
   assert.equal(page.nextCursor,null);
  }
  assert.equal(s.list('newsItems').length,4);
 }finally{s.close();}
});

test('crypto archives refill pages after rejecting historical incidental matches and preserve the originals',()=>{
 const s=store();try {
  const btc=CATALOGUE.find(instrument=>instrument.priceId==='BTC-USDT')!;
  const eth={...btc,id:'eth',name:'以太坊',symbol:'OKX:ETHUSDT',priceId:'ETH-USDT'};
  s.put('instruments',btc);s.put('instruments',eth);
  const refs=[btc.id,eth.id];
  s.put('newsItems',item('sol','2026-11-18T06:00:00Z',{title:'Solana exits beta',content:'Solana rose, outpacing Bitcoin and Ether.',instrumentIds:refs,analysis:{...analysis,title:'AI 标题提及 Bitcoin'}}));
  s.put('newsItems',item('bitcoin','2026-11-18T05:00:00Z',{title:'比特币现货 ETF 资金流',instrumentIds:[btc.id]}));
  s.put('newsItems',item('both','2026-11-18T04:00:00Z',{title:'Bitcoin and Ethereum treasury update',instrumentIds:refs}));
  const query={instrumentId:btc.id,limit:'1'};
  const first=newsArchivePage(s,query,'UTC');
  assert.deepEqual(first.items.map(i=>i.id),['bitcoin']);assert.ok(first.nextCursor);
  assert.deepEqual(newsArchivePage(s,{...query,cursor:first.nextCursor},'UTC').items.map(i=>i.id),['both']);
  assert.deepEqual(newsArchivePage(s,{instrumentId:eth.id},'UTC').items.map(i=>i.id),['both']);
  assert.equal(newsArchivePage(s,{...query,search:'Solana exits beta'},'UTC').items.length,0);
  assert.equal(s.list('newsItems').length,3);
  assert.deepEqual(s.get<NewsItem>('newsItems','sol')?.instrumentIds,refs);
 }finally{s.close();}
});
