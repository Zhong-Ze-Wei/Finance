import { financeSite } from '../shared/channels.ts';
import { generateRequestDetails, generateVAPIDKeys, type PushSubscription, type VapidKeys } from 'web-push';
import type { Channel, StoreLike } from '../shared/contracts.ts';
import { AppError } from './domain.ts';

const keyId = 'finance-web-push-v1';
function workspaceKeys(store: StoreLike): VapidKeys {
  return store.transaction(() => store.get<VapidKeys>('meta', keyId) ??
    store.put('meta', { id: keyId, ...generateVAPIDKeys() }));
}

export function publicDeviceKey(store: StoreLike) {
  return workspaceKeys(store).publicKey;
}

// Accept only browser push services and their subscription paths. Never trust a supplied fetch URL.
function browserEndpoint(endpoint: string) {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      url.href !== endpoint || endpoint.length > 4096) return false;
  if (/^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname)) {
    return /^\/w\/?$/.test(url.pathname) && /^\?token=[a-z0-9%~+_=-]+$/i.test(url.search);
  }
  if (url.search) return false;
  switch (url.hostname) {
    case 'fcm.googleapis.com': return /^\/(?:fcm\/send|wp)\/[a-zA-Z0-9_:-]{12,}$/.test(url.pathname);
    case 'updates.push.services.mozilla.com': return /^\/wpush\/v[12]\/[a-zA-Z0-9_=-]{12,}$/.test(url.pathname);
    case 'web.push.apple.com': return /^\/[a-zA-Z0-9._=-]{12,}$/.test(url.pathname);
    default: return false;
  }
}

function subscriptionKey(input: unknown, bytes: number) {
  const invalid = () => new AppError('设备订阅不完整，请在接收通知的设备上重新连接。');
  if (typeof input !== 'string' || input.length>90 || !/^[\w+/-]+={0,2}$/.test(input)) throw invalid();
  const decoded = Buffer.from(input, 'base64url');
  if (decoded.length !== bytes || (bytes===65 && decoded[0]!==4)) throw invalid();
  const canonical = decoded.toString('base64url');
  const raw = input.replaceAll('+','-').replaceAll('/','_');
  if (raw !== canonical && raw !== canonical.padEnd(Math.ceil(canonical.length/4)*4, '=')) throw invalid();
  return canonical;
}

export function parseDevice(raw: unknown): PushSubscription {
  const sub = raw as Partial<PushSubscription> | undefined;
  if (!sub || typeof sub.endpoint !== 'string' || !browserEndpoint(sub.endpoint)) {
    throw new AppError('暂不支持这个浏览器的推送地址。可改用微信或其他渠道。');
  }
  return { endpoint: sub.endpoint, keys: {
    p256dh: subscriptionKey(sub.keys?.p256dh,65),
    auth: subscriptionKey(sub.keys?.auth,16),
  } };
}

export function validateDeviceBinding(store: StoreLike, channel: Channel) {
  const { endpoint } = parseDevice(channel.config.subscription);
  if (channel.config.applicationKey !== publicDeviceKey(store)) {
    throw new AppError('设备订阅与当前工作区不符，请重新连接。', 409);
  }
  if (store.list<Channel>('channels').some(other => other.id !== channel.id && other.kind === 'webpush' &&
      (other.config.subscription as PushSubscription)?.endpoint === endpoint)) {
    throw new AppError('这个浏览器已接入，可直接测试或编辑已有的本机通知。', 409);
  }
}

export function deviceRequest(store: StoreLike, channel: Channel, payload: string) {
  const subscription = parseDevice(channel.config.subscription);
  const { publicKey, privateKey } = workspaceKeys(store);
  if (publicKey !== channel.config.applicationKey) throw new AppError('请重新连接本机通知。');
  const request = generateRequestDetails(subscription, payload, {
    TTL: 3600, contentEncoding: 'aes128gcm',
    vapidDetails: { subject: financeSite, publicKey, privateKey },
  });
  return { url: subscription.endpoint, headers: Object.fromEntries(
    Object.entries(request.headers).map(([key, value]) => [key, String(value)]),
  ), body: new Uint8Array(request.body) };
}
