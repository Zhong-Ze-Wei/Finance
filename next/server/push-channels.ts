import type { Channel, Delivery, EventRecord, StoreLike } from '../shared/contracts.ts';
import { briefOnly, channelNames, financeSite, type PushKind } from '../shared/channels.ts';
import { AppError, textField } from './domain.ts';
import { mainlandTime } from '../shared/mainland-session.ts';
import { deviceRequest, parseDevice } from './device-push.ts';

const repair: Record<PushKind, string> = {
  webpush: '检查系统与浏览器的通知权限，必要时在本机重新连接。',
  pushplus: '检查 PushPlus 令牌、公众号绑定和今日额度。',
  serverchan: '检查 SendKey、接收通道和推送额度。',
  bark: '请从 Bark 重新复制设备地址，并检查系统通知权限。',
  ntfy: '检查 ntfy.sh 主题、订阅和访问权限。',
  telegram: '检查机器人令牌、会话 ID 和发言权限，私聊需先启动机器人。',
  wecom: '检查群机器人的 Webhook、启用状态和群安全策略。',
};

// Reconstruct an allowlisted config. Never persist arbitrary fields supplied by the client.
export function pushConfig(kind: PushKind, config: Channel['config']): Channel['config'] {
  if (kind === 'webpush') {
    return {
      subscription: parseDevice(config.subscription),
      applicationKey: textField(config.applicationKey, '设备公钥', 100),
    };
  }
  let secret = textField(config.secret, '渠道凭据', 1024);
  const details = !briefOnly(kind) && config.details === true;
  const link = config.link === true;
  switch (kind) {
    case 'pushplus':
      if (!/^[a-zA-Z0-9_-]{12,128}$/.test(secret)) throw new AppError('请复制 PushPlus 的发送令牌，不要填网址。');
      break;
    case 'serverchan':
      if (!/^(?:SCT|sctp\d{1,16}t)[a-zA-Z0-9_-]{8,180}$/.test(secret)) throw new AppError('请填写 SCT 或 sctp 开头的 SendKey。');
      break;
    case 'wecom': {
      const key = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=([a-zA-Z0-9_-]{12,128})$/.exec(secret);
      if (!key) throw new AppError('请复制企业微信群机器人的完整 HTTPS Webhook 地址。');
      break;
    }
    case 'bark':
      secret = /^https:\/\/api\.day\.app\/([a-zA-Z0-9_-]{8,128})(?:[/?].*)?$/.exec(secret)?.[1] ?? secret;
      if (!/^[a-zA-Z0-9_-]{8,128}$/.test(secret)) throw new AppError('请粘贴 api.day.app 的设备地址或设备密钥。');
      break;
    case 'ntfy':
      secret = secret.replace(/^https:\/\/ntfy\.sh\//, '');
      if (!/^[a-zA-Z0-9_-]{16,64}$/.test(secret)) throw new AppError('请使用 16 到 64 位的随机主题，只用字母、数字、短横线和下划线。');
      break;
    case 'telegram': {
      const destination = textField(config.destination, '会话 ID', 24);
      if (!/^\d{5,16}:[a-zA-Z0-9_-]{25,128}$/.test(secret)) throw new AppError('请从 BotFather 复制完整的机器人令牌。');
      if (!/^-?[1-9]\d{0,15}$/.test(destination)) throw new AppError('会话 ID 必须是数字，群组可带负号。');
      return { secret, details, destination, link };
    }
  }
  return { secret, details, link };
}

function clip(value: string, bytes: number) {
  if (Buffer.byteLength(value) <= bytes) return value;
  return Buffer.from(value).subarray(0, bytes - 3).toString('utf8').replace(/\uFFFD$/, '') + '…';
}
function message(channel: Channel, event: EventRecord) {
  if (event.kind === 'test') return { title: '持仓观察 · 连接测试', body: '收到这条消息后，请回到持仓观察，在需要的提醒或报告里选择这个渠道。', test: true };
  if (channel.config.details !== true || briefOnly(channel.kind)) {
    return { title: '持仓观察', body: '有一条新通知，请登录持仓观察查看触发记录。' };
  }
  return { title: clip('持仓观察 · ' + event.title.replace(/[\r\n]/g, ' '), 90), body: clip(event.body, 1700) };
}

function buildRequest(store: StoreLike, kind: PushKind, channel: Channel, event: EventRecord) {
  const content = message(channel, event);
  const { title, body } = content;
  const { secret, destination, link } = pushConfig(kind, channel.config);
  const open = link ? financeSite + '?notifications=' + (content.test ? 'channels' : 'records') : undefined;
  const linkedBody = open ? body + '\n' + open : body;
  const text = title + '\n' + body;
  function json(url: string, data: object) {
    return { url, headers: { 'Content-Type': 'application/json;charset=utf-8' }, body: JSON.stringify(data) };
  }
  switch (kind) {
    case 'webpush': return deviceRequest(store, channel, JSON.stringify(content));
    case 'pushplus': return json('https://www.pushplus.plus/send', { token: secret, title, content: linkedBody, template: 'txt', channel: 'wechat' });
    case 'serverchan': {
      const id = /^sctp(\d+)t/.exec(String(secret))?.[1];
      const base = id ? 'https://' + id + '.push.ft07.com/send/' : 'https://sctapi.ftqq.com/';
      return json(base + secret + '.send', { title, desp: linkedBody });
    }
    case 'wecom': return json(String(secret), { msgtype: 'text', text: { content: title + '\n' + linkedBody } });
    case 'bark': return json('https://api.day.app/push', { device_key: secret, title, body, url: open });
    case 'ntfy': return json('https://ntfy.sh/', { topic: secret, title, message: body, click: open });
    case 'telegram': return json('https://api.telegram.org/bot' + secret + '/sendMessage', {
      chat_id: destination, text, link_preview_options: { is_disabled: true },
      reply_markup: open ? { inline_keyboard: [[{ text: content.test ? '返回通知设置' : '查看触发记录', url: open }]] } : undefined,
    });
  }
}

function accepted(kind: PushKind, value: unknown): boolean | undefined {
  if (!value || typeof value !== 'object') return;
  const data = value as Record<string, unknown>;
  if (kind === 'telegram') return typeof data.ok === 'boolean' ? data.ok : undefined;
  if (kind === 'ntfy') return typeof data.id === 'string' && data.id ? data.event === 'message' : undefined;
  const code = kind === 'wecom' ? data.errcode : data.code;
  if (typeof code !== 'number') return;
  if (kind === 'serverchan') {
    const errno = (data.data as {errno?: unknown} | undefined)?.errno;
    return code === 0 && (errno === undefined || errno === 0);
  }
  return code === (kind === 'wecom' ? 0 : 200);
}

// Do not echo provider messages. They can include the submitted token or request body.
// https://www.pushplus.plus/doc/guide/code.html asks senders to stop on 900.
const pushplusLimited: Partial<Delivery> = {
  status: 'failed', lastError: 'PushPlus 账号受限（900）。该渠道今日暂停，请在官网确认限制解除后再测试。',
};
export async function sendPush(store: StoreLike, kind: PushKind, channel: Channel, event: EventRecord, send: typeof fetch, at: Date): Promise<Partial<Delivery>> {
  const limitId = 'pushplus-limit:' + channel.id;
  const day = kind === 'pushplus' ? mainlandTime(at.getTime()).date : undefined;
  if (day && store.get<{ day: string }>('meta', limitId)?.day === day) return pushplusLimited;
  const name = channelNames[kind];
  const unknown: Partial<Delivery> = { status: 'unknown', lastError: name + ' 未返回明确回执，请先核对收件，避免重复发送。' };
  const failed: Partial<Delivery> = { status: 'failed', lastError: name + ' 拒绝了消息。' + repair[kind] };
  let request;
  try { request = buildRequest(store, kind, channel, event); }
  catch { return { status: 'failed', lastError: name + ' 配置无效。' + repair[kind] }; }
  let response;
  try {
    response = await send(request.url, {
      method: 'POST', headers: request.headers, body: request.body,
      signal: AbortSignal.timeout(10000), redirect: 'manual', credentials: 'omit',
    });
  } catch (error) {
    // A URL, request or remote error can include the entire credential. Never persist it.
    const code = (error as {cause?: {code?: string}})?.cause?.code;
    if (code && ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
      throw new Error(name + ' 暂时无法连接，请检查服务所在网络。');
    }
    return unknown;
  }
  if (!response.ok || kind === 'webpush') {
    await response.body?.cancel().catch(() => {});
    if (response.ok) return { status: 'accepted' };
    if (kind === 'webpush' && [404, 410].includes(response.status)) {
      return { status: 'failed', lastError: '本机订阅已失效，请在接收设备上编辑渠道并重新连接。' };
    }
    // A gateway timeout or broken upstream response may follow an actual send.
    if ([408,502,504].includes(response.status)) return unknown;
    if (response.status === 429 || response.status >= 500) throw new Error(name + ' 暂时不可用，HTTP ' + response.status);
    return failed;
  }
  let data: unknown;
  try { data = await response.json(); } catch { return unknown; }
  if (kind === 'pushplus') {
    switch ((data as {code?: unknown} | null)?.code) {
      case 900:
        store.put('meta', { id: limitId, day });
        return pushplusLimited;
      case 903: return { status: 'failed', lastError: 'PushPlus 令牌无效（903）。请在「一对一推送」复制有效的消息令牌，编辑渠道并重新测试。' };
      case 905: return { status: 'failed', lastError: 'PushPlus 需要实名认证（905）。请到 PushPlus 官网完成认证后再测试，或改用本机通知。' };
      case 404: return { status: 'failed', lastError: 'PushPlus 未发送（404）。请检查消息规则是否设置为「未命中时不推送」。' };
    }
  }
  const ok = accepted(kind, data);
  return ok === undefined ? unknown : ok ? { status: 'accepted' } : failed;
}

// For a new, dedicated bot only. Never set an offset, change webhooks, or return chat history.
export function pairingRequest(input: {secret?:unknown; phrase?:unknown}) {
  const { secret } = pushConfig('telegram', { secret: input?.secret, destination: '1' });
  const phrase = textField(input?.phrase, '连接口令', 64);
  if (!/^\/start finance_[a-f0-9]{24}$/.test(phrase)) throw new AppError('连接口令无效，请重新打开设置。');
  return { secret: String(secret), phrase };
}

export async function matchTelegram({ secret, phrase }: ReturnType<typeof pairingRequest>, at: Date, send: typeof fetch) {
  let result;
  try {
    const response = await send('https://api.telegram.org/bot' + secret + '/getUpdates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"limit":100,"timeout":0}',
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    result = await response.json() as {ok?:boolean; result?:{message?:{text?:string; date?:number; chat?:{type?:string; id?:number}}}[]};
  } catch { throw new AppError('无法读取机器人更新。请核对令牌和网络。已有 Webhook 的机器人请手填会话 ID。', 422); }
  const matches = new Set<string>();
  if (result?.ok === true && Array.isArray(result.result)) for (const update of result.result) {
    const m = update?.message;
    const age = at.getTime() / 1000 - Number(m?.date);
    if (m?.text === phrase && age >= -30 && age <= 600 && m.chat?.type === 'private' &&
        Number.isSafeInteger(m.chat.id) && Number(m.chat.id) > 0) matches.add(String(m.chat.id));
  }
  if (matches.size !== 1) throw new AppError('没有找到唯一匹配的私聊。请在 10 分钟内向新机器人发送完整口令，再试一次。', 422);
  return { destination: [...matches][0] };
}
