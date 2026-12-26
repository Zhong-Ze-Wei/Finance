import type { Subscription } from '../shared/subscriptions.ts';
import type { IndexPlan } from '../shared/index-plans.ts';
import nodemailer from 'nodemailer';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { Channel, Delivery, EventRecord, MovementPreferences, SmtpConnectionCheck, StoreLike } from '../shared/contracts.ts';
import { AppError, textField } from './domain.ts';
import { channelNames, isPushKind } from '../shared/channels.ts';
import { pushConfig, sendPush } from './push-channels.ts';
import { sendEmailJs } from './emailjs.ts';

export function redactChannel(channel: Channel): Channel {
  if (isPushKind(channel.kind)) return { ...channel, config: {
    secretConfigured: Boolean(channel.config.secret), destinationConfigured: Boolean(channel.config.destination),
    deviceConfigured: Boolean(channel.config.subscription), details: channel.config.details === true, link: channel.config.link === true,
  } };
  const config = { ...channel.config };
  for (const key of ['password', 'secret', 'publicKey', 'privateKey']) { config[`${key}Configured`] = Boolean(config[key]); config[key] = ''; }
  // Webhook URLs often carry bearer secrets. Return a masked form and retain it on edit.
  if (channel.kind !== 'email' && config.url) { config.urlConfigured = true; config.url = ''; }
  return { ...channel, config };
}
export function validateChannel(input: Record<string, unknown>, previous?: Channel): Channel {
  if (!input || Array.isArray(input) || typeof input!=='object') throw new AppError('渠道配置无效');
  const kind = String(input.kind ?? previous?.kind ?? 'email');
  if (previous && previous.kind !== kind) throw new AppError('不能更改已有渠道的类型，请另建渠道');
  if (!isPushKind(kind) && !['email', 'webhook', 'feishu'].includes(kind)) throw new AppError('不支持的通知渠道');
  const raw = input.config ?? {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('渠道配置无效');
  let config: Record<string, unknown> = { ...(previous?.config ?? {}), ...(raw as object) };
  for (const key of ['password', 'secret', 'url', 'publicKey', 'privateKey', 'destination']) if (config[key] === '' && previous?.kind === kind && previous.config[key]) config[key] = previous.config[key];
  if (isPushKind(kind)) {
    config = pushConfig(kind, config);
  } else if (kind === 'email') {
    config.transport = config.transport ?? 'smtp';
    if (!['smtp', 'emailjs'].includes(String(config.transport))) throw new AppError('不支持的邮件服务');
    config.preview = config.preview !== false;
    for (const key of config.transport === 'emailjs' ? ['to'] : ['from', 'to']) {
      if (!config[key] && config.preview) config[key] = key === 'from' ? 'observer@localhost' : 'preview@localhost';
      const value = textField(config[key], key === 'from' ? '发件人' : '收件人', 1500);
      if (/[\r\n]/.test(value) || value.split(',').some(x => !/^[^\s@,<>]+@[^\s@,<>]+$/.test(x.trim()))) throw new AppError('请输入有效邮箱地址，多地址用逗号分隔');
      config[key] = value;
    }
    if (!config.preview && config.transport === 'smtp') {
      config.host = textField(config.host, 'SMTP 主机', 253);
      if (!/^[a-z\d.:-]+$/i.test(String(config.host))) throw new AppError('SMTP 主机无效');
      config.port = Number(config.port ?? 587);
      if (!Number.isInteger(config.port) || Number(config.port) < 1 || Number(config.port) > 65535) throw new AppError('SMTP 端口无效');
      config.secure = config.secure === true;
    }
    // Preview and a switch to EmailJS can retain SMTP settings for later use.
    // Keep a stored SMTP credential bound to the same server and login in every mode.
    const saved = previous?.config;
    if (saved?.password && !(raw as Record<string, unknown>).password && (
      config.host !== saved.host || (config.user ?? '') !== (saved.user ?? '') ||
      Number(config.port ?? 587) !== Number(saved.port ?? 587) || (config.secure === true) !== (saved.secure === true)
    )) throw new AppError('SMTP 服务器或账号已变更，请重新填写授权码');
    if (config.transport === 'emailjs') {
      if (config.privateKey === null) delete config.privateKey;
      for (const key of ['serviceId','templateId','publicKey']) if (!config.preview || config[key]) config[key] = textField(config[key], `EmailJS ${key}`, 300);
      if (config.privateKey !== undefined && (typeof config.privateKey !== 'string' || config.privateKey.length > 2000)) throw new AppError('EmailJS Private Key 无效');
    }
    for (const key of ['user', 'password']) if (config[key] !== undefined && (typeof config[key] !== 'string' || String(config[key]).length > 2000)) throw new AppError('SMTP 凭据无效');
  } else {
    let url: URL;
    try { url = new URL(String(config.url)); } catch { throw new AppError('Webhook 地址无效'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new AppError('Webhook 仅支持 HTTP(S)，凭据请使用签名字段');
    if (kind === 'feishu' && (url.protocol !== 'https:' || !['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname))) throw new AppError('飞书机器人地址必须属于飞书官方域名');
    if (kind === 'feishu') config.details = config.details === true || (previous?.kind === 'feishu' && config.details === undefined);
    if (config.secret !== undefined && (typeof config.secret !== 'string' || config.secret.length > 2000)) throw new AppError('签名密钥无效');
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new AppError('渠道开关无效');
  return { id: previous?.id ?? randomUUID(), name: textField(input.name ?? previous?.name ?? (isPushKind(kind) ? channelNames[kind] : '邮件通知'), '渠道名称', 100), kind: kind as Channel['kind'], enabled: Boolean(input.enabled ?? previous?.enabled ?? true), config, version: (previous?.version ?? 0) + 1 };
}
const privateNetworks = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) privateNetworks.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 96], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) privateNetworks.addSubnet(address, prefix, 'ipv6');
function privateAddress(address: string): boolean { return privateNetworks.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'); }
export async function verifyWebhookUrl(value: string, allowPrivate = false) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new AppError('Webhook 地址无效');
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(item => privateAddress(item.address))) throw new AppError('默认不向内网或本机 Webhook 发送；本地测试需显式启用 ALLOW_PRIVATE_WEBHOOKS');
}
export function enqueueEvent(store: StoreLike, event: EventRecord): EventRecord {
  return store.transaction(() => {
    const existing = store.get<EventRecord>('events', event.id);
    if (existing) return existing;
    store.put('events', event);
    for (const channelId of [...new Set(event.channelIds)]) {
      const channel = store.get<Channel>('channels', channelId);
      if (!channel) continue;
      store.put<Delivery>('deliveries', { id: `${event.id}:${channelId}`, eventId: event.id, channelId, status: 'pending', attempts: 0, nextAttemptAt: event.occurredAt,
        ...(isPushKind(channel.kind) && {pushVersion: channel.version}) });
    }
    return event;
  });
}

function smtpTransport(config: Channel['config'], factory = nodemailer.createTransport, timeout = 10000) {
  const secure = config.secure === true;
  const auth = config.user ? { user: String(config.user), pass: String(config.password ?? '') } : undefined;
  return factory({
    host: String(config.host), port: Number(config.port ?? 587), secure, auth,
    requireTLS: !secure && Boolean(auth), dnsTimeout: timeout, connectionTimeout: timeout,
    greetingTimeout: timeout, socketTimeout: timeout * 2, disableFileAccess: true, disableUrlAccess: true,
  });
}

export async function checkSmtpConnection(config: Channel['config']): Promise<SmtpConnectionCheck> {
  const transport = smtpTransport(config, nodemailer.createTransport, 5000);
  try {
    await transport.verify();
    return { status: 'verified' };
  } catch (error) {
    const smtp = error as { code?: string; command?: string; message?: string };
    if (smtp.code === 'EAUTH') return { status: 'auth_rejected' };
    if (smtp.code === 'ETLS' || smtp.command === 'STARTTLS' || /certificate|tls|ssl/i.test(smtp.message ?? '')) return { status: 'tls_failed' };
    return { status: 'unavailable' };
  } finally {
    transport.close();
  }
}

export function createDeliveryService(options: {
  store: StoreLike; isDemo: () => boolean; fetchImpl?: typeof fetch;
  now?: () => Date; transportFactory?: typeof nodemailer.createTransport; allowPrivateWebhooks?: boolean;
  canDeliver?: () => boolean;
}) {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  let running = false;
  function saveAttempt(delivery: Delivery) {
    store.put('deliveries', delivery);
    store.put('deliveryAttempts', {
      ...delivery,
      id: `${delivery.id}:attempt:${delivery.attempts}`,
      deliveryId: delivery.id,
      at: now().toISOString(),
    });
  }
  async function send(delivery: Delivery, event: EventRecord, channel: Channel, preview: boolean): Promise<Partial<Delivery>> {
    const config = channel.config;
    const plain = `${event.title}\n\n${event.body}\n\n事件编号：${event.id}`;
    if (preview) return { status: 'preview', acceptedAt: now().toISOString(), preview: plain, messageId: `preview:${delivery.id}` };
    if (isPushKind(channel.kind)) {
      const result = await sendPush(store, channel.kind, channel, event, options.fetchImpl ?? fetch, now());
      return result.status === 'accepted' ? { ...result, acceptedAt: now().toISOString() } : result;
    }
    if (channel.kind === 'email') {
      if (config.transport === 'emailjs') {
        const result = await sendEmailJs(config, event.title, plain, options.fetchImpl ?? fetch);
        return {...result, ...(result.status === 'accepted' ? {acceptedAt:now().toISOString()} : {})};
      }
      const transport = smtpTransport(config, options.transportFactory);
      try {
        const response = await transport.sendMail({ from: String(config.from), to: String(config.to), subject: `[持仓观察] ${event.title.replace(/[\r\n]/g, ' ')}`, text: plain, messageId: `<${createHmac('sha256', 'observer').update(delivery.id).digest('hex')}@holdings-observer.local>` });
        if (response.rejected?.length) return { status: 'unknown', messageId: response.messageId, lastError: `部分收件人被拒绝：${response.rejected.length}；请核对后重试，避免重复发送给已接收者` };
        return { status: 'accepted', acceptedAt: now().toISOString(), messageId: response.messageId };
      } catch (error) {
        const smtp = error as Error & { code?: string; responseCode?: number; syscall?: string };
        // Nodemailer also reports a connection error when the server closes after DATA.
        // A failed connect or an explicit SMTP rejection remains eligible for normal handling.
        if (!smtp.responseCode && smtp.syscall !== 'connect' &&
          (smtp.code === 'ECONNECTION' || smtp.code === 'ESOCKET' || smtp.message === 'Connection closed')) {
          return { status: 'unknown', lastError: 'SMTP 连接中断，未收到投递回执，请核对收件后再重试' };
        }
        throw error;
      } finally { transport.close(); }
    }
    const url = String(config.url);
    await verifyWebhookUrl(url, options.allowPrivateWebhooks);
    const timestamp = Math.floor(now().getTime() / 1000).toString();
    let payload: unknown = { schemaVersion: 1, event };
    if (channel.kind === 'feishu') payload = { msg_type: 'text', content: { text: event.kind === 'test' ? '持仓观察 · 通知连接测试' :
      config.details === false ? '持仓观察 · 有一条新通知，请登录查看触发记录。' : plain }, ...(config.secret ? { timestamp, sign: createHmac('sha256', `${timestamp}\n${config.secret}`).update('').digest('base64') } : {}) };
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Observer-Event-Id': event.id, 'X-Observer-Timestamp': timestamp };
    if (config.secret && channel.kind === 'webhook') headers['X-Observer-Signature'] = createHmac('sha256', String(config.secret)).update(`${timestamp}.${body}`).digest('hex');
    const response = await (options.fetchImpl ?? fetch)(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (!response.ok) throw Object.assign(new Error(`渠道返回 HTTP ${response.status}`), { permanent: response.status >= 400 && response.status < 500 && response.status !== 429 });
    if (channel.kind === 'feishu') {
      let data: { code?: number; StatusCode?: number };
      try { data = await response.json() as typeof data; } catch { return { status: 'unknown', lastError: '飞书返回的回执无法解析，请核对群内消息后决定是否重试' }; }
      const code = data.code ?? data.StatusCode;
      if (typeof code !== 'number') return { status: 'unknown', lastError: '飞书回执缺少结果码，请核对群内消息后决定是否重试' };
      if (code !== 0) throw Object.assign(new Error('飞书拒绝了消息，请检查机器人签名与配置'), { permanent: true });
    } else await response.body?.cancel();
    return { status: 'accepted', acceptedAt: now().toISOString() };
  }
  async function drain() {
    if (running || options.canDeliver?.()===false) return;
    running = true;
    try {
      const candidates = store.list<Delivery>('deliveries', { statuses: ['pending', 'sending'], dueBefore: now().toISOString(), limit: 20 })
        .filter(d => (d.status === 'pending' && Date.parse(d.nextAttemptAt) <= now().getTime()) || (d.status === 'sending' && Date.parse(d.leaseUntil ?? '') <= now().getTime()))
        .sort((a, b) => a.nextAttemptAt.localeCompare(b.nextAttemptAt));
      let outboundAttempts = 0;
      for (const candidate of candidates) {
        if(options.canDeliver?.()===false) break;
        if (candidate.status === 'sending' && Date.parse(candidate.leaseUntil ?? '') <= now().getTime()) {
          store.transaction(() => {
            const current = store.get<Delivery>('deliveries', candidate.id);
            if (current?.status === 'sending' && Date.parse(current.leaseUntil ?? '') <= now().getTime()) {
              saveAttempt({ ...current, status: 'unknown', leaseUntil: undefined, lastError: '服务在投递期间中断，收件结果未知，请核对后重试' });
            }
          });
          continue;
        }
        if (candidate.status !== 'pending' || Date.parse(candidate.nextAttemptAt) > now().getTime()) continue;
        const channel = store.get<Channel>('channels', candidate.channelId);
        const event = store.get<EventRecord>('events', candidate.eventId);
        if (!channel || !event || !channel.enabled) {
          store.put('deliveries', { ...candidate, status: 'failed', lastError: '通知渠道不存在或已停用' }); continue;
        }
        if (event.kind === 'movement') {
          const pref = store.get<MovementPreferences>('prefs', 'portfolio-movement');
          if (!pref?.threshold || pref.version !== (candidate.retryMovementVersion ?? event.evidence.movementVersion) ||
              !pref.fundChannels?.some(c => c.id === channel.id && c.version === channel.version)) {
            store.put('deliveries', { ...candidate, status: 'failed', lastError: '基金波动提醒或渠道已变化，旧通知已取消。' });
            continue;
          }
        }
        if(event.kind==='index') {
          const plan=store.get<IndexPlan>('indexPlans',String(event.evidence.indexCode));
          if(!plan?.enabled || plan.generation!==event.evidence.generation || plan.channelId!==channel.id ||
             channel.version!==event.evidence.channelVersion) {
            store.put('deliveries',{...candidate,status:'failed',lastError:'指数计划或收件渠道已变更，旧通知已取消。'});continue;
          }
        }
        if (event.kind === 'report' && typeof event.evidence.screenId === 'string') {
          const s=store.get<Subscription>('screenSubscriptions',event.evidence.screenId);
          if(!s?.enabled || s.screenVersion!==event.evidence.screenVersion || s.version!==event.evidence.subscriptionVersion ||
            !s.channelIds.includes(channel.id) || s.versions[channel.id]!==channel.version) {
            store.put('deliveries',{...candidate,status:'failed',lastError:'ETF 订阅或渠道已更改，已取消旧通知。'});continue;
          }
        }
        if (event.kind === 'test' && Number.isInteger(event.evidence.channelVersion) && event.evidence.channelVersion !== channel.version) {
          store.put('deliveries', { ...candidate, status: 'failed', lastError: '渠道配置已更改，未发送旧配置的测试。请测试当前渠道。' }); continue;
        }
        if (candidate.pushVersion !== undefined && candidate.pushVersion !== channel.version) {
          store.put('deliveries', { ...candidate, status: 'failed', lastError: '通知渠道已修改，旧消息未发送。请核对接收方后再重试。' });
          continue;
        }
        if (candidate.retryChannelVersion !== undefined && candidate.retryChannelVersion !== channel.version) {
          store.put('deliveries', {...candidate,status:'failed',lastError:'确认重试后渠道已修改，请重新核对当前渠道。'});
          continue;
        }
        const preview = options.isDemo() || (channel.kind === 'email' && channel.config.preview !== false);
        if (!preview && outboundAttempts >= 5) continue;
        const claimed = store.transaction(() => {
          const current = store.get<Delivery>('deliveries', candidate.id);
          if (!current || current.status !== 'pending' || Date.parse(current.nextAttemptAt) > now().getTime()) return null;
          // EmailJS permits one request per second per account. Persist the slot
          // across channels and service restarts without blocking the worker.
          if (!preview && channel.kind === 'email' && channel.config.transport === 'emailjs') {
            const id = `emailjs-rate:${createHash('sha256').update(String(channel.config.publicKey)).digest('hex')}`;
            const nextAllowed = store.get<{nextAllowed:number}>('meta', id)?.nextAllowed ?? 0;
            if (nextAllowed > now().getTime()) {
              store.put('deliveries', {...current, nextAttemptAt:new Date(nextAllowed).toISOString()});
              return null;
            }
            store.put('meta', {id, nextAllowed:now().getTime()+1100});
          }
          return store.put<Delivery>('deliveries', { ...current, status: 'sending', attempts: current.attempts + 1, leaseUntil: new Date(now().getTime() + 90000).toISOString() });
        });
        if (!claimed) continue;
        if (!preview) outboundAttempts++;
        try {
          const result = await send(claimed, event, channel, preview);
          const final = { ...claimed, lastError: undefined, leaseUntil: undefined, ...result };
          store.transaction(() => saveAttempt(final));
        } catch (error) {
          const err = error as Error & { permanent?: boolean; code?: string; responseCode?: number; status?: number };
          const unknown = ['TimeoutError', 'AbortError'].includes(err.name) || err.code === 'ETIMEDOUT';
          const permanent = err.permanent || err.code === 'EAUTH' || (err.responseCode ?? 0) >= 500 || err.status === 400;
          const status: Delivery['status'] = unknown ? 'unknown' : permanent || claimed.attempts >= 5 ? 'failed' : 'pending';
          const final = { ...claimed, status, leaseUntil: undefined, lastError: err.message.slice(0, 500), nextAttemptAt: new Date(now().getTime() + Math.min(3600000, 30000 * 2 ** (claimed.attempts - 1))).toISOString() };
          store.transaction(() => saveAttempt(final));
        }
      }
    } finally { running = false; }
  }
  return { drain };
}
