import test from 'node:test';
import assert from 'node:assert/strict';
import type { NewsItem } from '../shared/contracts.ts';
import { groupNewsItems, bundleSimilarHeadlines, groupedNewsSources } from '../shared/news-groups.ts';

function article(id: string, patch: Partial<NewsItem> = {}): NewsItem {
  return { id, url: `https://news.google.com/rss/articles/${id}`, title: '比特币暴跌之后迎转机？四年周期规律指向未来数月反弹行情', content: '比特币暴跌之后迎转机？四年周期规律指向未来数月反弹行情 金融界', source: '金融界', tier: 'media', publishedAt: '2026-11-16T00:04:00Z', receivedAt: '2026-11-16T01:00:00Z', instrumentIds: ['btc'], status: 'pending', ...patch };
}

test('presentation bundles syndicated long headlines, retains every record and does not merge changed facts or assigned events',()=>{
 const title='行业ETF风向标丨科创半导体ETF华夏（588170）半日成交达50亿元，多只互联网指数涨幅超1%';
 const a=article('a',{title:title+' - Sohu',source:'Sohu'}),b=article('b',{title:title+' - www.mrjjxw.com',source:'www.mrjjxw.com'}),c=article('c',{title:title.slice(0,-2)+' - 21财经',source:'21财经'});
 const input=[a,b,c],snapshot=JSON.stringify(input);
 const grouped=bundleSimilarHeadlines(groupNewsItems(input));
 assert.equal(grouped.size,1);assert.match([...grouped.keys()][0],/^headline:/);assert.equal([...grouped.values()][0].length,3);assert.equal(JSON.stringify(input),snapshot);
 for(const patch of [{title:title+' - correction'},{title:title+' correction'},{title:title.replace('50亿元','60亿元')},{publishedAt:'2026-11-18T00:00:00Z'},{publishedAt:null},{eventId:'independent-event'}]){
  assert.equal(bundleSimilarHeadlines(groupNewsItems([a,article('d',patch)])).size,2);
 }
 assert.equal(bundleSimilarHeadlines(groupNewsItems([a,article('e',{...b,eventId:'separate'})])).size,2);
});

test('same-timestamp syndicated index headlines and labeled company reposts collapse with all originals',()=>{
 const title='市场早盘走势分化，上证50指数上涨0.22%，1只相关ETF半日成交超5亿元';
 const a=article('a',{title:title+' - Sohu',source:'Sohu'});
 const b=article('b',{title:title+' - 凤凰网',source:'凤凰网'});
 const company='视源股份：公司未布局短视频、短剧相关业务_公司新闻';
 const ticker='视源股份(002841.SZ)：未布局短视频、短剧相关业务_公司新闻_财经';
 const source='证券之星';
 const excerpt=(id:string,headline:string,date:string)=>article(id,{title:`${headline} - ${source}`,content:`${headline} ${source}`,source,publishedAt:date});
 const c=excerpt('c',company,'2026-11-17T10:30:22Z'), d=excerpt('d',ticker,'2026-11-17T09:16:41Z');
 const groups=bundleSimilarHeadlines(groupNewsItems([a,b,c,d]));
 assert.deepEqual([...groups.values()].map(group=>group.map(item=>item.id)),[['a','b'],['c','d']]);
 for(const other of [
  {...d,title:d.title.replace('002841','002842'),content:d.content.replace('002841','002842')},
  {...d,title:d.title.replace('未布局','已布局'),content:d.content.replace('未布局','已布局')},
  {...d,content:d.content+' 另有正式文件说明重大业务进展。'},
  {...d,publishedAt:'2026-11-18T09:16:41Z'},
 ]) {
  assert.equal(bundleSimilarHeadlines(groupNewsItems([excerpt('other',ticker,'2026-11-17T10:30:22Z'),other])).size,2);
 }
 const n='行业ETF风向标丨盘中科技板块多只指数延续上涨，科创半导体ETF成交额创近期新高，单日涨幅达';
 assert.equal(bundleSimilarHeadlines(groupNewsItems([article('price-a',{title:n+'1'}),article('price-b',{title:n+'10'})])).size,2);
});

test('news list collapses identical short excerpts behind different aggregate URLs without losing either link', () => {
  const first = article('first'), second = article('second');
  const groups = groupNewsItems([first, second]);
  assert.equal(groups.size, 1);
  assert.deepEqual([...groups.values()][0].map(item => item.url), [first.url, second.url]);
  assert.notEqual(first.id, second.id);
});

test('source details retain stored syndication links and prefer titled originals for duplicate URLs',()=>{
  const duplicate=article('duplicate',{source:'第二媒体',title:'另一份原始报道'});
  const extra={url:'https://example.com/archived',source:'此前保存的转载'};
  const first=article('first',{otherSources:[{url:duplicate.url,source:'旧来源名'},extra]});
  assert.deepEqual(groupedNewsSources([first,duplicate,article('last',{otherSources:[extra]})]).map(link=>[link.url,link.source,link.title]),[
   [first.url,first.source,first.title],[duplicate.url,duplicate.source,duplicate.title],
   [article('last').url,article('last').source,article('last').title],[extra.url,extra.source,undefined],
  ]);
});

test('news list preserves distinct publishers, dates, changed material and undated reports', () => {
  for (const patch of [{ source: '另一家媒体' }, { publishedAt: '2026-11-17T00:04:00Z' }, { content: '后续出现了新的事实，原报道已经更新。' }, { title: '比特币反弹之后迎转机？四年周期规律指向未来数月反弹行情' }, { publishedAt: null }]) {
    assert.equal(groupNewsItems([article('a'), article('b', patch)]).size, 2);
  }
  assert.equal(groupNewsItems([article('a', { publishedAt: null }), article('b', { publishedAt: null })]).size, 2);
  assert.equal(groupNewsItems([article('a', { title: '每日要闻' }), article('b', { title: '每日要闻' })]).size, 2);
});

test('news list retains AI event assignments and prefers analyzed duplicate evidence without mutating inputs', () => {
  const analysis: NonNullable<NewsItem['analysis']> = { title: '分析标题', summary: '摘要', relevance: 50, importance: 30, sentiment: 'neutral', intensity: 0, reason: '有待核对', facts: ['事实'], promptVersion: 'test', model: 'test' };
  const pending = article('a'), analyzed = article('b', { analysis, status: 'analyzed', eventId: 'event-a' });
  const items = [pending, analyzed];
  assert.deepEqual([...groupNewsItems(items).values()][0].map(i => i.id), ['b', 'a']);
  assert.deepEqual(items.map(i => i.id), ['a', 'b']);
  assert.equal(groupNewsItems(items).get('event-a')?.length, 2);
  assert.equal(pending.eventId, undefined, 'display grouping must not change stored membership');
  assert.equal(groupNewsItems([article('a', { eventId: 'event-a' }), article('b', { eventId: 'event-b' })]).size, 2);
  assert.equal(groupNewsItems([article('a', { eventId: 'event-a' }), article('b', { eventId: 'event-b' }), article('c')]).size, 3);
  const event = groupNewsItems([article('a', { eventId: 'event-a' }), article('b', { eventId: 'event-a', title: '同一事件后续进展' })]);
  assert.equal(event.get('event-a')?.length, 2);
});
