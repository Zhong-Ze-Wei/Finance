import type { AppSettings, Channel, ChannelTestRecord, Rule, RuleState } from '../shared/contracts.ts';

export interface ChannelChoice {
  id: string; name: string; kind: Channel['kind']; selected: boolean;
  recipient?: string; enabled: boolean; preview: boolean; missing: boolean; deliveryIssues: number;
}

/** Keep unavailable selections visible so a saved rule or report can be unlinked. */
export function channelChoices(channels: Channel[], selectedIds: string[]): ChannelChoice[] {
  const selected = new Set(selectedIds), known = new Set(channels.map(channel => channel.id));
  return [
    ...channels.filter(channel => channel.enabled || selected.has(channel.id)).map(channel => ({
      id: channel.id, name: channel.name, kind: channel.kind, recipient: channel.kind === 'email' && typeof channel.config.to === 'string' ? channel.config.to : undefined, selected: selected.has(channel.id),
      deliveryIssues: channel.activeDeliveryIssues ?? channel.deliveryIssues ?? 0, enabled: channel.enabled, preview: channel.kind === 'email' && Boolean(channel.config.preview), missing: false,
    })),
    ...[...selected].filter(id => !known.has(id)).map(id => ({
      id, name: '已移除的渠道', kind: 'webhook' as const, selected: true, enabled: false, preview: false, missing: true, deliveryIssues: 0,
    })),
  ];
}

export function changeChannelSelection(ids: string[], id: string, checked: boolean): string[] {
  return checked ? [...new Set([...ids, id])] : ids.filter(value => value !== id);
}

export function mergeChannelSelections(original: string[], selected: string[], latest: string[]): string[] {
  const before = new Set(original), next = new Set(selected);
  const removed = new Set(original.filter(id => !next.has(id)));
  return [...new Set([...latest.filter(id => !removed.has(id)), ...selected.filter(id => !before.has(id))])];
}

export function notificationPlan(channels: Channel[], selectedIds: string[]) {
  const selected = channelChoices(channels, selectedIds).filter(channel => channel.selected);
  const sending = selected.filter(channel => channel.enabled && !channel.preview).length;
  const preview = selected.filter(channel => channel.enabled && channel.preview).length;
  const unavailable = selected.filter(channel => !channel.enabled).length;
  const parts = sending ? [`记录依据，并尝试发送到 ${sending} 个已启用渠道；请在提醒记录查看投递结果。`] : ['只记录，不发送通知。'];
  if (preview) parts.push(`${preview} 个渠道仅保存预览。`);
  if (unavailable) parts.push(`${unavailable} 个所选渠道已停用或不可用，不会发送。`);
  return { sending, preview, unavailable, description: parts.join('') };
}

function channelTestIssue(channel: Channel, test?: ChannelTestRecord) {
  if (test?.event.evidence.channelVersion !== channel.version) return null;
  const state = test.delivery?.status;
  return state === 'failed' || state === 'unknown' ? state : null;
}

export function ruleDeliveryStatus(channels: Channel[], selectedIds: string[], tests?: Record<string,ChannelTestRecord>) {
  const byId = new Map(channels.map(channel=>[channel.id,channel]));
  const ids = [...new Set(selectedIds)];
  const live: string[] = [], caution: string[] = [];
  let preview = 0, unavailable = 0;
  for (const id of ids) {
    const channel = byId.get(id);
    if (!channel?.enabled) { unavailable++; continue; }
    if (channel.kind === 'email' && channel.config.preview) {preview++; continue;}
    live.push(channel.kind==='email' && typeof channel.config.to==='string' ? channel.config.to : channel.name);
    const issue = channelTestIssue(channel, tests?.[id]);
    if (issue === 'failed') caution.push(`${channel.name}：最近测试失败`);
    if (issue === 'unknown') caution.push(`${channel.name}：最近测试结果未知`);
  }
  const label = live.length ? `尝试发送：${live.join('、')}` : preview ? '仅预览，不外发' : unavailable ? '渠道不可用，仅记录' : '仅记录，不发送';
  if (unavailable && (live.length || preview)) caution.push(`${unavailable} 个渠道不可用`);
  if (live.length && preview) caution.push(`${preview} 个渠道仅预览`);
  return {label,caution,destinations:live};
}

export function notificationDeliveryNotice({ channels, tests, rules, states, settings }: {
  channels: Channel[]; tests?: Record<string, ChannelTestRecord>; rules: Pick<Rule, 'id' | 'enabled' | 'mode' | 'channelIds'>[];
  states: ReadonlyMap<string, Pick<RuleState, 'fired'>>; settings: Pick<AppSettings, 'reportEnabled' | 'reportChannelIds'>;
}) {
  const byId = new Map(channels.map(channel => [channel.id, channel]));
  const reasons = new Set<'unavailable' | 'failed' | 'unknown'>();
  function hasConcern(ids: string[]) {
    let affected = false;
    for (const id of ids) {
      const channel = byId.get(id);
      if (channel?.enabled && channel.kind === 'email' && channel.config.preview) continue;
      const reason = channel?.enabled ? channelTestIssue(channel, tests?.[id]) : 'unavailable';
      if (!reason) continue;
      reasons.add(reason);
      affected = true;
    }
    return affected;
  }
  const ruleCount = rules.filter(rule => rule.enabled && !(rule.mode === 'once' && states.get(rule.id)?.fired) && hasConcern(rule.channelIds)).length;
  const reportAffected = settings.reportEnabled && hasConcern(settings.reportChannelIds);
  if (!ruleCount && !reportAffected) return null;
  const uses = [ruleCount ? `${ruleCount} 条启用提醒` : '', reportAffected ? '定时报告' : ''].filter(Boolean).join('和');
  const problems = [reasons.has('failed') ? '最近测试失败' : '', reasons.has('unknown') ? '最近测试结果未知' : '',
    reasons.has('unavailable') ? '已停用或不可用' : ''].filter(Boolean).join('、');
  return `${uses}关联的渠道${problems}。`;
}
