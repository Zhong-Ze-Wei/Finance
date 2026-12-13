import test from 'node:test';
import assert from 'node:assert/strict';
import {filterNews} from '../web/news-filters.ts';
import type {NewsItem} from '../shared/contracts.ts';
const options={instrumentId:'p',search:'',sentiment:'all',fromDate:'',toDate:'',impact:'all' as const,sort:'newest' as const,timezone:'Asia/Shanghai'};
const item=(id:string,at:string,analysis?:NewsItem['analysis']):NewsItem=>({id,publishedAt:at,receivedAt:at,title:id,source:'Source',url:'https://example.com/'+id,content:'',tier:'media',instrumentIds:['p'],status:analysis?'analyzed':'pending',analysis});
const analysis=(importance:number,intensity:number):NewsItem['analysis']=>({title:'中文',summary:'',relevance:90,importance,intensity,sentiment:'bullish',reason:'',facts:[],promptVersion:'test',model:'test'});
test('news date boundaries follow configured timezone and include the entire ending day',()=>{
 const list=[item('before','2026-11-15T15:59:59Z'),item('start','2026-11-15T16:00:00Z'),item('end','2026-11-16T15:59:59Z'),item('after','2026-11-16T16:00:00Z')];
 assert.deepEqual(filterNews(list,{...options,fromDate:'2026-11-16',toDate:'2026-11-16'}).map(i=>i.id),['end','start']);
 assert.equal(filterNews(list,{...options,fromDate:'2026-11-17',toDate:'2026-11-16'}).length,0);
 assert.equal(filterNews([{...list[1],publishedAt:null}],{...options,fromDate:'2026-11-16'}).length,1);
 assert.equal(filterNews([{...list[1],instrumentIds:['other']}],options).length,0);
});
test('news impact distinguishes unreviewed, applies mean second score, and sorting never mutates input',()=>{
 const list=[item('unknown','2026-11-16T02:00:00Z'),item('high','2026-11-16T01:00:00Z',analysis(90,4)),item('low','2026-11-16T00:00:00Z',analysis(20,1))];
 assert.deepEqual(filterNews(list,{...options,impact:'strong'}).map(i=>i.id),['high']);
 assert.deepEqual(filterNews(list,{...options,impact:'unreviewed'}).map(i=>i.id),['unknown']);
 assert.deepEqual(filterNews(list,{...options,sort:'importance'}).map(i=>i.id),['high','low','unknown']);
 assert.deepEqual(filterNews(list,{...options,sort:'oldest'}).map(i=>i.id),['low','high','unknown']);
 assert.deepEqual(list.map(i=>i.id),['unknown','high','low']);
 assert.equal(filterNews(list,{...options,search:' 中文 ',sentiment:'bullish'}).length,2);
 list[1].analysis!.score2=0;list[2].analysis!.importance=50;
 assert.equal(filterNews(list,{...options,sort:'importance'})[0].id,'low');
});
