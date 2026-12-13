import { Store } from './store.ts';
import { observe } from './observation.ts';
import { createHash } from 'node:crypto';
import type { AiClient, AiSettings, StoreLike } from '../shared/contracts.ts';

export class AiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 502) {
    super(message); this.name = 'AiError'; this.code = code; this.status = status;
  }
}

type Diagnostics = { finishReason: string; contentType: string; contentLength: number; reasoningLength: number; requestedMaxTokens: number };
type Sources = Array<{title: string; url: string}>;
type Receipt = { sources?: Sources; searchCalls?: number; id: string; status: 'pending' | 'succeeded' | 'failed' | 'unknown'; model: string; purpose: string; createdAt: string; completedAt?: string; content?: string; error?: string; attempts: number; usage?: unknown; diagnostics?: Diagnostics };
type Budget = { id: string; count: number; };
type CompleteInput = Parameters<AiClient['complete']>[0];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function safeSearchSource(value: unknown, title: unknown, key: string): Sources[number] | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (key && (value.includes(key) || decodeURIComponent(url.href).includes(key))) return null;
    const label = typeof title === 'string' && title.trim() ? title : url.hostname;
    return { url: url.href, title: (key ? label.replaceAll(key, '[redacted]') : label).slice(0, 300) };
  } catch { return null; }
}

/** JSON fence/explanatory prefix support retained from the legacy asset identification flow.
 * Unlike the old brace counter, quoted braces and escapes do not break extraction. */
export function parseJsonObject(text: string): Record<string, unknown> {
  const candidate = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  for (let start = 0; start < candidate.length; start++) {
    if (candidate[start] !== '{') continue;
    let depth = 0; let quoted = false; let escaped = false;
    for (let i = start; i < candidate.length; i++) {
      const c = candidate[i];
      if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { const value = JSON.parse(candidate.slice(start, i + 1)); if (value && !Array.isArray(value)) return value; } catch { break; }
      }
    }
  }
  throw new AiError('AI_INVALID_JSON', 'AI 未返回有效的 JSON 对象');
}

export const AIPING_BASE = 'https://aiping.cn/api/v1';
export function isAiping(settings: AiSettings): boolean { return settings.protocol === 'openai' && settings.baseUrl.replace(/\/+$/, '') === AIPING_BASE; }
export function officialProvider(model: string): string | undefined { return /^DeepSeek-/i.test(model) ? 'DeepSeek' : /^GLM-/i.test(model) ? '智谱' : undefined; }
export function runtimeAiSettings(settings: AiSettings, serverKey?: string): AiSettings {
  if (!serverKey) return settings;
  return {...settings, protocol:'openai', baseUrl:AIPING_BASE, apiKey:serverKey, officialOnly:true};
}

export function validateAiSettings(settings: AiSettings): void {
  if (!settings.enabled) throw new AiError('AI_DISABLED', 'AI 尚未启用，请先在设置中配置模型；基础持仓提醒不受影响', 409);
  if (!['openai', 'anthropic'].includes(settings.protocol)) throw new AiError('AI_CONFIG', '不支持的 AI 协议', 400);
  if (!settings.model?.trim()) throw new AiError('AI_CONFIG', '请填写模型名称', 400);
  let url: URL;
  try { url = new URL(settings.baseUrl); } catch { throw new AiError('AI_CONFIG', 'AI 服务地址格式无效', 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new AiError('AI_CONFIG', 'AI 地址必须为 HTTP(S)，不能含账号、查询参数或片段', 400);
  if (settings.officialOnly && (!isAiping(settings) || !officialProvider(settings.model))) throw new AiError('AI_CONFIG', '固定官方渠道仅支持 AIPing 的 DeepSeek / GLM 模型', 400);
  if (!Number.isFinite(settings.dailyLimit) || settings.dailyLimit < 1) throw new AiError('AI_CONFIG', 'AI 每日调用上限必须大于零', 400);
}

function endpoint(settings: AiSettings): string {
  let base = settings.baseUrl.trim().replace(/\/+$/, '');
  const suffix = settings.protocol === 'anthropic' ? '/messages' : '/chat/completions';
  if (base.endsWith(suffix)) return base;
  if (new URL(base).pathname === '/') base += '/v1';
  return base + suffix;
}
function safeUsage(value: any): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const pick = (input: any, keys: string[]) => Object.fromEntries(keys.filter(key => typeof input?.[key] === 'number' && Number.isFinite(input[key]) && input[key] >= 0 && input[key] <= 1e9).map(key => [key,input[key]]));
  const usage: Record<string,unknown> = pick(value,['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens']);
  for (const [key,fields] of Object.entries({completion_tokens_details:['reasoning_tokens','accepted_prediction_tokens','rejected_prediction_tokens'],prompt_tokens_details:['cached_tokens','cache_write_tokens']})) if (value[key]) usage[key]=pick(value[key],fields);
  return usage;
}

async function responseText(response: Response, maxBytes = 2_000_000): Promise<string> {
  if (Number(response.headers.get('content-length') || 0) > maxBytes) throw new AiError('AI_RESPONSE_TOO_LARGE', 'AI 响应过大');
  if (!response.body) throw new AiError('AI_EMPTY_RESPONSE', 'AI 服务没有返回内容');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); throw new AiError('AI_RESPONSE_TOO_LARGE', 'AI 响应过大'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

async function readOpenAiStream(response: Response, settings: AiSettings, emit: (text: string) => void) {
  if (!response.body) throw new AiError('AI_EMPTY_RESPONSE', 'AI 服务没有返回内容');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const key = settings.apiKey;
  let content = '', pending = '', buffer = '', finish: string | undefined, usage: unknown;
  let bytes = 0, complete = false;
  function publish(text: string, final = false) {
    pending += text;
    // Only release text that can no longer be the beginning of a split credential.
    const limit = final ? pending.length : Math.max(0, pending.length - Math.max(0, key.length - 1));
    let offset = 0, safe = '';
    while (key) {
      const match = pending.indexOf(key, offset);
      if (match < 0 || match >= limit) break;
      safe += pending.slice(offset, match) + '[redacted]';
      offset = match + key.length;
    }
    const end = Math.max(limit, offset);
    safe += pending.slice(offset, end);
    pending = pending.slice(end);
    if (safe) emit(safe);
  }
  function event(frame: string) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data.trim() === '[DONE]') { complete = true; return; }
    let payload;
    try { payload = JSON.parse(data); } catch { throw new AiError('AI_PROTOCOL', 'AI 流返回了无法读取的数据'); }
    if (payload?.error) throw new AiError('AI_PROVIDER_ERROR', 'AI 供应商返回错误，任务未完成');
    if (settings.officialOnly && payload?.is_fallback === true) throw new AiError('AI_ROUTE', '供应商返回了非指定的回退路由，结果未采用');
    const choice = payload?.choices?.[0];
    if (typeof choice?.finish_reason === 'string') finish = choice.finish_reason;
    if (payload?.usage) usage = payload.usage;
    // Only answer text is sent to the browser. Reasoning and tools are never forwarded.
    if (typeof choice?.delta?.content === 'string') {
      content += choice.delta.content;
      publish(choice.delta.content);
    }
  }
  try {
    while (!complete) {
      const { value, done } = await reader.read();
      bytes += value?.byteLength ?? 0;
      if (bytes > 2_000_000) throw new AiError('AI_RESPONSE_TOO_LARGE', 'AI 响应过大');
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) { event(frame); if (complete) break; }
      if (done) { if (!complete && buffer.trim()) event(buffer); break; }
    }
    if (!finish || !['stop', 'length'].includes(finish)) throw new AiError('AI_STREAM_INCOMPLETE', 'AI 流未返回完整结束标记，报告未保存');
    if (finish === 'stop') publish('', true);
    return { choices: [{ message: { content }, finish_reason: finish }], usage };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One authenticated server-side path for search, news, charts and reports.
 * Reuses successful results by full inputs/configuration; attempts, including failures,
 * consume the daily budget. Cache and reservations persist across restarts. */
export function createAiClient(options: {
  store: StoreLike; getSettings: () => AiSettings; fetchImpl?: typeof fetch; now?: () => Date;
}): AiClient & { testConnection: (draft?: AiSettings) => ReturnType<AiClient['complete']> } {
  const { store, getSettings } = options;
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || (() => new Date());
  const inflight = new Map<string, { promise: ReturnType<AiClient['complete']>; listeners: Set<(text: string) => void>; published: string }>();

  async function execute(input: CompleteInput, settings: AiSettings, id: string, onText?: (text: string) => void) {
    const startedAt = now();
    const cached = store.get<Receipt>('ai_receipts', id);
    if (cached?.status === 'succeeded' && cached.content) {
      const sources = cached.sources?.flatMap(source => {
        const safe = safeSearchSource(source.url, source.title, settings.apiKey);
        return safe ? [safe] : [];
      });
      if (!input.webSearch || (cached.searchCalls && sources?.length)) {
        if(store instanceof Store)observe(store,+startedAt,{'ai.cache':1});
        return { content: cached.content, model: cached.model, cached: true, sources, searchCalls: cached.searchCalls };
      }
    }
    if (cached?.status === 'pending' && startedAt.getTime() - Date.parse(cached.createdAt) < Math.max(120_000, settings.timeoutMs * 2)) {
      throw new AiError('AI_IN_PROGRESS', '相同 AI 任务正在处理，请稍后查询', 409);
    }
    // Unknown prior results are shown as such; a later explicit call may retry and be billed again.
    const receipt: Receipt = { id, status: 'pending', purpose: input.purpose, model: settings.model, createdAt: startedAt.toISOString(), attempts: (cached?.attempts || 0) + 1 };
    store.transaction(() => {
      const day = startedAt.toISOString().slice(0, 10);
      const budget = store.get<Budget>('ai_budget', day) || { id: day, count: 0 };
      if (budget.count >= settings.dailyLimit) throw new AiError('AI_BUDGET', '今日 AI 调用额度已用完（按 UTC 日计）；价格提醒继续运行', 429);
      store.put('ai_budget', { ...budget, count: budget.count + 1 });
      store.put('ai_receipts', receipt);
    });

    const glmThinking = isAiping(settings) && /^GLM-5\.3/i.test(settings.model);
    const maxTokens = Math.max(glmThinking ? 4096 : 64, Math.min(8192, input.maxTokens || 2048));
    const prompt = input.prompt + (input.json ? '\n请仅返回一个有效 JSON 对象，不要省略字段。' : '');
    const payload: Record<string,unknown> = settings.protocol === 'anthropic'
      ? { model: settings.model.trim(), system: input.system, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, temperature: 0.1, stream: false }
      : { model: settings.model.trim(), messages: [{ role: 'system', content: input.system }, { role: 'user', content: prompt }], temperature: 0.1, max_tokens: maxTokens, stream: false };
    const stream = onText && settings.protocol === 'openai' && !input.json && !input.webSearch;
    if (stream) payload.stream = true;
    // DeepSeek's documented switch avoids spending the entire bounded output
    // budget on reasoning for manual prose tasks. Never send vendor fields to
    // unknown providers, and never promote reasoning_content to the answer.
    // https://api-docs.deepseek.com/guides/thinking_mode/
    if (input.reasoning === 'off' && settings.protocol === 'openai' && /(?:^|\/)deepseek(?:[-/]|$)/i.test(settings.model)) {
      payload.thinking = {type:'disabled'};
      // Magpie's Chat compatibility parser derives ThinkOff specifically from
      // reasoning_effort=none; thinking.type=disabled alone is not propagated.
      // https://github.com/yetone/magpie/blob/main/internal/gateway/chat.go
      payload.reasoning_effort = 'none';
    }
    if (isAiping(settings)) {
      if (/^DeepSeek-/i.test(settings.model)) { payload.thinking={type:'disabled'}; payload.reasoning_effort='none'; }
      if (settings.officialOnly) payload.extra_body = {provider:{only:[officialProvider(settings.model)],allow_fallbacks:false}};
      if (glmThinking) { payload.thinking={type:'enabled'}; payload.reasoning_effort='low'; payload.temperature=1; }
      if (input.webSearch) { payload.tools=[{type:'deepseek_web_search'}]; payload.thinking={type:'disabled'}; payload.reasoning_effort='none'; }
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream, application/json' : 'application/json' };
    if (settings.protocol === 'anthropic') { headers['x-api-key'] = settings.apiKey || ''; headers['anthropic-version'] = '2023-06-01'; }
    else if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
    try {
      const response = await fetchImpl(endpoint(settings), {
        method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1000, Math.min(120_000, settings.timeoutMs || 30_000))),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new AiError(response.status === 401 || response.status === 403 ? 'AI_AUTH' : 'AI_HTTP', `AI 服务返回 HTTP ${response.status}${response.status === 401 || response.status === 403 ? '，请检查密钥与权限' : ''}`);
      }
      let data: any;
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        if (!stream || !onText) { await response.body?.cancel(); throw new AiError('AI_PROTOCOL', 'AI 返回了不符合请求的流式协议'); }
        data = await readOpenAiStream(response, settings, onText);
      } else {
        try { data = JSON.parse(await responseText(response)); } catch (error) { if (error instanceof AiError) throw error; throw new AiError('AI_PROTOCOL', 'AI 响应不是完整 JSON，可能是代理错误页或连接中断'); }
      }
      if (data.error) throw new AiError('AI_PROVIDER_ERROR', 'AI 供应商返回错误，任务未完成');
      const rawContent = settings.protocol === 'anthropic'
        ? data.content?.filter((part: any) => part.type === 'text' && typeof part.text === 'string').map((part: any) => part.text).join('\n')
        : data.choices?.[0]?.message?.content;
      const content = typeof rawContent === 'string' && settings.apiKey ? rawContent.replaceAll(settings.apiKey, '[redacted]') : rawContent;
      if (settings.officialOnly && data.is_fallback === true) throw new AiError('AI_ROUTE', '供应商返回了非指定的回退路由，结果未采用');
      if (input.webSearch) {
        const count = data.usage?.server_tool_use?.tool_search;
        receipt.searchCalls = Number.isInteger(count) && count > 0 && count < 1000 ? count : 0;
        receipt.sources = [];
        for (const annotation of (Array.isArray(data.choices?.[0]?.message?.annotations) ? data.choices[0].message.annotations : []).slice(0,20)) {
          if (annotation?.type !== 'url_citation') continue;
          const citation = annotation.url_citation;
          const source = safeSearchSource(citation?.url, citation?.title, settings.apiKey);
          if (source && !receipt.sources.some(item => item.url === source.url)) receipt.sources.push(source);
        }
        if (!receipt.searchCalls || !receipt.sources.length) throw new AiError('AI_SEARCH_UNVERIFIED','模型没有返回可核验的联网搜索来源，本次未作为搜索结果');
      }
      const reason = data.stop_reason ?? data.choices?.[0]?.finish_reason;
      receipt.usage = safeUsage(data.usage);
      receipt.diagnostics = {finishReason:['stop','length','max_tokens','end_turn','tool_calls','content_filter','stop_sequence'].includes(reason)?reason:'other',contentType:content===null?'null':typeof content,contentLength:typeof content==='string'?content.length:0,reasoningLength:typeof data.choices?.[0]?.message?.reasoning_content==='string'?data.choices[0].message.reasoning_content.length:0,requestedMaxTokens:maxTokens};
      if (data.stop_reason === 'max_tokens' || data.choices?.[0]?.finish_reason === 'length') throw new AiError('AI_TRUNCATED', 'AI 输出达到 token 上限，请缩短输入或提高输出额度');
      if (typeof content !== 'string' || !content.trim()) throw new AiError('AI_EMPTY_RESPONSE', 'AI 返回空内容，任务未完成');
      if (input.json) parseJsonObject(content);
      store.put('ai_receipts', { ...receipt, status: 'succeeded', completedAt: now().toISOString(), content });
      return { content, model: settings.model, cached: false, sources:receipt.sources, searchCalls:receipt.searchCalls };
    } catch (error) {
      const known = error instanceof AiError;
      const safeError = known ? error : new AiError('AI_NETWORK', 'AI 网络请求失败或超时，供应商是否已处理未知；重试可能再次计费');
      store.put('ai_receipts', { ...receipt, status: known ? 'failed' : 'unknown', completedAt: now().toISOString(), error: safeError.message });
      throw safeError;
    }
  }

  function complete(input: CompleteInput, onText?: (text: string) => void, source = getSettings()): ReturnType<AiClient['complete']> {
    const settings = { ...source };
    try {
      validateAiSettings(settings);
      if (input.webSearch && (!isAiping(settings) || settings.model !== 'DeepSeek-V4.1-Flash-1017')) throw new AiError('AI_CONFIG', '联网搜索需要 AIPing DeepSeek-V4.1-Flash-1017', 400);
      if (!input.purpose?.trim() || !input.prompt?.trim()) throw new AiError('AI_INPUT', 'AI 任务缺少用途或输入', 400);
      if (input.prompt.length + input.system.length > 100_000) throw new AiError('AI_INPUT', 'AI 输入超过单次长度限制', 400);
    } catch (error) { return Promise.reject(error); }
    const id = hash(JSON.stringify({ protocol: settings.protocol, baseUrl: settings.baseUrl, model: settings.model, officialOnly: Boolean(settings.officialOnly), credential: hash(settings.apiKey || ''), ...input }));
    const current = inflight.get(id);
    if (current) {
      if (onText) {
        current.listeners.add(onText);
        if (current.published) onText(current.published);
      }
      return current.promise;
    }
    const listeners = new Set(onText ? [onText] : []);
    let published = '';
    const pending = execute(input, settings, id, onText ? text => {
      published += text;
      const active = inflight.get(id);
      if (active) active.published = published;
      for (const notify of listeners) notify(text);
    } : undefined).finally(() => inflight.delete(id));
    inflight.set(id, { promise: pending, listeners, published }); return pending;
  }
  return {
    complete: (input, onText) => complete(input, onText),
    testConnection: draft => complete({ system: '你是连接测试助手。', prompt: '请仅回复：连接正常。',
      purpose: `connection-test:${now().toISOString().slice(0, 16)}`, maxTokens: 512, reasoning: 'off' }, undefined, draft),
  };
}
