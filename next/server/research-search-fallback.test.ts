import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { NewsItem } from '../shared/contracts.ts';
import type { ResearchAnswer } from '../shared/research.ts';
import { createApplication } from './app.ts';
import { AppError, createPosition, getSettings, saveSettings } from './domain.ts';
import { answerAssetResearch } from './asset-research.ts';
import { CATALOGUE } from './market.ts';
import { Store } from './store.ts';

test('research falls back once to the configured model when Tavily cannot complete',async()=>{
  const key='tavily-integration-fixture';
  const originalKey=process.env.TAVILY_API_KEY, originalLimit=process.env.TAVILY_DAILY_LIMIT;
  process.env.TAVILY_API_KEY=key;
  process.env.TAVILY_DAILY_LIMIT='10';
  const store=new Store(), at=new Date('2026-11-19T08:00:00Z'), instrument=CATALOGUE[3];
  const token='fixture-research-token';
  const position=createPosition({holdingEnabled:false},instrument.id,at);
  const article:NewsItem={id:'btc-fallback-report',title:'Bitcoin exchange volume and settlement',source:'Publisher',
    url:'https://publisher.example.org/bitcoin',tier:'media',content:'Bitcoin exchange volumes changed during the settlement window. '.repeat(8),
    publishedAt:'2026-11-18T16:30:00Z',receivedAt:at.toISOString(),instrumentIds:[instrument.id],status:'pending'};
  const bars=[
    {time:'2026-11-18T00:00:00Z',sessionDate:'2026-11-17',open:'60',high:'64',low:'58',close:'61'},
    {time:'2026-11-19T00:00:00Z',sessionDate:'2026-11-18',open:'61',high:'68',low:'59',close:'63'},
  ];
  store.put('instruments',instrument);
  store.put('positions',position);
  store.put('bars',{id:instrument.id,bars,fetchedAt:at.toISOString()});
  store.put('newsItems',article);
  const settings=getSettings(store);
  saveSettings(store,{...settings,news:{...settings.news,enabled:true},
    ai:{...settings.ai,enabled:true,protocol:'openai',baseUrl:'https://aiping.cn/api/v1',model:'GLM-5.3-Flash'}});
  let upstream: 'timeout'|'rate-limit'|'invalid'|'empty'|'sources'='timeout';
  let searchCalls=0;
  let nativeVerified = true;
  const modelRequests:Array<{model:string;tools?:unknown;messages:Array<{content:string}>}>=[];
  const {app}=createApplication({store,token,now:()=>at,serverAiKey:'fixture-model-key',fetchImpl:async (url,init)=>{
    if (url==='https://api.tavily.com/search') {
      searchCalls++;
      assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+key);
      if (upstream==='timeout') throw new DOMException('timed out','TimeoutError');
      if (upstream==='rate-limit') return new Response(null,{status:429});
      if (upstream==='invalid') return new Response('invalid response body');
      return Response.json({results:upstream==='empty' ? [] : [
        {title:'Bitcoin exchange volume and settlement',url:'https://example.org/bitcoin-report',content:'Bitcoin exchange volume, settlement and the reporting window.'},
      ]});
    }
    assert.equal(url,'https://aiping.cn/api/v1/chat/completions');
    const request = JSON.parse(String(init?.body));
    modelRequests.push(request);
    const verified = request.tools && nativeVerified;
    return Response.json({choices:[{message:{content:'见【新闻1】及【日线】。',annotations:verified ? [
      {type:'url_citation',url_citation:{title:'Settlement notice',url:'https://exchange.example.org/notice'}},
    ] : []},finish_reason:'stop'}],usage:{server_tool_use:{tool_search:verified ? 1 : 0}}});
  }});
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/v1/positions/'+encodeURIComponent(position.id)+'/research/ask';
  const ask=async(question:string,online=true)=>{
    const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({question,online,articleIds:[article.id],anchor:bars[0].time})});
    assert.equal(response.status,200,await response.clone().text());
    return response.json() as Promise<ResearchAnswer>;
  };
  try {
    const budgetId='tavily:2026-11-19';
    store.put('newsUsage',{id:budgetId,count:10});
    const limited=await ask('当天额度用尽仍回答');
    assert.equal(limited.searchFallback,'daily-limit');
    assert.equal(limited.searched,false);
    assert.equal(searchCalls,0);
    assert.equal(modelRequests.length,1);
    assert.equal(limited.news[0].articleId,article.id);
    assert.equal(limited.chart?.anchor,bars[0].time);
    assert.deepEqual(limited.external,[]);
    store.put('newsUsage',{id:budgetId,count:0});
    for (const [response,reason] of [['timeout','timeout'],['rate-limit','rate-limit'],['invalid','failed']] as const) {
      upstream=response;
      const answer=await ask('核对第三方资料 '+reason);
      assert.equal(answer.searchFallback,reason);
      assert.equal(answer.searched,false);
      assert.deepEqual(answer.external,[]);
      assert.match(modelRequests.at(-1)!.messages[0].content,/仅用所给新闻和行情/);
    }
    upstream='empty';
    const empty=await ask('完成检索但没有匹配');
    assert.equal(empty.searched,true);
    assert.equal(empty.searchFallback,undefined);
    assert.equal(JSON.parse(modelRequests.at(-1)!.messages.at(-1)!.content).searchFoundNoRelevantSources,true);
    upstream='sources';
    const matched=await ask('Bitcoin exchange volume and settlement');
    assert.equal(matched.searched,true);
    assert.equal(matched.searchProvider,'tavily');
    assert.ok(matched.external.some(source=>source.excerpt));
    const offline=await ask('本次主动关闭联网',false);
    assert.equal(offline.searched,false);
    assert.equal(offline.searchFallback,undefined);
    assert.equal(searchCalls,5);
    assert.equal(modelRequests.length,7);
    assert.ok(modelRequests.every(request=>request.model==='GLM-5.3-Flash' && !request.tools));

    saveSettings(store,{...getSettings(store),ai:{...getSettings(store).ai,model:'DeepSeek-V4.1-Flash-1017'}});
    store.put('newsUsage',{id:budgetId,count:10});
    const native=await ask('Tavily 的每日额度用完，搜索交易所的结算资料');
    assert.equal(native.searchProvider,'aiping');
    assert.equal(native.searchFallback,undefined);
    assert.equal(native.searched,true);
    assert.equal(searchCalls,5,'a local limit prevents an upstream Tavily request');
    assert.equal(modelRequests.length,8,'a successful native search answers in one model call');
    assert.equal(modelRequests.at(-1)!.model,'DeepSeek-V4.1-Flash-1017');
    assert.deepEqual(modelRequests.at(-1)!.tools,[{type:'deepseek_web_search'}]);
    assert.deepEqual(native.external,[{label:'搜索来源 1',title:'Settlement notice',url:'https://exchange.example.org/notice'}]);
    const nativeContext=JSON.parse(modelRequests.at(-1)!.messages.at(-1)!.content);
    assert.deepEqual(native.news[0].material,nativeContext.news[0].material);
    assert.equal(native.chart?.anchor,bars[0].time);

    store.put('newsUsage',{id:budgetId,count:0});
    upstream='rate-limit';
    const limitedUpstream=await ask('上游限流时如何核对交易所公告');
    assert.equal(limitedUpstream.searchProvider,'aiping');
    assert.equal(searchCalls,6);
    assert.equal(modelRequests.length,9);

    nativeVerified = false;
    const unverified=await ask('使用新闻和日线，联网没有可核对来源');
    assert.equal(unverified.searchFallback,'rate-limit');
    assert.equal(unverified.searchProvider,undefined);
    assert.equal(unverified.searched,false);
    assert.deepEqual(unverified.external,[]);
    assert.equal(modelRequests.length,11);
    assert.ok(modelRequests.at(-2)!.tools);
    assert.equal(modelRequests.at(-1)!.tools,undefined);
    assert.equal(modelRequests.at(-2)!.messages.at(-1)!.content,modelRequests.at(-1)!.messages.at(-1)!.content);
  } finally {
    if (originalKey===undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY=originalKey;
    if (originalLimit===undefined) delete process.env.TAVILY_DAILY_LIMIT; else process.env.TAVILY_DAILY_LIMIT=originalLimit;
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});

test('search outage or empty results do not call the model without saved evidence',async()=>{
  const store=new Store(), instrument=CATALOGUE[3], at=new Date('2026-11-19T08:00:00Z');
  const request={store,instrument,at,bars:[],settings:{enabled:false,timezone:'Asia/Shanghai'},question:'怎样核对？',online:true,
    ai:{complete:async()=>{throw new Error('No model call expected');}}};
  try {
    await assert.rejects(()=>answerAssetResearch({...request,search:async()=>{throw new AppError('quota',429,'RESEARCH_SEARCH_LIMIT');}}),
      (error:AppError)=>error.code==='RESEARCH_EVIDENCE_UNAVAILABLE' && /额度已用完/.test(error.message));
    await assert.rejects(()=>answerAssetResearch({...request,search:async()=>[]}),
      (error:AppError)=>error.code==='RESEARCH_EVIDENCE_UNAVAILABLE' && /未找到相关资料/.test(error.message));
    await assert.rejects(()=>answerAssetResearch({...request,nativeSearch:false}),
      (error:AppError)=>error.code==='RESEARCH_EVIDENCE_UNAVAILABLE' && /暂不可用/.test(error.message));
    await assert.rejects(()=>answerAssetResearch({...request,search:async()=>{throw new Error('internal bug');}}),/internal bug/);
  } finally {store.close();}
});
