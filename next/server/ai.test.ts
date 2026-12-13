import test from 'node:test';
import assert from 'node:assert/strict';
import type { AiSettings, StoreLike } from '../shared/contracts.ts';
import { AiError, createAiClient, parseJsonObject } from './ai.ts';

function memoryStore(): StoreLike {
  const rows = new Map<string, any>();
  return { get: (c, id) => rows.get(`${c}:${id}`), list: c => [...rows.entries()].filter(([k]) => k.startsWith(`${c}:`)).map(([, v]) => v), put(c, row) { rows.set(`${c}:${row.id}`, row); return row; }, remove: (c, id) => { rows.delete(`${c}:${id}`); }, transaction: fn => fn() };
}
const base: AiSettings = { enabled: true, protocol: 'openai', baseUrl: 'https://model.example/v1', apiKey: 'private-key', model: 'test-model', timeoutMs: 2000, dailyLimit: 10 };
const input = { system: 'Return facts', prompt: 'asset', purpose: 'test', json: true };
const ok = () => Response.json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { total_tokens: 20 } });

test('AI sends authentication/model and reuses a successful persistent receipt', async () => {
  const store = memoryStore(); let calls = 0;
  const fetchImpl = (async (url: any, init: any) => { calls++; assert.equal(url, 'https://model.example/v1/chat/completions'); assert.equal(init.headers.Authorization, 'Bearer private-key'); assert.equal(JSON.parse(init.body).model, 'test-model'); return ok(); }) as typeof fetch;
  const client = createAiClient({ store, getSettings: () => base, fetchImpl });
  assert.equal((await client.complete(input)).cached, false);
  assert.equal((await createAiClient({ store, getSettings: () => base, fetchImpl }).complete(input)).cached, true);
  assert.equal(calls, 1);
  assert.equal(store.list<any>('ai_budget')[0].count, 1);
});

test('AI concurrent identical work shares one request, different credentials do not share results', async () => {
  const store = memoryStore(); let calls = 0; let settings = base;
  const client = createAiClient({ store, getSettings: () => settings, fetchImpl: (async () => { calls++; await new Promise(r => setTimeout(r, 10)); return ok(); }) as typeof fetch });
  await Promise.all([client.complete(input), client.complete(input)]); assert.equal(calls, 1);
  settings = { ...base, apiKey: 'another-key' }; await client.complete(input); assert.equal(calls, 2);
});

test('HTTP 401/503 are visible failures, never an empty successful result', async () => {
  for (const status of [401, 503]) {
    const store = memoryStore();
    const client = createAiClient({ store, getSettings: () => base, fetchImpl: (async () => Response.json({ error: { message: 'private-key' } }, { status })) as typeof fetch });
    await assert.rejects(client.complete(input), (error: any) => error instanceof AiError && error.message.includes(String(status)) && !error.message.includes('private-key'));
    assert.equal(store.list<any>('ai_receipts')[0].status, 'failed');
  }
});

test('malformed, truncated and empty responses fail and are not cached as completed', async () => {
  const responses = [new Response('<html>Bad gateway</html>'), Response.json({ choices: [{ message: { content: '' } }] }), Response.json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'length' }] }), new Response('data: invalid', { headers: { 'content-type': 'text/event-stream' } })];
  for (const response of responses) {
    const store = memoryStore();
    const client = createAiClient({ store, getSettings: () => base, fetchImpl: (async () => response) as typeof fetch });
    await assert.rejects(client.complete(input)); assert.equal(store.list<any>('ai_receipts')[0].status, 'failed');
  }
});
test('reasoning-only token exhaustion is truncated, retains safe diagnostics, and never becomes an answer', async () => {
  const store=memoryStore(); let calls=0;
  const reasoning='private reasoning that must never be persisted';
  const client=createAiClient({store,getSettings:()=>base,fetchImpl:(async()=>{calls++;return Response.json({choices:[{message:{role:'assistant',content:null,reasoning_content:reasoning},finish_reason:'length'}],usage:{prompt_tokens:4215,completion_tokens:2500,completion_tokens_details:{reasoning_tokens:2500,private_text:reasoning},private_api_key:'private-key'}});}) as typeof fetch});
  await assert.rejects(client.complete({...input,json:false,maxTokens:2500}),{code:'AI_TRUNCATED'});
  assert.equal(calls,1); const receipt=store.list<any>('ai_receipts')[0];
  assert.equal(receipt.status,'failed'); assert.equal(receipt.diagnostics.finishReason,'length'); assert.equal(receipt.diagnostics.contentType,'null'); assert.equal(receipt.diagnostics.reasoningLength,reasoning.length); assert.equal(receipt.usage.completion_tokens_details.reasoning_tokens,2500);
  assert.equal(receipt.content,undefined); assert.doesNotMatch(JSON.stringify(receipt),/private reasoning|private-key|private_text|private_api_key/);
});
test('manual prose disables thinking only on known DeepSeek OpenAI-compatible models; structured defaults are unchanged', async () => {
  for(const [model,protocol,off,expected] of [['auto/deepseek-v4.1-flash','openai',true,true],['deepseek-chat','openai',true,true],['test-model','openai',true,false],['claude-model','anthropic',true,false],['auto/deepseek-v4.1-flash','openai',false,false]] as const){
    const client=createAiClient({store:memoryStore(),getSettings:()=>({...base,model,protocol}),fetchImpl:(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.deepEqual(body.thinking,expected?{type:'disabled'}:undefined);assert.equal(body.reasoning_effort,expected?'none':undefined);assert.equal(body.max_tokens,4096);return protocol==='anthropic'?Response.json({content:[{type:'text',text:'finished'}],stop_reason:'end_turn'}):Response.json({choices:[{message:{content:'finished'},finish_reason:'stop'}]});}) as typeof fetch});
    assert.equal((await client.complete({system:'facts',prompt:'public prices',purpose:'manual-prose',maxTokens:4096,...(off?{reasoning:'off' as const}:{})})).content,'finished');
  }
});

test('Anthropic request uses separate system and text blocks, no malformed thinking nesting', async () => {
  const client = createAiClient({ store: memoryStore(), getSettings: () => ({ ...base, protocol: 'anthropic', baseUrl: 'https://model.example' }), fetchImpl: (async (url: any, init: any) => {
    assert.equal(url, 'https://model.example/v1/messages'); assert.equal(init.headers['x-api-key'], 'private-key');
    const body = JSON.parse(init.body); assert.equal(body.system, input.system); assert.equal(body.messages[0].role, 'user'); assert.equal(body.thinking, undefined); assert.equal(body.stream, false);
    return Response.json({ content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn' });
  }) as typeof fetch });
  assert.equal((await client.complete(input)).content, '{"ok":true}');
});

test('disabled/blank model and budget limits prevent network calls', async () => {
  let calls = 0; let settings = { ...base, enabled: false, dailyLimit: 1 };
  const store = memoryStore(); const client = createAiClient({ store, getSettings: () => settings, fetchImpl: (async () => { calls++; return ok(); }) as typeof fetch });
  await assert.rejects(client.complete(input), { code: 'AI_DISABLED' });
  settings = { ...settings, enabled: true, model: '' }; await assert.rejects(client.complete(input), { code: 'AI_CONFIG' });
  settings = { ...settings, model: 'test' }; await client.complete(input);
  await assert.rejects(client.complete({ ...input, prompt: 'another' }), { code: 'AI_BUDGET' });
  assert.equal(calls, 1);
});

test('failed network attempts consume budget and keep unknown billing outcome', async () => {
  const store = memoryStore(); const client = createAiClient({ store, getSettings: () => base, fetchImpl: (async () => { throw new Error('request private-key timeout'); }) as typeof fetch });
  await assert.rejects(client.complete(input), (error: any) => error.code === 'AI_NETWORK' && !error.message.includes('private-key'));
  assert.equal(store.list<any>('ai_receipts')[0].status, 'unknown'); assert.equal(store.list<any>('ai_budget')[0].count, 1);
});

test('JSON object parsing tolerates fenced output and braces inside strings', () => {
  assert.deepEqual(parseJsonObject('```json\n{"name":"braces } { and \\\"quote\\\"", "child":{"yes":true}}\n```'), { name: 'braces } { and "quote"', child: { yes: true } });
  assert.throws(() => parseJsonObject('[]'), { code: 'AI_INVALID_JSON' });
});
