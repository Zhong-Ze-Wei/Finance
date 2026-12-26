import { Decimal } from 'decimal.js';
import type { Channel, MovementPreferences, StoreLike } from '../shared/contracts.ts';
import { navMovementPercent, valueFund, type FundBalance, type NavSeries } from '../shared/fund.ts';
import { AppError, getSettings } from './domain.ts';
import { enqueueEvent } from './notifications.ts';

export function readMovement(store: StoreLike): MovementPreferences {
  const { threshold, version, fundChannels } = store.get<MovementPreferences>('prefs', 'portfolio-movement') ?? { threshold: 2, version: 0 };
  return { threshold, version, ...(fundChannels?.length && { fundChannels }) };
}

export function chooseFundChannels(store: StoreLike, raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 20) throw new AppError('请选择有效的基金波动通知渠道。');
  return raw.map((entry, i) => {
    const channel = typeof entry?.id === 'string' && store.get<Channel>('channels', entry.id);
    if (!channel || !channel.enabled || entry.version !== channel.version || raw.findIndex(c => c?.id === entry.id) !== i ||
        (channel.kind === 'email' && channel.config.preview !== false)) {
      throw new AppError('基金通知渠道已变更或不可用，请刷新后重新选择。', 409, 'CHANNEL_CHANGED');
    }
    return { id: channel.id, version: channel.version };
  });
}

// Only the worker calls this, in the same transaction as the new NAV. No alert on import,
// first sync, same-day correction, distribution, or a balance needing review.
export function queueFundMovement(store: StoreLike, code: string, oldDay: string | undefined, at: Date) {
  const { threshold, version, fundChannels } = readMovement(store);
  if (!threshold || !fundChannels?.length || !oldDay || getSettings(store).demoMode) return;
  const series = store.get<NavSeries>('fundNav', code);
  if (!series || series.failedAt) return;
  const [nav, previous] = series.rows;
  if (!nav || !previous || nav.day <= oldDay || nav.event) return;
  const percent = new Decimal(navMovementPercent(nav, previous));
  if (percent.abs().lt(threshold)) return;
  const holding = store.list<FundBalance>('fundHoldings').find(row =>
    row.code === code && row.anchor.day < nav.day && !valueFund(row, series).needsReview);
  if (!holding) return;
  const channelIds = fundChannels.filter(binding => {
    const channel = store.get<Channel>('channels', binding.id);
    return channel?.enabled && channel.version === binding.version;
  }).map(binding => binding.id);
  if (!channelIds.length) return;
  const change = (percent.gt(0) ? '+' : '') + percent.toFixed(2) + '%';
  enqueueEvent(store, {
    id: 'movement:' + code + ':' + nav.day, kind: 'movement', occurredAt: at.toISOString(),
    title: holding.name + ' · 净值 ' + change,
    body: nav.day + ' 公布净值 ' + nav.value + '，较 ' + previous.day + ' 变动 ' + change +
      '，达到设置的 ' + threshold + '% 提醒幅度。同一基金的多个账户合并提醒。',
    evidence: { code, day: nav.day, previousDay: previous.day, percent: percent.toFixed(), threshold, movementVersion: version },
    channelIds,
  });
}
