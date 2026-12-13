import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Store } from './store.ts';
import { DEFAULT_SETTINGS, getSettings, saveSettings } from './domain.ts';
import { AIPING_BASE, createAiClient, runtimeAiSettings } from './ai.ts';
import { createApplication } from './app.ts';
const key='aiping-regression-secret';
const settings={...DEFAULT_SETTINGS.ai,enabled:true,model:'DeepSeek-V4.1-Flash-1017',baseUrl:AIPING_BASE,apiKey:key,officialOnly:true};
const task={system:'test',prompt:'public input',purpose:'route',maxTokens:512,reasoning:'off' as const};
const response=()=>Response.json({is_fallback:false,provider:'-',choices:[{message:{content:'连接正常。'},finish_reason:'stop'}]});

test('AIPing pins official routes with no fallbacks; GLM uses supported thinking with a sufficient budget',async()=>{
 for(const [model,provider] of [['DeepSeek-V4.1-Flash-1017','DeepSeek'],['GLM-5.3-Flash','智谱']]){
  const store=new Store();try{
   const ai=createAiClient({store,getSettings:()=>({...settings,model}),fetchImpl:(async(url,init)=>{assert.equal(url,AIPING_BASE+'/chat/completions');const b=JSON.parse(String(init?.body));assert.deepEqual(b.extra_body,{provider:{only:[provider],allow_fallbacks:false}});assert.equal(b.stream,false);if(provider==='智谱'){assert.deepEqual(b.thinking,{type:'enabled'});assert.equal(b.reasoning_effort,'low');assert.ok(b.max_tokens>=4096);}else assert.deepEqual(b.thinking,{type:'disabled'});return response();}) as typeof fetch});
   assert.equal((await ai.complete(task)).content,'连接正常。');
  }finally{store.close();}
 }
});

test('official routing is part of receipt identity, fallback results are not accepted',async()=>{
 const store=new Store();let strict=false,calls=0;
 try{
  const ai=createAiClient({store,getSettings:()=>({...settings,officialOnly:strict}),fetchImpl:(async()=>{calls++;return strict?Response.json({is_fallback:true,choices:[{message:{content:'wrong route'}}]}):response();}) as typeof fetch});
  await ai.complete(task);strict=true;await assert.rejects(ai.complete(task),{code:'AI_ROUTE'});assert.equal(calls,2);
 }finally{store.close();}
});

test('AIPing streams both official models, redacts split credentials and reuses the completed report', async () => {
 for (const [model, provider] of [['DeepSeek-V4.1-Flash-1017', 'DeepSeek'], ['GLM-5.3-Flash', '智谱']]) {
  const store = new Store();
  const encoder = new TextEncoder();
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  const received: string[] = [], joined: string[] = [];
  let onFirstText!: () => void;
  const firstText = new Promise<void>(resolve => { onFirstText = resolve; });
  const prefix = '公开行情数据。'.repeat(12);
  const body = new ReadableStream<Uint8Array>({start(controller) { upstream = controller; }});
  const enqueue = (data: unknown) => upstream.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\r\n\r\n`));
  let calls = 0;
  try {
   const ai = createAiClient({store, getSettings: () => ({...settings, model}), fetchImpl: async (_url, init) => {
    calls++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.stream, true);
    assert.deepEqual(request.extra_body, {provider:{only:[provider],allow_fallbacks:false}});
    return new Response(body, {headers:{'Content-Type':'text/event-stream'}});
   }});
   const completion = ai.complete(task, text => { received.push(text); onFirstText(); });
   enqueue({choices:[{delta:{reasoning_content:'内部推理不得显示',content:prefix + key.slice(0,8)}}]});
   await firstText;
   assert.ok(received.join('').startsWith('公开行情数据。'));
   const concurrent = ai.complete(task, text => joined.push(text));
   enqueue({choices:[{delta:{content:key.slice(8) + '。结论保留。'},finish_reason:'stop'}],is_fallback:false});
   upstream.enqueue(encoder.encode('data: [DONE]\n\n'));
   upstream.close();
   const report = await completion;
   assert.equal(report.content, `${prefix}[redacted]。结论保留。`);
   assert.equal(received.join(''), report.content);
   assert.equal(joined.join(''), report.content);
   assert.equal((await concurrent).content, report.content);
   assert.equal((await ai.complete(task)).cached, true);
   assert.equal(calls, 1);
   assert.ok(!JSON.stringify(store.list('ai_receipts')).includes(key));
  } finally { store.close(); }
 }
});

test('incomplete, truncated and fallback streams never produce cached reports', async () => {
 const store = new Store();
 try {
  const cases = [
   [{choices:[{delta:{content:'报告片段'}}]}, 'AI_STREAM_INCOMPLETE'],
   [{choices:[{delta:{content:'报告片段'},finish_reason:'length'}]}, 'AI_TRUNCATED'],
   [{choices:[{delta:{content:'回退结果'},finish_reason:'stop'}],is_fallback:true}, 'AI_ROUTE'],
  ] as const;
  for (const [frame, code] of cases) {
   const ai = createAiClient({store, getSettings: () => settings, fetchImpl: async () => new Response(
    `data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {headers:{'Content-Type':'text/event-stream'}},
   )});
   await assert.rejects(ai.complete({...task, purpose:code}, () => {}), {code});
  }
  assert.deepEqual(store.list<{status:string}>('ai_receipts').map(receipt => receipt.status), ['failed','failed','failed']);
 } finally { store.close(); }
});

test('native search requires actual tool-use receipt and safe citations, reuses successful evidence',async()=>{
 const store=new Store();let calls=0;
 try{
 const ai=createAiClient({store,getSettings:()=>settings,fetchImpl:(async(_url,init)=>{calls++;assert.deepEqual(JSON.parse(String(init?.body)).tools,[{type:'deepseek_web_search'}]);return Response.json({usage:{server_tool_use:{tool_search:2}},choices:[{message:{content:`公开证据 ${key}`,annotations:[{type:'url_citation',url_citation:{title:'source',url:'https://example.com/evidence'}},{type:'url_citation',url_citation:{url:'javascript:alert(1)'}}]},finish_reason:'stop'}]});}) as typeof fetch});
 const result=await ai.complete({...task,webSearch:true});assert.equal(result.searchCalls,2);assert.equal(result.sources?.length,1);assert.ok(!result.content.includes(key));assert.equal((await ai.complete({...task,webSearch:true})).cached,true);assert.equal(calls,1);assert.ok(!JSON.stringify(store.list('ai_receipts')).includes(key));
 }finally{store.close();}
});

test('uncited model prose is never treated as verified web search',async()=>{
 const store=new Store();try{
 const ai=createAiClient({store,getSettings:()=>settings,fetchImpl:(async()=>response()) as typeof fetch});await assert.rejects(ai.complete({...task,webSearch:true}),{code:'AI_SEARCH_UNVERIFIED'});
 }finally{store.close();}
});

test('search citation metadata protects credentials in new receipts and older cache hits', async () => {
 const store = new Store();
 const escapedKey = [...key].map(character => `%${character.charCodeAt(0).toString(16)}`).join('');
 const safeUrl = 'https://example.com/source';
 const unsafeUrl = `https://example.com/other?value=${escapedKey}`;
 const input = {...task, webSearch:true};
 let calls = 0;
 try {
  const ai = createAiClient({store, getSettings: () => settings, fetchImpl: async () => {
   calls++;
   const citations = [{url:safeUrl,title:`来源 ${key}`},{url:unsafeUrl,title:'应忽略'}];
   return Response.json({usage:{server_tool_use:{tool_search:1}}, choices:[{message:{content:'公开证据',annotations:citations.map(url_citation => ({type:'url_citation',url_citation}))}}]});
  }});
  const expected = [{url:safeUrl,title:'来源 [redacted]'}];
  assert.deepEqual((await ai.complete(input)).sources, expected);
  assert.doesNotMatch(JSON.stringify(store.list('ai_receipts')), /aiping-regression-secret|%61%69%70/);
  const [receipt] = store.list<{id:string}>('ai_receipts');
  store.put('ai_receipts', {...receipt,sources:[{url:safeUrl,title:`来源 ${key}`},{url:unsafeUrl,title:'应忽略'}]});
  const cached = await ai.complete(input);
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.sources, expected);
  assert.equal(calls, 1);
 } finally { store.close(); }
});

test('managed credentials stay out of HTTP settings/dashboard/export and cannot be redirected via settings',async()=>{
 const store=new Store();saveSettings(store,{...structuredClone(DEFAULT_SETTINGS),ai:{...settings,apiKey:''}});
 let calls=0;
 const {app}=createApplication({store,token:'aiping-test-access-token',serverAiKey:key,fetchImpl:(async(url,init)=>{calls++;assert.equal(url,AIPING_BASE+'/chat/completions');assert.equal((init?.headers as Record<string,string>).Authorization,`Bearer ${key}`);return response();}) as typeof fetch});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
 const request=async(path:string,body?:unknown)=>fetch(base+path,{method:body?'PUT':'GET',headers:{Authorization:'Bearer aiping-test-access-token','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 try{
 for(const path of ['/settings','/dashboard','/export']){const r=await request(path);assert.equal(r.status,200);assert.ok(!(await r.text()).includes(key));}
 const pub=await (await request('/settings')).json();assert.equal(pub.ai.credentialSource,'server');assert.equal(pub.ai.apiKeyConfigured,true);assert.equal(pub.ai.apiKey,'');
 for(const ai of [{baseUrl:'https://evil.example/v1'},{protocol:'anthropic'},{apiKey:'replacement'},{officialOnly:false},{model:'unconfigured'}])assert.equal((await request('/settings',{ai})).status,400);
 assert.equal((await request('/settings',{ai:{model:'GLM-5.3-Flash',apiKey:''}})).status,200);
 assert.equal((await fetch(base+'/ai/test',{method:'POST',headers:{Authorization:'Bearer aiping-test-access-token'}})).status,200);assert.equal(calls,1);
 assert.equal((await fetch(base+'/settings')).status,401);assert.ok(!JSON.stringify(store.list('settings')).includes(key));
 assert.equal(runtimeAiSettings(settings,key).baseUrl,AIPING_BASE);
 }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();}
});

test('a managed connection draft can fail, retry and reuse a receipt without changing the active model', async () => {
  const store = new Store();
  const original = {...structuredClone(DEFAULT_SETTINGS), ai:{...settings, apiKey:'', dailyLimit:2}};
  saveSettings(store, original);
  let calls = 0;
  const {app} = createApplication({store, token:'connection-regression-access', serverAiKey:key,
    now:()=>new Date('2026-11-18T12:00:00Z'), fetchImpl:async (url, init) => {
      calls++;
      assert.equal(url, AIPING_BASE+'/chat/completions');
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`);
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.model, 'GLM-5.3-Flash');
      assert.deepEqual(payload.extra_body.provider, {only:['智谱'], allow_fallbacks:false});
      return calls === 1 ? new Response('unsanitized provider content', {status:403}) : response();
    }});
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const request = (ai: unknown, method = 'POST') => fetch(origin+(method==='POST'?'/ai/test':'/settings'), {
    method, headers:{Authorization:'Bearer connection-regression-access','Content-Type':'application/json'}, body:JSON.stringify({ai}),
  });
  try {
    for (const draft of [null, [], {model:'custom'}, {baseUrl:'https://other-provider.example/v1'}, {apiKey:'new-secret'}, {officialOnly:false}]) {
      assert.equal((await request(draft)).status, 400);
    }
    assert.equal(calls, 0);
    const draft = {model:'GLM-5.3-Flash', enabled:false, dailyLimit:1000};
    const failed = await request(draft);
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).code,'AI_AUTH');
    assert.deepEqual(getSettings(store).ai, original.ai);
    const success = await request(draft);
    assert.deepEqual(await success.json(), {model:'GLM-5.3-Flash', cached:false});
    const cached = await request(draft);
    assert.deepEqual(await cached.json(), {model:'GLM-5.3-Flash', cached:true});
    assert.equal((await request({model:original.ai.model, dailyLimit:1000})).status, 429);
    assert.equal(calls, 2);
    assert.deepEqual(getSettings(store).ai, original.ai);
    const saved = await request({model:'GLM-5.3-Flash'}, 'PUT');
    assert.equal(saved.status,200);
    assert.equal((await saved.json()).ai.apiKey,'');
    assert.equal(getSettings(store).ai.model,'GLM-5.3-Flash');
    assert.equal(getSettings(store).ai.dailyLimit,2);
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); store.close(); }
});

test('a connection draft cannot reuse a saved key at a different endpoint', async () => {
  const store = new Store();
  const original = {...structuredClone(DEFAULT_SETTINGS), ai:{...DEFAULT_SETTINGS.ai, apiKey:'old-key', model:'old-model'}};
  saveSettings(store, original);
  let calls = 0;
  const {app} = createApplication({store, token:'connection-regression-access', serverAiKey:'', fetchImpl:async (url,init)=>{
    calls++;
    assert.equal(url,'https://api.anthropic.com/v1/messages');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key'),'draft-key');
    assert.equal(headers.get('authorization'),null);
    return Response.json({content:[{type:'text',text:'draft-key'}],stop_reason:'end_turn'});
  }});
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const draft = {protocol:'anthropic',baseUrl:'https://api.anthropic.com/v1',model:'draft-model',apiKey:''};
  const request = (ai: typeof draft, method = 'POST') => fetch(origin+(method==='POST'?'/ai/test':'/settings'), {
    method, headers:{Authorization:'Bearer connection-regression-access','Content-Type':'application/json'}, body:JSON.stringify({ai}),
  });
  try {
    for (const method of ['POST','PUT']) {
      const blocked = await request(draft,method);
      assert.equal(blocked.status,400);
      assert.equal((await blocked.json()).code,'AI_KEY_REQUIRED');
    }
    assert.equal(calls,0);
    const tested = await request({...draft,apiKey:'draft-key'});
    assert.equal(tested.status,200);
    assert.deepEqual(await tested.json(),{model:'draft-model',cached:false});
    assert.equal(calls,1);
    assert.deepEqual(getSettings(store).ai,original.ai);
    assert.doesNotMatch(JSON.stringify(store.list('ai_receipts')),/old-key|draft-key/);
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); store.close(); }
});
