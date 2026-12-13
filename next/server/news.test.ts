import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewsService, NEWS_PROMPT_VERSION } from './news.ts';
import { addNewsTopic } from './news-topics.ts';
import type { AiClient, Instrument, ListOptions, NewsItem, NewsSettings, StoreLike } from '../shared/contracts.ts';

class MemoryStore implements StoreLike {
  rows = new Map<string, unknown>();
  get<T>(collection: string, id: string): T | undefined { return structuredClone(this.rows.get(`${collection}:${id}`)) as T | undefined; }
  list<T>(collection: string, options?: ListOptions): T[] {
    let values = [...this.rows].filter(([key]) => key.startsWith(`${collection}:`)).map(([, value]) => value);
    if (options?.statuses) values = values.filter(value => options.statuses!.includes(String((value as { status?: string }).status)));
    if (options?.instrumentId) values = values.filter(value => (value as { instrumentIds?: string[] }).instrumentIds?.includes(options.instrumentId!));
    if (options?.topicIds) values=values.filter(value=>(value as {topicIds?:string[]}).topicIds?.some(id=>options.topicIds!.includes(id)));
    if (options?.newestFirst) values.reverse();
    if (options?.limit !== undefined) values = values.slice(0, options.limit);
    return values.map(value => structuredClone(value) as T);
  }
  put<T extends { id: string }>(collection: string, item: T): T { this.rows.set(`${collection}:${item.id}`, structuredClone(item)); return item; }
  remove(collection: string, id: string) { this.rows.delete(`${collection}:${id}`); }
  transaction<T>(fn: () => T): T {
    const backup = structuredClone(this.rows);
    try { return fn(); } catch (e) { this.rows = backup; throw e; }
  }
}

const btc: Instrument = { id: 'btc', name: '比特币', symbol: 'BINANCE:BTCUSDT', market: 'crypto', type: 'crypto', currency: 'USDT', priceSource: 'okx', priceId: 'BTC-USDT', newsKeywords: ['比特币', 'Bitcoin', 'BTC'] };
const now = new Date('2026-11-15T03:00:00.000Z');
const body = '比特币网络升级测试进入新的验证阶段，项目维护者发布了此次测试的明确范围、预期时间和已知限制，尚未确认正式部署时间。报告强调当前测试不改变市场价格，也不代表用户应当买入。';
const initial: NewsSettings = { enabled: true, autoAnalyze: true, intervalMinutes: 60, maxItems: 20, doubleScore: false, feeds: [{ id: 'feed', name: '测试来源', url: 'https://example.com/feed.xml', tier: 'official', keywords: [] }] };
const analysis = { title: '比特币网络升级测试进入验证阶段', summary: '根据订阅摘要，维护者公布了测试范围和限制，尚未确认正式部署时间。', relevance: 88, importance: 72, sentiment: 'neutral', intensity: 0, reason: '与比特币网络运行有关，无法据此推断未来价格。', facts: ['测试进入验证阶段', '正式部署时间尚未确认'] };

function escapeXml(s: string) { return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); }
function feed(items: Array<{ title?: string; body?: string; url?: string; date?: string | null }>) {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>测试</title><link>https://example.com/</link><description>测试</description>${items.map((x, i) => `<item><title>${escapeXml(x.title ?? '比特币网络升级测试进入验证阶段')}</title><link>${escapeXml(x.url ?? `https://example.com/article-${i}`)}</link><description>${escapeXml(x.body ?? body)}</description>${x.date === null ? '' : `<pubDate>${x.date ?? 'Sun, 15 Nov 2026 02:00:00 GMT'}</pubDate>`}</item>`).join('')}</channel></rss>`;
}
function fixture(opts: { instruments?: Instrument[]; xml?: string; settings?: Partial<NewsSettings>; complete?: AiClient['complete']; fetchImpl?: typeof fetch; tavilyApiKey?: string | null; tavilyDailyLimit?: number; fakeIpHosts?: string[]; lookupImpl?: (hostname: string) => Promise<Array<{ address: string; family: number }>> } = {}) {
  const store = new MemoryStore();
  const settings: NewsSettings = { ...initial, ...opts.settings, feeds: structuredClone(opts.settings?.feeds ?? initial.feeds) };
  const calls: string[] = [];
  let network = 0;
  const ai: AiClient = { complete: async input => {
    calls.push(input.purpose);
    if (opts.complete) return opts.complete(input);
    if (input.purpose === 'news_score_independent') return { content: JSON.stringify({ importance: 64, reason: '独立评分' }), model: 'test' };
    if (input.purpose === 'news_group') return { content: JSON.stringify({ candidateId: null, relation: 'UNRELATED', confidence: 0.9, reason: '不同事件' }), model: 'test' };
    if (input.purpose === 'news_deep-v2') return { content: '## 已知事实\n仅根据提供的订阅摘要。', model: 'test' };
    return { content: JSON.stringify(analysis), model: 'test' };
  } };
  const service = createNewsService({ store, getSettings: () => settings, getInstruments: () => opts.instruments ?? [btc], ai, now: () => now, tavilyApiKey: opts.tavilyApiKey ?? null, tavilyDailyLimit: opts.tavilyDailyLimit, fakeIpHosts: opts.fakeIpHosts ?? [], lookupImpl: opts.lookupImpl,
    fetchImpl: opts.fetchImpl ?? (async () => { network++; return new Response(opts.xml ?? feed([{}]), { status: 200 }); }) as typeof fetch });
  return { store, settings, service, calls, network: () => network };
}

test('a workspace with no assets collects and analyzes its subscribed topic, with independent scope and no calls when disabled',async()=>{
  let feeds=0;
  const f=fixture({instruments:[],settings:{feeds:[]},fetchImpl:async target=>{
    feeds++;
    const url=new URL(String(target));
    assert.equal(url.hostname,'news.google.com');
    assert.equal(url.searchParams.get('q'),'"算力" "液冷" when:7d');
    return new Response(feed([
      {title:'算力基础设施更新液冷系统',body:'某数据中心公布液冷项目招标的时间表与测试条件，公开材料描述供冷能力与设施清单，并将分批交付。项目仍需等待招标结果。'},
      {title:'本地算力服务商发布软件工具',body:'软件服务进入公开测试。'},
    ]));
  },complete:async input=>{
    if(input.purpose==='news_analyze')assert.deepEqual(JSON.parse(input.prompt).topics,['算力 液冷']);
    return {content:JSON.stringify({...analysis,sentiment:'bullish',intensity:3}),model:'fixture'};
  }});
  const topic=addNewsTopic(f.store,'算力　液冷',now);
  const target=await f.service.refresh(undefined,topic.id);
  assert.equal(feeds,1);
  assert.equal(target.items.length,1);
  assert.deepEqual(target.items[0].topicIds,[topic.id]);
  assert.deepEqual(target.items[0].instrumentIds,[]);
  assert.equal(target.items[0].analysis?.sentiment,'neutral');
  assert.equal(target.items[0].status,'analyzed');
  assert.equal(target.events.length,1);
  assert.equal(f.service.list(btc.id).items.length,0);
  f.settings.enabled=false;
  assert.throws(()=>f.service.refresh(undefined,topic.id),/新闻模块已关闭/);
  assert.equal(feeds,1);
  assert.equal(f.service.list(undefined,topic.id).items.length,1);
});

test('identical archive content can acquire topic membership after a subscription is added',async()=>{
  const item={title:'机器人进入新一轮小批量评估',body:'机器人行业测试计划已公开。',url:'https://example.com/robots'};
  const f=fixture({instruments:[],settings:{autoAnalyze:false},xml:feed([item])});
  const previous=await f.service.refresh();
  assert.equal(previous.items.length,1);
  assert.equal(previous.items[0].topicIds,undefined);
  const topic=addNewsTopic(f.store,'机器人',now);
  const after=await f.service.refresh(undefined,topic.id);
  assert.equal(after.items[0].id,previous.items[0].id);
  assert.deepEqual(after.items[0].topicIds,[topic.id]);
  assert.equal(f.store.list('newsItems').length,1);
});

test('AAPL collection and scoped history reject fruit matches without deleting archive originals',async()=>{
 const apple:Instrument={...btc,id:'apple',market:'us',type:'stock',name:'苹果',symbol:'NASDAQ:AAPL',priceId:'AAPL',newsKeywords:['苹果','Apple','iPhone']};
 const f=fixture({instruments:[apple],settings:{autoAnalyze:false,feeds:[]},xml:feed([
  {title:'2026旬邑秦脆苹果北京推介会举办',body:'苹果丰收，水果价格稳定',url:'https://example.com/fruit'},
  {title:'苹果新款iPhone更新',body:'Apple announces a new iPhone',url:'https://example.com/company'}
 ])});
 await f.service.refresh(apple.id);
 assert.equal(f.service.list(apple.id).items.length,1);
 const saved=f.service.list(apple.id).items[0];
 f.store.put('newsItems',{...saved,id:'legacy-fruit',title:'秦脆苹果丰收',content:'水果推介会',url:'https://example.com/old-fruit'});
 assert.equal(f.service.list(apple.id).items.length,1);
 assert.equal(f.service.list().items.length,2);
 assert.ok(f.store.get('newsItems','legacy-fruit'));
 assert.equal(f.calls.length,0);
});

test('targeted crypto collection and pending analysis use original asset evidence',async()=>{
 const f=fixture({settings:{autoAnalyze:false},xml:feed([
   {title:'Solana exits beta',body:'Solana tokens surged, outpacing Bitcoin and Ether after the network announced its change.',url:'https://example.com/sol'},
   {title:'Bitcoin ETF inflows',body,url:'https://example.com/bitcoin'}
 ])});
 const fetched=await f.service.refresh(btc.id);
 assert.deepEqual(fetched.items.map(item=>item.url),['https://example.com/bitcoin']);
 const legacy:NewsItem={...fetched.items[0],id:'legacy-sol',title:'Solana exits beta',content:'Solana tokens surged, outpacing Bitcoin and Ether after the network announced its change.',url:'https://example.com/old-sol'};
 f.store.put('newsItems',legacy);
 f.store.put('newsEvents',{id:'old-sol-event',itemIds:[legacy.id],instrumentIds:[btc.id],updatedAt:now.toISOString()});
 f.store.put('newsEvents',{id:'btc-event',itemIds:[fetched.items[0].id],instrumentIds:[btc.id],updatedAt:now.toISOString()});
 assert.deepEqual(f.service.list(btc.id).items.map(item=>item.url),['https://example.com/bitcoin']);
 assert.deepEqual(f.service.list(btc.id).events.map(event=>event.id),['btc-event']);
 assert.equal(f.service.list().events.length,2);
 assert.equal((await f.service.analyze(legacy.id)).status,'skipped');
 assert.equal(f.calls.length,0);
 assert.equal(f.store.get<NewsItem>('newsItems',legacy.id)?.title,legacy.title);
 assert.deepEqual(f.store.get<NewsItem>('newsItems',legacy.id)?.instrumentIds,[btc.id]);
});

test('scoped mainland index collection accepts qualified codes and rejects unrelated equity codes',async()=>{
 const index:Instrument={...btc,id:'index',market:'cn',type:'index',name:'上证指数',symbol:'SSE:000001',priceId:'sh000001',newsKeywords:['上证综指','000001']};
 const f=fixture({instruments:[index],settings:{autoAnalyze:false,feeds:[]},xml:feed([
  {title:'平安银行(000001):2026年二级资本债券发行完毕',body:'发行完成',url:'https://example.com/bank'},
  {title:'跟踪 sh000001 日内表现',body:'市场开盘',url:'https://example.com/index-code'},
  {title:'上证综指开盘上涨',body:'指数开盘',url:'https://example.com/index-name'},
 ])});
 const result=await f.service.refresh(index.id);
 assert.deepEqual(result.items.map(i=>i.url).sort(),['https://example.com/index-code','https://example.com/index-name']);
 assert.equal(f.store.list('newsItems').length,2);
 assert.equal(f.calls.length,0);
});

test('news module disabled prevents fetch and AI but preserves archived results', async () => {
  const f = fixture({ settings: { enabled: false }, tavilyApiKey: 'test-key' });
  f.store.put('newsItems', { id: 'archive', title: '保存的内容', receivedAt: now.toISOString() } as NewsItem);
  assert.throws(() => f.service.refresh(), /关闭/);
  assert.throws(() => f.service.analyze('archive'), /关闭/);
  assert.throws(() => f.service.deepAnalyze('archive'), /关闭/);
  assert.equal(f.network(), 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.service.list().items.length, 1);
  assert.equal(f.service.list().status.enabled, false);
});

test('Tavily title lookup enriches insufficient material, preserves provenance and reuses successful body', async () => {
  let searchCalls = 0;
  let requestBody: Record<string, unknown> | undefined;
  let auth: string | null = null;
  const title = '比特币网络升级测试进入验证阶段';
  const url = 'https://example.com/article-0';
  const f = fixture({ tavilyApiKey: 'test-key', fetchImpl: (async (input, init) => {
    if (String(input) === 'https://api.tavily.com/search') {
      searchCalls++;
      requestBody = JSON.parse(String(init?.body));
      auth = new Headers(init?.headers).get('authorization');
      assert.ok(init?.signal);
      assert.equal(init?.redirect, 'error');
      return new Response(JSON.stringify({ results: [{ title, url, raw_content: `${body} ${body} 新的测试报告也列出了验证方法、维护者反馈和需要进一步确认的事项。` }] }));
    }
    return new Response(feed([{ title, body: title, url }]));
  }) as typeof fetch });
  const result = await f.service.refresh();
  assert.equal(result.items[0]?.status, 'analyzed');
  assert.equal(result.items[0]?.enrichment?.match, 'original_url');
  assert.equal(result.items[0]?.enrichment?.url, url);
  assert.equal(result.items[0]?.content, title, 'feed evidence remains unchanged');
  assert.equal(f.service.researchMaterial(result.items[0]!).kind,'article');
  assert.equal(f.service.researchMaterial(result.items[0]!).url,url);
  assert.equal(f.store.list('newsFulltext').length, 1);
  assert.equal(auth, 'Bearer test-key');
  assert.equal(requestBody?.query, title);
  assert.equal(requestBody?.include_answer, false);
  assert.equal(requestBody?.include_raw_content, true);
  assert.deepEqual(requestBody?.include_domains, ['example.com']);
  const deep = await f.service.deepAnalyze(result.items[0]!.id);
  await f.service.refresh();
  assert.equal(searchCalls, 1);
  assert.equal(deep.sourceUrl, url);
  assert.equal(deep.originalUrl, url);
  assert.match(deep.content, /Tavily/);
});

test('GoogleNews title match records actual third-party reporting rather than claiming original fulltext', async () => {
  const title = '比特币网络升级测试进入验证阶段';
  let material = '';
  const f = fixture({ tavilyApiKey: 'test-key', complete: async input => {
    if (input.purpose === 'news_analyze') material = input.prompt;
    return { content: input.purpose === 'news_deep-v2' ? '基于检索报道的分析。' : JSON.stringify(analysis), model: 'test' };
  }, fetchImpl: (async input => String(input) === 'https://api.tavily.com/search'
    ? new Response(JSON.stringify({ results: [{ title, url: 'https://publisher.example.com/news', raw_content: `${body} ${body}` }] }))
    : new Response(feed([{ title, body: title, url: 'https://news.google.com/rss/articles/example' }]))) as typeof fetch });
  const result = await f.service.refresh();
  const item = result.items[0]!;
  assert.equal(item.enrichment?.match, 'matching_title');
  assert.equal(item.enrichment?.url, 'https://publisher.example.com/news');
  const parsed = JSON.parse(material);
  assert.equal(parsed.sourceTier, 'media');
  assert.equal(parsed.sourceUrl, 'https://publisher.example.com/news');
  assert.equal(parsed.originalFeedUrl, 'https://news.google.com/rss/articles/example');
  const snapshot=f.service.researchMaterial(item);
  assert.equal(snapshot.kind,'related');
  assert.equal(snapshot.url,'https://publisher.example.com/news');
  assert.equal(snapshot.retrievedAt,now.toISOString());
  const deep = await f.service.deepAnalyze(item.id);
  assert.match(deep.content, /不能确认其为订阅原始链接全文/);
});

test('explicit research prepares at most one missing report and reuses the detached body record',async()=>{
  let calls=0;
  const title='比特币网络升级测试进入验证阶段';
  const feedTitle=title+'_滚动新闻_财经 - 媒体';
  const first:NewsItem={id:'btc-1',title:feedTitle,content:feedTitle,
    url:'https://example.com/first',source:'媒体',tier:'media',publishedAt:now.toISOString(),
    receivedAt:now.toISOString(),instrumentIds:['btc'],status:'pending'};
  const second:NewsItem={...first,id:'btc-2',title:'比特币测试范围补充说明',content:'比特币测试范围补充说明',url:'https://example.com/second'};
  const f=fixture({tavilyApiKey:'test-research-key',tavilyDailyLimit:1,fetchImpl:async (target,init)=>{
    calls++;
    assert.equal(target,'https://api.tavily.com/extract');
    assert.deepEqual(JSON.parse(String(init?.body)).urls,[first.url]);
    const excerpt=`${body.repeat(3)} test-research-key`;
    return Response.json({results:[{url:first.url,raw_content:`导航菜单\n${title}\n${excerpt}`}]});
  }});
  f.store.put('newsItems',first);
  f.store.put('newsItems',second);
  assert.equal(f.service.researchMaterial(first).kind,'title');
  await f.service.prepareResearchMaterial([first,second]);
  assert.equal(calls,1);
  assert.equal(f.service.researchMaterial(first).kind,'article');
  assert.equal(f.service.researchMaterial(first).originalUrl,true);
  assert.doesNotMatch(f.service.researchMaterial(first).excerpt,/导航菜单/);
  assert.equal(f.service.researchMaterial(second).kind,'title');
  assert.doesNotMatch(f.service.researchMaterial(first).excerpt,/test-research-key/);
  assert.deepEqual(f.store.get('newsItems',first.id),first);
  await f.service.prepareResearchMaterial([first,second]);
  assert.equal(calls,1,'the same shared daily budget applies to optional retrieval');
  assert.deepEqual(f.calls,[]);
});

test('publisher extraction refuses other URLs and nonmatching pages without spending a second lookup',async()=>{
  const title='比特币网络升级测试进入验证阶段';
  const original='https://example.com/upgrade?utm_source=rss';
  const item:NewsItem={id:'direct',title,content:body,url:original,source:'媒体',tier:'media',
    publishedAt:now.toISOString(),receivedAt:now.toISOString(),instrumentIds:['btc'],status:'pending'};
  for (const result of [
    {results:[{url:'https://other.example.com/upgrade',raw_content:`${title}\n${body.repeat(3)}`}]},
    {results:[{url:'https://example.com/upgrade',raw_content:'登录或订阅后继续阅读。'.repeat(90)}]},
    {results:[],failed_results:[{url:'https://example.com/upgrade',error:'unavailable'}]},
  ]) {
    let calls=0;
    const f=fixture({tavilyApiKey:'test-research-key',fetchImpl:async (url,init)=>{
      calls++;
      assert.equal(url,'https://api.tavily.com/extract');
      assert.deepEqual(JSON.parse(String(init?.body)).urls,['https://example.com/upgrade']);
      return Response.json(result);
    }});
    await f.service.prepareResearchMaterial([item]);
    assert.equal(f.service.researchMaterial(item).kind,'feed');
    await f.service.prepareResearchMaterial([item]);
    assert.equal(calls,1);
    assert.equal(f.store.list('newsFulltext').length,0);
  }
});

test('Tavily mismatch, private URLs, future-year reuse and search snippets never masquerade as full text', async () => {
  const title = '比特币网络升级测试进入验证阶段';
  for (const candidate of [
    { title: '其他企业发布不同新闻', url: 'https://example.com/other', raw_content: `${body} ${body}` },
    { title, url: 'http://127.0.0.1/private', raw_content: `${body} ${body}` },
    { title, url: 'https://example.com/article-0', raw_content: `${body} ${body}`, published_date: '2025-01-01' },
    { title, url: 'https://example.com/article-0', content: `${body} ${body}` },
  ]) {
    const f = fixture({ tavilyApiKey: 'test-key', fetchImpl: (async input => String(input) === 'https://api.tavily.com/search'
      ? new Response(JSON.stringify({ results: [candidate] })) : new Response(feed([{ title, body: title }]))) as typeof fetch });
    const result = await f.service.refresh();
    assert.equal(result.items[0]?.status, 'skipped');
    assert.match(result.items[0]?.error ?? '', /材料不足/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.store.list('newsFulltext').length, 0);
  }
});

test('Tavily failure is bounded, budgeted and not retried on every manual click', async () => {
  let searchCalls = 0;
  const f = fixture({ tavilyApiKey: 'test-key', tavilyDailyLimit: 1, fetchImpl: (async input => {
    if (String(input) === 'https://api.tavily.com/search') { searchCalls++; throw new DOMException('The operation timed out', 'TimeoutError'); }
    return new Response(feed([{ title: '比特币报道一', body: '比特币报道一' }, { title: '比特币报道二', body: '比特币报道二', url: 'https://example.com/second' }]));
  }) as typeof fetch });
  const result = await f.service.refresh();
  assert.equal(searchCalls, 1);
  assert.equal(f.store.list<{ count: number }>('newsUsage')[0]?.count, 1);
  await f.service.analyze(result.items[0]!.id);
  assert.equal(searchCalls, 1);
  assert.equal(f.calls.length, 0);
  assert.ok(result.items.some(x => x.error?.includes('每日调用上限')));
});

test('Tavily response size is limited and module switch stops AI after fulltext request completes', async () => {
  const title = '比特币报道';
  const oversized = fixture({ tavilyApiKey: 'test-key', fetchImpl: (async input => String(input) === 'https://api.tavily.com/search' ? new Response('x'.repeat(1_000_001)) : new Response(feed([{ title, body: title }]))) as typeof fetch });
  await oversized.service.refresh();
  assert.match(oversized.service.list().items[0]?.error ?? '', /1 MB/);
  let release!: () => void;
  let signalStarted!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const f = fixture({ tavilyApiKey: 'test-key', fetchImpl: (async input => {
    if (String(input) === 'https://api.tavily.com/search') {
      signalStarted(); await wait;
      return new Response(JSON.stringify({ results: [{ title, url: 'https://example.com/article-0', raw_content: `${body} ${body}` }] }));
    }
    return new Response(feed([{ title, body: title }]));
  }) as typeof fetch });
  const task = f.service.refresh();
  await started; f.settings.enabled = false; release();
  await assert.rejects(task, /关闭/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.list('newsFulltext').length, 0);
});

test('RSS collection creates versioned analysis and event with source evidence', async () => {
  const f = fixture();
  const result = await f.service.refresh();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.status, 'analyzed');
  assert.equal(result.items[0]?.analysis?.promptVersion, NEWS_PROMPT_VERSION);
  assert.deepEqual(result.items[0]?.instrumentIds, ['btc']);
  assert.equal(result.items[0]?.publishedAt, '2026-11-15T02:00:00.000Z');
  assert.equal(result.events.length, 1);
  assert.deepEqual(result.events[0]?.itemIds, [result.items[0]?.id]);
  assert.equal(result.status.analyzed, 1);
  assert.equal(result.items[0]?.url, 'https://example.com/article-0');
});

test('refresh and read do not repeat paid analysis for unchanged material', async () => {
  const f = fixture();
  await f.service.refresh();
  const first = f.service.list().items[0]!;
  await f.service.refresh();
  f.service.list();
  await f.service.analyze(first.id);
  assert.deepEqual(f.calls, ['news_analyze']);
  assert.equal(f.service.list().events.length, 1);
});

test('URL tracking and identical syndicated content dedupe without losing sources', async () => {
  const f = fixture({ xml: feed([{ url: 'https://example.com/story?utm_source=a' }, { url: 'https://example.com/story?utm_source=b' }, { url: 'https://another.example.com/story' }]) });
  const result = await f.service.refresh();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.url, 'https://example.com/story');
  assert.equal(result.items[0]?.otherSources?.length, 1);
  assert.equal(result.items[0]?.otherSources?.[0]?.url, 'https://another.example.com/story');
  assert.equal(f.calls.filter(p => p === 'news_analyze').length, 1);
});

test('missing date and title-only content are not fabricated or sent to AI', async () => {
  const f = fixture({ xml: feed([{ date: null }, { title: '比特币测试新闻', body: '比特币测试新闻 测试来源', url: 'https://example.com/title-only' }]) });
  await f.service.refresh();
  const items = f.service.list().items;
  const unknown = items.find(i => i.publishedAt === null)!;
  assert.ok(unknown);
  await f.service.analyze(unknown.id);
  assert.equal(f.service.list().items.find(i => i.id === unknown.id)?.status, 'skipped');
  assert.ok(f.service.list().items.find(i => i.url.endsWith('title-only'))?.error?.includes('材料不足'));
  assert.equal(f.calls.length, 0);
});

test('unrelated material is not analyzed just because it is on the same feed', async () => {
  const f = fixture({ xml: feed([{ title: '城市道路改造', body: '这是一篇关于城市道路改造的公开报告，讨论路面维护、施工范围、交通疏导、预算和居民反馈；没有涉及任何数字资产或金融标的的事实，不能推断持仓影响。' }]) });
  const result = await f.service.refresh();
  assert.equal(result.items[0]?.status, 'skipped');
  assert.deepEqual(result.items[0]?.instrumentIds, []);
  assert.equal(f.calls.length, 0);
});

test('independent scoring is optional and not fed previous score', async () => {
  let secondPrompt = '';
  const f = fixture({ settings: { doubleScore: true }, complete: async input => {
    if (input.purpose === 'news_score_independent') { secondPrompt = input.prompt; return { content: '{"importance":64,"reason":"独立判断"}', model: 'test' }; }
    return { content: JSON.stringify(analysis), model: 'test' };
  } });
  const result = await f.service.refresh();
  assert.deepEqual(f.calls, ['news_analyze', 'news_score_independent']);
  assert.equal(result.items[0]?.analysis?.score2, 64);
  assert.ok(!secondPrompt.includes('"importance":72'));
});

test('schema errors remain failures, do not create successful empty analysis', async () => {
  const f = fixture({ complete: async () => ({ content: '{"summary":"ok","importance":"high"}', model: 'test' }) });
  const result = await f.service.refresh();
  assert.equal(result.items[0]?.status, 'failed');
  assert.ok(result.items[0]?.error);
  assert.equal(result.events.length, 0);
  await f.service.refresh();
  assert.equal(f.calls.length, 1, 'failed paid analysis should require explicit retry');
});

test('valid fenced JSON containing braces in strings is parsed without a greedy regex', async () => {
  const f = fixture({ complete: async () => ({ content: `\`\`\`json\n${JSON.stringify({ ...analysis, reason: '材料含 {scope} 标记，不代表新事实' })}\n\`\`\``, model: 'test' }) });
  const result = await f.service.refresh();
  assert.equal(result.items[0]?.status, 'analyzed');
  assert.match(result.items[0]!.analysis!.reason, /\{scope\}/);
});

test('turning module off during an AI request stops grouping and discards unfinished work', async () => {
  let release!: () => void;
  let started!: () => void;
  const start = new Promise<void>(resolve => { started = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = fixture({ settings: { doubleScore: true }, complete: async () => {
    started(); await wait; return { content: JSON.stringify(analysis), model: 'test' };
  } });
  const run = f.service.refresh();
  await start;
  f.settings.enabled = false;
  release();
  await assert.rejects(run, /关闭/);
  assert.deepEqual(f.calls, ['news_analyze']);
  assert.equal(f.service.list().events.length, 0);
  assert.equal(f.service.list().items[0]?.status, 'pending');
});

test('concurrent refresh calls coalesce to one collection and AI pipeline', async () => {
  const f = fixture();
  await Promise.all([f.service.refresh(), f.service.refresh(), f.service.refresh()]);
  assert.equal(f.network(), 1);
  assert.equal(f.calls.length, 1);
});

test('same occurrence and later progress remain one event with distinct relations', async () => {
  const f = fixture({ xml: feed([
    { title: '比特币网络升级验证开始', body },
    { title: '比特币网络升级验证由另一机构报道', body: `${body}另一机构也确认了同一测试范围，并补充了读者的反应。`, url: 'https://other.example.com/a' },
    { title: '比特币网络升级验证发布后续结果', body: `${body}维护者随后发布新的阶段结果，确认一部分原有问题已修复，并新增了下一阶段的测试安排。`, url: 'https://example.com/progress' },
  ]), complete: async input => {
    if (input.purpose === 'news_group') {
      const prompt = JSON.parse(input.prompt);
      const relation = f.calls.filter(p => p === 'news_group').length === 1 ? 'SAME_OCCURRENCE' : 'SAME_STORY';
      return { content: JSON.stringify({ candidateId: prompt.candidates[0].candidateId, relation, confidence: 0.95, reason: '有明确相同事实或后续进展' }), model: 'test' };
    }
    return { content: JSON.stringify(analysis), model: 'test' };
  } });
  const result = await f.service.refresh();
  assert.equal(result.items.length, 3);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0]?.itemIds.length, 3);
  assert.deepEqual(result.events[0]?.developments?.map(x => x.relation), ['UNRELATED', 'SAME_OCCURRENCE', 'SAME_STORY']);
});

test('source revisions retain history and invalidate previous analysis', async () => {
  let version = 0;
  const f = fixture({ fetchImpl: (async () => new Response(feed([{ body: version ? `${body}这条报道后来更正了测试范围，原先的时间也已撤回。` : body }]))) as typeof fetch });
  await f.service.refresh(); version = 1;
  await f.service.refresh();
  assert.equal(f.service.list().items.length, 1);
  assert.equal(f.calls.filter(x => x === 'news_analyze').length, 2);
  assert.equal(f.store.list('newsRevisions').length, 1);
  assert.equal(f.service.list().events.length, 1);
});

test('old articles remain archived without automatic analysis on first import', async () => {
  const f = fixture({ xml: feed([{ date: 'Sun, 01 Nov 2026 02:00:00 GMT' }]) });
  const result = await f.service.refresh();
  assert.equal(result.items[0]?.isHistorical, true);
  assert.equal(f.calls.length, 0);
});

test('bounded fetch rejects private URLs, redirects to private URLs, large feeds and DTD', async () => {
  const direct = fixture({ settings: { feeds: [{ ...initial.feeds[0]!, url: 'http://127.0.0.1/secret' }] } });
  await direct.service.refresh();
  assert.equal(direct.network(), 0);
  assert.match(direct.service.list().status.lastError!, /内网/);
  let redirectedRequests = 0;
  const redirected = fixture({ fetchImpl: (async () => { redirectedRequests++; return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }); }) as typeof fetch });
  await redirected.service.refresh();
  assert.equal(redirectedRequests, 1);
  assert.match(redirected.service.list().status.lastError!, /内网/);
  const large = fixture({ fetchImpl: (async () => new Response('x'.repeat(1_000_001))) as typeof fetch });
  await large.service.refresh();
  assert.match(large.service.list().status.lastError!, /1 MB/);
  const dtd = fixture({ xml: '<!DOCTYPE rss SYSTEM "file:///etc/passwd"><rss></rss>' });
  await dtd.service.refresh();
  assert.match(dtd.service.list().status.lastError!, /XML/);
});

test('IPv4-mapped IPv6 RSS hosts cannot bypass private network restrictions', async () => {
  for (const host of ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:10.0.0.1]', '[::ffff:a00:1]', '[::ffff:169.254.169.254]', '[::1]']) {
    const f = fixture({ settings: { feeds: [{ ...initial.feeds[0]!, url: `http://${host}/feed` }] } });
    await f.service.refresh();
    assert.equal(f.network(), 0, `${host} must be rejected before fetch`);
    assert.match(f.service.list().status.lastError ?? '', /内网/);
  }
  const publicMapped = fixture({ settings: { feeds: [{ ...initial.feeds[0]!, url: 'https://[::ffff:8.8.8.8]/feed' }] } });
  await publicMapped.service.refresh();
  assert.equal(publicMapped.network(), 1, 'the guard checks mapped address ranges, rather than rejecting every IPv6 address');
});

test('TUN fake-IP support requires exact built-in HTTPS host opt-in and never permits other private addresses', async () => {
  const rss = { ...initial.feeds[0]!, url: 'https://cointelegraph.com/rss' };
  const fakeLookup = async () => [{ address: '198.18.2.178', family: 4 }];
  const optedOut = fixture({ settings: { feeds: [rss] }, lookupImpl: fakeLookup });
  await optedOut.service.refresh();
  assert.equal(optedOut.network(), 0);
  assert.match(optedOut.service.list().status.lastError ?? '', /NEWS_FAKE_IP_HOSTS/);
  const optedIn = fixture({ settings: { feeds: [rss] }, fakeIpHosts: ['cointelegraph.com'], lookupImpl: fakeLookup });
  await optedIn.service.refresh();
  assert.equal(optedIn.network(), 1);
  assert.equal(optedIn.service.list().items[0]?.status, 'analyzed');
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::ffff:7f00:1']) {
    const blocked = fixture({ settings: { feeds: [rss] }, fakeIpHosts: ['cointelegraph.com'], lookupImpl: async () => [{ address, family: address.includes(':') ? 6 : 4 }] });
    await blocked.service.refresh();
    assert.equal(blocked.network(), 0, address);
  }
  for (const url of ['http://cointelegraph.com/rss', 'https://cointelegraph.com:8443/rss', 'https://other.example.com/rss', 'https://198.18.2.178/rss']) {
    const blocked = fixture({ settings: { feeds: [{ ...rss, url }] }, fakeIpHosts: ['cointelegraph.com', 'other.example.com', '198.18.2.178'], lookupImpl: fakeLookup });
    await blocked.service.refresh();
    assert.equal(blocked.network(), 0, url);
  }
});

test('fake-IP opt-in is rechecked after every feed redirect', async () => {
  const visited: string[] = [];
  const f = fixture({ settings: { feeds: [{ ...initial.feeds[0]!, url: 'https://cointelegraph.com/rss' }] },
    fakeIpHosts: ['cointelegraph.com'], lookupImpl: async () => [{ address: '198.18.2.178', family: 4 }],
    fetchImpl: (async url => { visited.push(String(url)); return new Response(null, { status: 302, headers: { location: 'https://other.example.com/rss' } }); }) as typeof fetch });
  await f.service.refresh();
  assert.deepEqual(visited, ['https://cointelegraph.com/rss']);
  assert.match(f.service.list().status.lastError ?? '', /非公网/);
});

test('deep analysis uses saved material, preserves source and refuses insufficient material', async () => {
  const f = fixture();
  await f.service.refresh();
  const item = f.service.list().items[0]!;
  const response = await f.service.deepAnalyze(item.id);
  assert.equal(response.sourceUrl, item.url);
  assert.equal(response.materialKind, 'feed_excerpt');
  assert.equal(response.model, 'test');
  assert.equal(f.store.list('newsDeep').length, 1);
  f.store.put('newsItems', { ...item, id: 'short', content: item.title });
  await assert.rejects(f.service.deepAnalyze('short'), /材料不足/);
});
test('manual news deep reading requests bounded prose without changing structured-news defaults', async () => {
  const inputs:Array<Parameters<AiClient['complete']>[0]>=[];
  const f=fixture({complete:async input=>{inputs.push(input);return {content:input.purpose==='news_deep-v2'?'基于材料的完整分析。':JSON.stringify(analysis),model:'test'};}});
  await f.service.refresh(); await f.service.deepAnalyze(f.service.list().items[0].id);
  const deep=inputs.find(i=>i.purpose==='news_deep-v2')!;assert.equal(deep.reasoning,'off');assert.equal(deep.maxTokens,4096);assert.match(deep.prompt,/比特币网络升级测试/);
  assert.ok(inputs.filter(i=>i.purpose==='news_analyze').every(i=>i.reasoning===undefined));
});

test('history queries remain bounded while older evidence and content-hash dedup remain intact', async () => {
  let duplicate = false;
  const f = fixture({ fetchImpl: (async () => new Response(feed([{ url: duplicate ? 'https://another.example.com/syndicated' : 'https://example.com/first' }]))) as typeof fetch });
  await f.service.refresh();
  const original = f.service.list().items[0]!;
  for (let i = 0; i < 1_500; i++) f.store.put('newsItems', { ...original, id: `historic-${i}`, url: `https://example.com/history-${i}`, contentHash: undefined, content: `历史材料 ${i}`, status: 'skipped' as const });
  const calls: Array<{ collection: string; limit?: number; statuses?: string[] }> = [];
  const baseList = f.store.list.bind(f.store);
  f.store.list = function <T>(collection: string, opts?: { limit?: number; newestFirst?: boolean; statuses?: string[]; dueBefore?: string }): T[] {
    if (collection === 'newsItems' || collection === 'newsEvents') {
      assert.ok(opts?.limit !== undefined && opts.limit <= 1_000, `${collection} must not load all historic records`);
      calls.push({ collection, ...opts });
    }
    return baseList<T>(collection, opts);
  };
  duplicate = true;
  const result = await f.service.refresh();
  assert.equal(result.items.length, 200);
  assert.equal(result.status.historyLimit, 200);
  assert.equal(baseList('newsItems').length, 1_501, 'background refresh must not delete old evidence');
  const archived = f.store.get<NewsItem & { otherSources: Array<{ url: string }> }>('newsItems', original.id)!;
  assert.equal(archived.otherSources[0]?.url, 'https://another.example.com/syndicated', 'hash index resolves an older article outside the bounded recent window');
  assert.ok(calls.some(call => call.statuses?.includes('pending') && call.limit === initial.maxItems));
  assert.equal(f.calls.filter(p => p === 'news_analyze').length, 1, 'syndication does not pay for a second analysis');
});
