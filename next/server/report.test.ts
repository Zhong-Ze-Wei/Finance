import test from 'node:test';
import assert from 'node:assert/strict';
import type { NewsEvent, NewsItem, Position, Quote } from '../shared/contracts.ts';
import type { ReportSnapshot } from '../shared/report.ts';
import { getSettings, saveSettings } from './domain.ts';
import { createEngine, DEMO_BTC, DEMO_ETF } from './engine.ts';
import { Store } from './store.ts';

test('report period uses local publication time, current holdings and one recent report per event',()=>{
  const store = new Store();
  try {
    const time = new Date('2026-11-18T06:00:00.000Z');
    const settings = getSettings(store);
    saveSettings(store,{...settings,timezone:'Asia/Shanghai',news:{...settings.news,enabled:true}});
    const view = (id:string,instrumentId:string):Position=>({
      id,instrumentId,holdingEnabled:false,quantity:'0',averageCost:'0',direction:'long',thesis:'',account:'',
      createdAt:time.toISOString(),updatedAt:time.toISOString(),version:1,
    });
    store.put('instruments',DEMO_ETF);
    store.put('instruments',DEMO_BTC);
    store.put('positions',view('etf',DEMO_ETF.id));
    store.put('positions',view('btc',DEMO_BTC.id));
    store.put('meta',{id:'board',version:1,order:['btc','etf'],hiddenIds:['etf']});
    const quote:Quote={instrumentId:DEMO_BTC.id,price:'65000',currency:'USDT',asOf:'2026-11-18T05:42:00.000Z',
      receivedAt:time.toISOString(),source:'fixture',quality:'demo'};
    store.put('quotes',{...quote,id:quote.instrumentId});
    function news(id:string,eventId:string,publishedAt:string,instrumentId=DEMO_BTC.id,content='比特币更新摘要') {
      const item:NewsItem={id,eventId,title:id,content,url:`https://example.test/${id}`,source:'来源',tier:'media',
        publishedAt,receivedAt:time.toISOString(),instrumentIds:[instrumentId],status:'analyzed',
        analysis:{title:id,summary:'分析摘要',relevance:80,importance:70,sentiment:'neutral',intensity:0,reason:'',facts:[],promptVersion:'test',model:'test'}};
      store.put('newsItems',item);
      store.put<NewsEvent>('newsEvents',{id:eventId,title:'事件旧标题',summary:'此前摘要',itemIds:[id],instrumentIds:[instrumentId],
        firstSeenAt:time.toISOString(),updatedAt:time.toISOString()});
    }
    news('周内新闻','week','2026-11-17T15:59:59.999Z');
    news('昨日较早报道','same','2026-11-17T16:00:00.000Z');
    news('今日最新报道','same','2026-11-18T05:30:00.000Z');
    news('SOL仅作性能比较','unrelated','2026-11-18T05:50:00.000Z',DEMO_BTC.id,'Solana gained 7%, outpacing Bitcoin and Ether.');
    news('未关注资产','other','2026-11-18T05:45:00.000Z','unwatched');
    news('未来报道','future','2026-11-18T06:00:00.001Z');
    const engine=createEngine(store,{now:()=>time});
    const daily=engine.report(false,true);
    const snapshot = daily.evidence.snapshot as ReportSnapshot;
    assert.deepEqual(snapshot.assets.map(asset=>[asset.id,asset.hidden]),[['btc',false],['etf',true]]);
    assert.deepEqual(snapshot.news?.map(item=>item.title),['今日最新报道']);
    assert.match(daily.body,/行情时间 11\/18 13:42/);
    assert.doesNotMatch(daily.body,/此前摘要|周内新闻|未关注资产|未来报道|昨日较早报道/);
    const weekly=engine.report(false,true,time,'weekly');
    assert.deepEqual((weekly.evidence.snapshot as ReportSnapshot).news?.map(item=>item.title),['今日最新报道','周内新闻']);
    assert.equal(store.list('events').length,0);
    saveSettings(store,{...settings,news:{...settings.news,enabled:false}});
    const disabled=engine.report(false,true);
    assert.equal((disabled.evidence.snapshot as ReportSnapshot).news,null);
    assert.doesNotMatch(disabled.body,/相关新闻/);
  } finally { store.close(); }
});
