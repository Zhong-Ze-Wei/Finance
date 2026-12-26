// Only the first-party deployment adds return links. No user-supplied URL is used.
export const financeSite = 'https://www.zz-home.site/finance/';

/** The list of destinations with a provider-controlled transport (no arbitrary URL). */
export const pushKinds = ['webpush', 'pushplus', 'serverchan', 'bark', 'ntfy', 'telegram', 'wecom'] as const;
export type PushKind = typeof pushKinds[number];
export type ChannelKind = 'email' | 'feishu' | 'webhook' | PushKind;
export function isPushKind(value: string): value is PushKind {
  return pushKinds.some(kind => kind === value);
}

export const channelNames: Record<ChannelKind, string> = {
  webpush: '本机通知', pushplus: '微信 · PushPlus', serverchan: 'Server酱', bark: 'Bark',
  ntfy: 'ntfy', telegram: 'Telegram', wecom: '企业微信', feishu: '飞书', email: '邮件', webhook: 'Webhook',
};

export const briefOnly = (kind: ChannelKind) => kind === 'ntfy' || kind === 'webpush';
