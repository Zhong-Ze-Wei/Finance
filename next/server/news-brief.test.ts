import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Instrument, NewsItem } from '../shared/contracts.ts';
import { newsBrief } from '../shared/news-brief.ts';
import { createApplication } from './app.ts';
import { getSettings, saveSettings } from './domain.ts';
import { Store } from './store.ts';

const now = new Date('2026-11-19T05:00:00Z');
const btc: Instrument = {id:'crypto:btc',name:'BTC',symbol:'BINANCE:BTCUSDT',market:'crypto',type:'crypto',currency:'USDT',priceSource:'okx',priceId:'BTC-USDT',newsKeywords:['比特币']};
const etf: Instrument = {id:'cn:etf',name:'半导体ETF',symbol:'SSE:512480',market:'cn',type:'etf',currency:'CNY',priceSource:'sina',priceId:'sh512480',newsKeywords:['半导体']};
function article(id: string, title: string, overrides: Partial<NewsItem> = {}): NewsItem {
  return {id,title,url:`https://example.com/${id}`,source:'媒体',content:'完整正文仅在详情读取',tier:'media',publishedAt:'2026-11-18T04:00:00Z',receivedAt:now.toISOString(),instrumentIds:[btc.id],status:'pending',...overrides};
}

test('home headlines exclude static quote pages and classify confirmed ETF reports separately from sector coverage',()=>{
  assert.equal(newsBrief(article('moomoo','BTC 比特币价格、走势、市值和最新消息 - Moomoo',{source:'Moomoo'}),btc,now),null);
  assert.equal(newsBrief(article('valid','比特币消息：价格和市值双双走低 - Moomoo',{source:'Moomoo'}),btc,now)?.title,'比特币消息：价格和市值双双走低');
  assert.equal(newsBrief(article('old','BTC 交易所调整规则',{publishedAt:'2026-10-01T00:00:00Z'}),btc,now),null);
  assert.equal(newsBrief(article('no-date','BTC 交易所调整规则',{publishedAt:null}),btc,now),null);
  assert.equal(newsBrief(article('direct','半导体ETF（512480）公布分红计划'),etf,now)?.sector,undefined);
  assert.equal(newsBrief(article('other','半导体ETF华夏（588170）半日成交超百亿'),etf,now),null);
  assert.equal(newsBrief(article('broad','半导体ETF盘中集体拉升 百亿资金持续布局科技主线'),etf,now)?.sector,true);
  assert.equal(newsBrief(article('unrelated','新能源ETF集体拉升'),etf,now),null);
});

test('scoped news brief and single article serve stored data only, with history retained when collection is disabled',async()=>{
  const store = new Store();
  const token = 'news-read-only-fixture-key';
  const settings = getSettings(store);
  saveSettings(store,{...settings,news:{...settings.news,enabled:true}});
  store.put('instruments',btc);
  store.put('instruments',etf);
  const lead = article('bitcoin','MARA prices debt offering after Bitcoin sale',{eventId:'bitcoin-sale'});
  const partner = article('second-source','Bitcoin treasury sale reporting from another publisher',{source:'其他媒体',eventId:'bitcoin-sale'});
  store.put('newsItems',lead);
  store.put('newsItems',partner);
  for (let index=0;index<5;index++) store.put('newsItems',article(`dated-${index}`,`BTC related report ${index}`,{publishedAt:`2026-11-17T0${index}:00:00Z`}));
  store.put('newsItems',article('listing','BTC 比特币价格、走势、市值和最新消息',{publishedAt:'2026-11-19T03:00:00Z'}));
  const { app } = createApplication({store,token,now:()=>now,fetchImpl: (async()=>{assert.fail('Stored news reads must not make external calls');})});
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/news/`;
  const read = (route: string, instrumentId = btc.id) => fetch(base+route+`?instrumentId=${encodeURIComponent(instrumentId)}`,{headers:{Authorization:`Bearer ${token}`}});
  try {
    const response = await read('brief');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const {items}=await response.json();
    assert.equal(items.length,3);
    assert.deepEqual(Object.keys(items[0]),['id','title','source','publishedAt']);
    assert.equal(items[0].id,lead.id);
    assert.ok(!items.some((item: {id: string})=>item.id===partner.id || item.id==='listing'));
    assert.equal((await read('items/bitcoin',etf.id)).status,404);
    assert.equal((await fetch(base+`brief?instrumentId=${btc.id}`)).status,401);
    const detail = await (await read('items/bitcoin')).json();
    assert.deepEqual(detail.item,lead);
    assert.equal(detail.related[0].url,partner.url);
    saveSettings(store,{...settings,news:{...settings.news,enabled:false}});
    assert.deepEqual(await (await read('brief')).json(),{items:[]});
    assert.equal((await read('items/bitcoin')).status,200);
    assert.ok((await (await read('archive')).json()).items.some((item: NewsItem)=>item.id==='listing'));
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
