import type { AssetTrend, Bar } from '../shared/contracts.ts';

export function savedTrend(bars: Bar[], now: number): AssetTrend | undefined {
  const valid = bars.filter(bar => Number.isFinite(Date.parse(bar.time)) && Date.parse(bar.time) <= now && Number.isFinite(Number(bar.close)) && Number(bar.close) > 0);
  const ordered = [...new Map(valid.map(bar => [Date.parse(bar.time), bar])).values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).slice(-30);
  if (ordered.length < 2) return undefined;
  return { values: ordered.map(bar => bar.close), from: ordered[0].sessionDate || ordered[0].time.slice(0, 10), to: ordered.at(-1)!.sessionDate || ordered.at(-1)!.time.slice(0, 10) };
}
