import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Instrument, NewsItem } from '../shared/contracts.ts';
import { CATALOGUE } from './market.ts';
import { Store } from './store.ts';
import { createPosition, getSettings, saveSettings } from './domain.ts';
import { createApplication } from './app.ts';
import { answerAssetResearch } from './asset-research.ts';
import { planResearchSearch, rankResearchSources } from './research-lookup.ts';
import { createNewsService } from './news.ts';

test('asset research uses eligible news, selected daily history and verified search receipts',async()=>{
  const store=new Store(), at=new Date('2026-11-19T07:00:00Z');
  const btc=CATALOGUE[3], position=createPosition({holdingEnabled:false,thesis:'private observation'},btc.id,at);
  const bars=Array.from({length:80},(_,index)=>({time:new Date(Date.UTC(2026,8,index+1)).toISOString(),open:'64',high:'66',low:'62',close:'65'}));
  const news:NewsItem={id:'btc-material',title:'Bitcoin market and exchange volume',source:'Fixture publication',
    url:'https://example.com/bitcoin',tier:'media',content:'Bitcoin trading volumes changed shortly after the announcement.',
    publishedAt:'2026-11-18T00:00:00Z',receivedAt:at.toISOString(),instrumentIds:[btc.id],status:'pending'};
  store.put('positions',position);store.put('instruments',btc);
  store.put('bars',{id:btc.id,bars,fetchedAt:at.toISOString()});
  store.put('newsItems',news);
  store.put('newsItems',{...news,id:'different',instrumentIds:['another-asset']});
  const older = {...news,id:'btc-archive',title:'Bitcoin exchange publishes settlement rules',
    url:'https://example.com/settlement',publishedAt:'2026-09-01T00:00:00Z'};
  store.put('newsItems',older);
  const third = {...news,id:'btc-followup',title:'Bitcoin settlement policy delayed',
    url:'https://example.com/settlement-follow-up',publishedAt:'2026-09-05T00:00:00Z'};
  store.put('newsItems',third);
  store.put('newsItems',{...news,id:'stale-association',title:'Apple unveils iPhone',content:'Apple iPhone release.'});
  const settings=getSettings(store);
  saveSettings(store,{...settings,news:{...settings.news,enabled:true},
    ai:{...settings.ai,enabled:true,protocol:'openai',baseUrl:'https://aiping.cn/api/v1',model:'GLM-5.3-Flash'}});
  const calls:Array<{body:any;context:any}>=[];
  const token='fixture-asset-research-owner-auth';
  const {app}=createApplication({store,token,now:()=>at,serverAiKey:'fixture-asset-research-key',fetchImpl:async (url,init)=>{
    assert.equal(url,'https://aiping.cn/api/v1/chat/completions');
    const body=JSON.parse(String(init?.body));
    calls.push({body,context:JSON.parse(body.messages.at(-1).content)});
    return Response.json({choices:[{message:{content:'来源见【新闻1】与【日线】。',annotations:body.tools?[{type:'url_citation',url_citation:{url:'https://exchange.example/public-notice',title:'交易所公告'}}]:[]},finish_reason:'stop'}],
      usage:{server_tool_use:{tool_search:1}}});
  }});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/v1';
  const path='/positions/'+encodeURIComponent(position.id)+'/research/ask';
  const send=(body:unknown,authorized=true)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(authorized&&{Authorization:'Bearer '+token})},body:JSON.stringify(body)});
  const priceContext = (article:NewsItem, authorized=true) => fetch(base+`/news/items/${article.id}/daily-context?instrumentId=${encodeURIComponent(btc.id)}`,
    {headers:authorized?{Authorization:'Bearer '+token}:{}});
  try {
    assert.equal((await send({question:'比较',online:false},false)).status,401);
    assert.equal((await send({question:'比较',online:false,articleId:'different'})).status,409);
    assert.equal((await send({question:'比较',online:false,articleId:'stale-association'})).status,409);
    assert.equal((await send({question:'比较',online:false,articleIds:[news.id,'different']})).status,409);
    assert.equal((await send({question:'比较',online:false,articleIds:[news.id,older.id,third.id,'fourth']})).status,400);
    assert.equal((await send({question:'比较',online:false,articleIds:[news.id,1]})).status,400);
    assert.equal((await send({question:'比较',online:false,articleId:news.id,articleIds:[older.id]})).status,400);
    assert.equal((await send({question:'继续',online:false,previous:{question:'上一问',answer:'x'.repeat(1601)}})).status,400);
    assert.equal(calls.length,0);
    assert.equal((await priceContext(news,false)).status,401);
    assert.equal((await priceContext({...news,id:'different'})).status,404);
    assert.equal((await priceContext({...news,id:'stale-association'})).status,404);
    const historyResponse = await priceContext(older);
    assert.equal(historyResponse.status,200);
    const priceHistory = await historyResponse.json();
    assert.equal(priceHistory.status,'available');
    assert.equal(priceHistory.comparison.closeAtOrBefore.time,bars[0].time);
    assert.equal(priceHistory.comparison.closeAfter.time,bars[1].time);
    assert.equal(calls.length,0,'opening chart evidence must not call AI');
    const result=await send({question:'对照报道和日线',articleId:news.id,online:true,anchor:bars[60].time});
    assert.equal(result.status,200);
    assert.match(result.headers.get('cache-control')??'',/no-store/);
    const answer=await result.json();
    assert.equal(answer.news[0].articleId,news.id);
    assert.equal(answer.news[0].material.kind,'feed');
    assert.deepEqual(answer.news[0].material,calls[0].context.news[0].material);
    assert.equal(answer.external[0].url,'https://exchange.example/public-notice');
    assert.equal(answer.external[0].label,'搜索来源 1');
    assert.equal(answer.external[0].excerpt,undefined);
    assert.deepEqual(calls[0].context.external,[],'native search URLs do not come from model input snippets');
    assert.equal(answer.chart.sessions,60);
    assert.equal(answer.chart.anchor,bars[60].time);
    assert.deepEqual(answer.chart.candles.map((row:string[])=>[row[0].slice(0,10),...row.slice(1)]),calls[0].context.chart.candles);
    assert.equal(calls[0].body.model,'DeepSeek-V4.1-Flash-1017');
    assert.equal(calls[0].context.selectedCandle,bars[60].time.slice(0,10));
    assert.equal(calls[0].context.articlePriceContext,undefined,'explicit chart selection takes priority');
    assert.equal(calls[0].context.chart.candles.at(-1)[0],bars[71].time.slice(0,10));
    assert.doesNotMatch(JSON.stringify(calls[0].context),/private observation|different/);
    const previous={question:'对照报道和日线',answer:'已有一轮对照。'};
    const offline=await send({question:'只看现有材料',online:false,previous});
    assert.equal(offline.status,200);
    assert.deepEqual((await offline.json()).external,[]);
    assert.equal(calls[1].body.model,'GLM-5.3-Flash');
    assert.equal(calls[1].body.tools,undefined);
    assert.deepEqual(calls[1].context.previous,previous);
    const historical=await send({question:'比较旧闻和日线',articleId:older.id,online:false});
    assert.equal(historical.status,200);
    const historicalAnswer = await historical.json();
    assert.deepEqual(historicalAnswer.news.map((source:{articleId:string})=>source.articleId),[older.id,news.id]);
    assert.deepEqual(historicalAnswer.chart.candles,priceHistory.candles);
    assert.deepEqual(historicalAnswer.chart.publication,priceHistory.comparison);
    assert.equal(historicalAnswer.chart.publicationArticleId,older.id);
    assert.deepEqual(calls[2].context.articlePriceContext,priceHistory.comparison);
    assert.equal(calls[2].context.selectedArticle,older.title);
    assert.equal(calls[2].context.news[0].date,older.publishedAt);
    assert.equal(calls[2].context.news[0].label,'新闻1');
    const ids=[third.id,older.id,news.id];
    const comparison=await send({question:'对照这三篇报道',articleIds:ids,online:false});
    assert.equal(comparison.status,200);
    const compared=await comparison.json();
    assert.deepEqual(compared.news.map((source:{articleId:string})=>source.articleId),ids);
    assert.deepEqual(calls[3].context.selectedArticles.map((source:{title:string})=>source.title),[third.title,older.title,news.title]);
    assert.equal(calls[3].context.articlePriceContext,undefined);
    assert.deepEqual(compared.articleCharts,calls[3].context.articlePriceContexts);
    for (const [index,article] of [third,older,news].entries()) {
      const {articleId,label,newsLabel,title,...snapshot}=compared.articleCharts[index];
      assert.equal(articleId,article.id);
      assert.equal(label,`日线${index+1}`);
      assert.equal(newsLabel,`新闻${index+1}`);
      assert.equal(title,compared.news[index].title);
      assert.equal(snapshot.comparison.publishedAt,article.publishedAt);
      assert.deepEqual(snapshot,await (await priceContext(article)).json());
    }
    const deduped=await send({question:'比较两篇',articleIds:[older.id,older.id,news.id],online:false});
    assert.equal(deduped.status,200);
    assert.deepEqual((await deduped.json()).articleCharts.map((item:{label:string})=>item.label),['日线1','日线2']);
    assert.deepEqual(calls[4].context.selectedArticles.map((source:{title:string})=>source.title),[older.title,news.title]);
    const enabledSettings=getSettings(store);
    saveSettings(store,{...enabledSettings,news:{...enabledSettings.news,enabled:false}});
    assert.deepEqual(await (await priceContext(older)).json(),priceHistory,'saved chart remains available when news is disabled');
    assert.equal((await send({question:'比较旧闻和日线',articleId:older.id,online:false})).status,409);
    assert.equal((await send({question:'比较旧闻和日线',articleIds:[older.id,news.id],online:false})).status,409);
    assert.equal(calls.length,5);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

test('multi-article price evidence preserves missing coverage and the separately pinned chart',async()=>{
  const store=new Store(), at=new Date('2026-11-19T07:00:00Z'), instrument=CATALOGUE[3];
  const bars=[
    {time:'2026-11-17T00:00:00Z',sessionDate:'2026-11-16',open:'60',high:'61',low:'59',close:'60'},
    {time:'2026-11-18T00:00:00Z',sessionDate:'2026-11-17',open:'60',high:'63',low:'59',close:'62'},
    {time:'2026-11-19T00:00:00Z',sessionDate:'2026-11-18',open:'62',high:'65',low:'61',close:'64'},
  ];
  const published=['2026-11-19T01:10:00Z','2026-11-01T00:00:00Z',null] as const;
  const items=published.map((publishedAt,i):NewsItem=>({
    id:`news-context-${i}`,title:`Bitcoin report ${i}`,source:'Fixture publication',tier:'media',
    url:`https://example.com/bitcoin/${i}`,content:'Bitcoin report.',publishedAt,receivedAt:at.toISOString(),
    instrumentIds:[instrument.id],status:'pending',
  }));
  store.put('instruments',instrument);
  for (const item of items) store.put('newsItems',item);
  let sent: unknown;
  try {
    const answer=await answerAssetResearch({store,instrument,at,bars,settings:{enabled:true,timezone:'Asia/Shanghai'},
      articleIds:items.map(item=>item.id),anchor:bars[0].time,question:'这三篇报道的行情以及我选的日线是什么？',online:false,
      ai:{complete:async input=>{
        sent=JSON.parse(input.prompt).articlePriceContexts;
        return {content:'【日线1】【日线2】【日线3】',model:'fixture'};
      }}});
    assert.equal(answer.chart?.anchor,bars[0].time);
    assert.equal(answer.chart?.publication,undefined);
    assert.deepEqual(answer.articleCharts,sent);
    const [latest,older,undated]=answer.articleCharts!;
    assert.equal(latest.status,'available');
    assert.equal(latest.comparison.closeAtOrBefore.close,'64');
    assert.equal(latest.comparison.closeAfter,null);
    assert.equal(older.status,'before-history');
    assert.equal(older.earliest,'2026-11-16');
    assert.equal(undated.status,'missing-publication');
    assert.deepEqual(answer.articleCharts?.map(item=>item.label),['日线1','日线2','日线3']);
    const single=await answerAssetResearch({store,instrument,at,bars,settings:{enabled:true,timezone:'Asia/Shanghai'},
      articleIds:[items[1].id],question:'这篇旧闻的收盘价是什么？',online:false,
      ai:{complete:async ()=>({content:'早于已保存的收盘日线。',model:'fixture'})}});
    assert.equal(single.chart?.publicationArticleId,undefined);
    assert.deepEqual(single.articleCharts,[{...older,label:'日线1',newsLabel:'新闻1'}]);
  } finally {store.close();}
});

test('Tavily citations retain the exact snippets and numbering the model received',async()=>{
  const store=new Store(), at=new Date('2026-11-19T07:00:00Z'), instrument=CATALOGUE[3];
  const key='fixture-research-citation-key';
  const url='https://www.sec.gov/Archives/bitcoin-disclosure';
  const service=createNewsService({store,getSettings:()=>getSettings(store).news,getInstruments:()=>[instrument],
    now:()=>at,tavilyApiKey:key,ai:{complete:async()=>{throw Error('Search may not call AI');}},
    fetchImpl:async()=>Response.json({results:[{url:url+'?utm_campaign=test',title:'Bitcoin disclosure',
      content:'Bitcoin disclosure <script>removed()</script> &lt;b&gt;treated as text&lt;/b&gt; '+key+' '+('材料'.repeat(600)),score:0.95}]})});
  let sent: unknown;
  try {
    const answer=await answerAssetResearch({store,instrument,bars:[],settings:{enabled:false,timezone:'Asia/Shanghai'},at,
      question:'查找这个 Bitcoin 监管披露的依据。',online:true,search:service.searchResearch,
      ai:{complete:async input=>{
        assert.equal(input.webSearch,false);
        sent=JSON.parse(input.prompt).external;
        return {model:'fixture',content:'见【联网1】。',sources:[{title:'Other',url:'https://example.org/extra'}]};
      }}});
    assert.deepEqual(answer.external,sent);
    assert.equal(answer.external.length,1);
    const [source]=answer.external;
    assert.equal(source.label,'联网1');
    assert.equal(source.url,url);
    assert.equal(source.institution,true);
    assert.match(source.excerpt??'',/^Bitcoin disclosure <b>treated as text<\/b> \[redacted\]/);
    assert.doesNotMatch(JSON.stringify(answer),/removed\(\)|fixture-research-citation-key|example\.org/);
    assert.ok(source.excerpt!.length<=1000);
    assert.equal(service.status().fullText.usedToday,1);
  } finally {store.close();}
});

test('research Tavily uses shared search limits and returns only public, bounded snippets',async()=>{
  const store=new Store(), settings=getSettings(store), at=new Date('2026-11-19T07:00:00Z');
  const key='fixture-tavily-research-secret';
  let calls=0;
  const service=createNewsService({store,getSettings:()=>settings.news,getInstruments:()=>[],now:()=>at,
    ai:{complete:async()=>{throw new Error('Search cannot call the AI model');}},tavilyApiKey:key,tavilyDailyLimit:2,
    fetchImpl:async (url,init)=>{
      assert.equal(url,'https://api.tavily.com/search');
      assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+key);
      const payload=JSON.parse(String(init?.body));
      assert.equal(payload.include_raw_content,false);
      assert.equal(payload.search_depth,'basic');
      assert.equal(payload.max_results,12);
      assert.equal(payload.topic,'news');
      if (++calls===2) return Response.json({results:[
        {title:'BTC/USDT价格、走势、市值和最新消息 - moomoo',url:'https://www.moomoo.com/stock/BTCUSDT',content:'Bitcoin price'},
      ]});
      return Response.json({results:[
        {title:'Bitcoin 公开资料',url:'https://exchange.example/notice?utm_source=feed',content:'摘录 '+key},
        {title:'已保存的 Bitcoin 新闻',url:'https://example.com/news?fbclid=track',content:'Bitcoin news'},
        {title:'局域网',url:'https://127.0.0.1/private',content:'不可用'},
        {title:'缺少摘录',url:'https://exchange.example/empty'},
      ]});
    },
  });
  try{
    const plan=planResearchSearch({instrument:CATALOGUE[3],question:'比特币最近的新闻',now:at,savedUrls:['https://example.com/news?utm_source=feed']});
    const sources=await service.searchResearch(plan);
    assert.deepEqual(sources,[{title:'Bitcoin 公开资料',url:'https://exchange.example/notice',excerpt:'摘录 [redacted]'}]);
    assert.equal(service.status().fullText.usedToday,1);
    assert.deepEqual(await service.searchResearch(plan),[]);
    await assert.rejects(()=>service.searchResearch(plan),/达到今日额度/);
  }finally{store.close();}
});

test('research exposes the same bounded article snapshot passed to AI, before and after optional retrieval',async()=>{
  const store=new Store(), instrument=CATALOGUE[3], at=new Date('2026-11-19T07:00:00Z');
  const title='Bitcoin exchange publishes settlement rules';
  const item:NewsItem={id:'lookup',title,source:'Fixture',url:'https://news.google.com/rss/articles/old',content:title,tier:'media',
    publishedAt:at.toISOString(),receivedAt:at.toISOString(),instrumentIds:[instrument.id],status:'pending'};
  const actual='https://example.com/settlement-rules';
  const body='The exchange published the scope, dates, and verification requirements for the settlement rule. The policy only concerns listed Bitcoin counterparties and does not set a price. '.repeat(8);
  let extraCalls=0;
  const service=createNewsService({store,getInstruments:()=>[instrument],getSettings:()=>({...getSettings(store).news,enabled:true}),now:()=>at,
    ai:{complete:async()=>{throw Error('Preparation must not run a model call');}},tavilyApiKey:'fixture-article-key',
    fetchImpl:async()=>{extraCalls++;return Response.json({results:[{title,url:actual,raw_content:body}]});}});
  store.put('instruments',instrument);
  store.put('newsItems',item);
  let sent:any;
  const ask=(online:boolean)=>answerAssetResearch({
    store,instrument,at,settings:{enabled:true,timezone:'Asia/Shanghai'},question:'核对报道',articleIds:[item.id],bars:[],online,
    search:online?async()=>[{title,url:actual,excerpt:body.slice(0,200)}]:undefined,
    ai:{complete:async input=>{sent=JSON.parse(input.prompt);return {content:'来源见【新闻1】。',model:'fixture'};}},
    readMaterial:service.researchMaterial,prepareMaterial:service.prepareResearchMaterial,
  });
  try{
    const before=await ask(false);
    assert.equal(before.news[0].material?.kind,'title');
    assert.equal(extraCalls,0);
    const after=await ask(true);
    assert.equal(after.news[0].material?.kind,'related');
    assert.equal(after.news[0].material?.url,actual);
    assert.equal(after.news[0].material?.excerpt.length,900);
    assert.deepEqual(after.news[0].material,sent.news[0].material);
    assert.deepEqual(after.external,[],'the same URL is not presented as independent evidence');
    assert.equal(extraCalls,1);
    assert.equal((await ask(false)).news[0].material?.kind,'related');
    assert.equal(extraCalls,1);
    assert.equal(before.news[0].material?.kind,'title');
  }finally{store.close();}
});

test('research aligns queries and source ranking with the selected news and exact mainland ETF identity',()=>{
  const at=new Date('2026-11-19T07:00:00Z');
  const plan=planResearchSearch({instrument:CATALOGUE[3],question:'请用三句话依次引用【联网1】，核对这次可转换债券公告。请逐字保留编号。',
    title:'MARA convertible debt offering after Bitcoin sale',publishedAt:'2026-08-03T00:00:00Z',now:at,savedUrls:[]});
  assert.match(plan.query,/Bitcoin.*MARA convertible debt offering.*债券公告/);
  assert.doesNotMatch(plan.query,/BTC-USDT|联网1|逐字|三句话/);
  assert.equal(plan.topic,'general');
  const candidates=[
    {title:'Bitcoin exchange volume hits high',url:'https://example.org/unrelated-btc',excerpt:'Daily Bitcoin trading volumes',score:0.99},
    {title:'Live Bitcoin Price, Charts & News - BTC Today | eToro',url:'https://www.etoro.com/markets/btc',excerpt:'Bitcoin. MARA announces debt offering.',score:1},
    {title:'MARA Bitcoin convertible debt sale',url:'https://example.org/report',excerpt:'MARA announces a debt offering',score:0.9},
    {title:'MARA Bitcoin convertible debt sale',url:'https://www.sec.gov/Archives/notice',excerpt:'MARA announces a debt offering',score:0.8},
    {title:'Central bank economic outlook',url:'https://www.federalreserve.gov/news',excerpt:'Consumer price growth remains steady',score:0.99},
  ];
  assert.deepEqual(rankResearchSources(plan,candidates).map(item=>[item.url,item.institution]),
    [['https://www.sec.gov/Archives/notice',true],['https://example.org/report',undefined]]);
  const event=planResearchSearch({instrument:CATALOGUE[3],question:'查公司公告和其他报道',
    title:'MARA prices $185M debt offering after $1.1B Bitcoin sale',now:at,savedUrls:[]});
  assert.match(event.query,/\$185M.*\$1.1B.*press release/);
  assert.deepEqual(rankResearchSources(event,[
    {title:'MARA offers $1 billion of debt to buy Bitcoin',url:'https://example.org/another-offering',excerpt:'A separate transaction.'},
    {title:'MARA 比特币融资',url:'https://example.org/this-offering',excerpt:'MARA 发行 1.85 亿美元债券并出售价值 11 亿美元的 Bitcoin。'},
  ]).map(item=>item.url),['https://example.org/this-offering']);

  const etf:Instrument={...CATALOGUE[0],name:'半导体ETF',market:'cn',type:'etf',symbol:'SSE:512480',priceId:'sh512480',newsKeywords:['半导体ETF','512480']};
  const etfPlan=planResearchSearch({instrument:etf,question:'查找基金招募说明书和分红公告',now:at,savedUrls:[]});
  assert.match(etfPlan.query,/^512480/);
  assert.ok(etfPlan.preferredDomains?.includes('sse.com.cn'));
  assert.equal(etfPlan.topic,'general');
  const records=[
    {title:'半导体ETF（588170）基金招募说明书和分红公告',url:'https://www.sse.com.cn/other',excerpt:'半导体ETF基金分红公告',score:1},
    {title:'半导体ETF（512480）基金新增代办券商',url:'https://www.sse.com.cn/other-kind.pdf',excerpt:'详情参见 512480 基金招募说明书',score:1},
    {title:'半导体ETF联接C(007301)产品资料概要',url:'https://www.sse.com.cn/feeder.pdf',excerpt:'跟踪的是 512480 ETF',score:1},
    {title:'半导体ETF（512480）基金招募说明书',url:'https://www.sse.com.cn/current',excerpt:'512480 基金合同',score:0.5},
  ];
  assert.deepEqual(rankResearchSources(etfPlan,records).map(item=>item.url),['https://www.sse.com.cn/current']);
  const comparison=planResearchSearch({instrument:CATALOGUE[3],question:'对照报道和日线【日线 １】[日线2]',
    comparisonTitles:['MARA announces issuance','FOMC releases rate statement','Settlement updates confirmed'],now:at,savedUrls:[]});
  assert.match(comparison.query,/对照报道.*MARA announces issuance.*FOMC releases rate statement.*Settlement updates confirmed/u);
  assert.doesNotMatch(comparison.query,/日线\s*[12１２]/u);
});

test('a completed search with no relevant pages still answers using saved prices and reports the missing evidence',async()=>{
  const store=new Store(), instrument=CATALOGUE[3], at=new Date('2026-11-19T07:00:00Z');
  try{
    let requests=0;
    const answer=await answerAssetResearch({store,instrument,at,settings:{enabled:false,timezone:'Asia/Shanghai'},
      bars:[{time:'2026-11-18T00:00:00Z',open:'8',high:'10',low:'7',close:'9'}],
      question:'能核对哪份新闻？',online:true,search:async()=>{requests++;return [];},
      ai:{complete:async data=>{
        assert.equal(data.webSearch,false);
        assert.equal(JSON.parse(data.prompt).searchFoundNoRelevantSources,true);
        return {content:'只可核对【日线】。',model:'fixture'};
      }}});
    assert.equal(requests,1);
    assert.equal(answer.searched,true);
    assert.deepEqual(answer.external,[]);
    assert.equal(answer.chart?.sessions,1);
  }finally{store.close();}
});
