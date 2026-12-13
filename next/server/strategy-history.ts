import type { Bar, Instrument } from '../shared/contracts.ts';
import { fetchBars, fetchOlderCryptoDaily } from './market.ts';
import type { strategyInputs } from './strategy-backtest.ts';

type Inputs = Pick<ReturnType<typeof strategyInputs>, 'from' | 'to' | 'metric'>;
const DAY_MS = 86_400_000;
const MAX_CRYPTO_DAYS = 1830;
const ARCHIVE_TTL = 5 * 60_000;
const day = (bar: Bar) => bar.sessionDate || bar.time.slice(0, 10);
const daysBefore = (value: string, days: number) => new Date(Date.parse(value) - days * DAY_MS).toISOString().slice(0, 10);

interface History { bars: Bar[]; archiveIncomplete: boolean; }

export function createStrategyHistory(getRecent: (instrument: Instrument) => Promise<Bar[]>, provider: { fetchImpl?: typeof fetch; now: () => Date }) {
  const cached = new Map<string, { at: number; history: History }>();
  const pending = new Map<string, Promise<History>>();

  async function extend(instrument: Instrument, recent: Bar[], target: string, until: string, archiveOnly: boolean): Promise<History> {
    const signal = AbortSignal.timeout(19_000);
    const options = { ...provider, signal };
    let bars = archiveOnly ? [] : recent;
    try {
      if (instrument.market !== 'crypto') {
        const older = await fetchBars(instrument, { ...options, backtestHistory: true });
        const latest = recent.at(-1);
        const merged = new Map(older.filter(bar => !latest || day(bar) <= day(latest)).map(bar => [day(bar), bar]));
        // Prefer recent prices at overlapping dates while filling holes from the same archive source.
        for (const bar of recent) merged.set(day(bar), bar);
        return { bars: [...merged.values()].sort((a, b) => day(a).localeCompare(day(b))), archiveIncomplete: false };
      }

      // OKX pages use an exclusive opening timestamp. This cursor includes the requested last UTC session.
      let before = bars[0]?.time ?? new Date(Date.parse(until) + 2 * DAY_MS).toISOString();
      for (let page = 0; page < 20 && (!bars.length || day(bars[0]) > target); page++) {
        const older = await fetchOlderCryptoDaily(instrument, { time: before }, options);
        if (!older.length) return { bars, archiveIncomplete: false };
        before = older[0].time;
        bars = [...older, ...bars];
      }
      return { bars, archiveIncomplete: bars.length > 0 && day(bars[0]) > target };
    } catch {
      return { bars, archiveIncomplete: true };
    }
  }

  return async (instrument: Instrument, input: Inputs, extended: boolean): Promise<History> => {
    const recent = await getRecent(instrument);
    if (!recent.length) return { bars: recent, archiveIncomplete: false };
    const recentStart = day(recent[0]), recentEnd = day(recent.at(-1)!);
    const until = input.to && input.to < recentEnd ? input.to : recentEnd;
    const archiveOnly = instrument.market === 'crypto' && until < recentStart;
    const before = input.from && input.metric !== 'price' ? daysBefore(input.from, 35) : input.from;
    const endsNearStart = input.to && until <= day(recent[0]);
    if (!extended && !endsNearStart && (!before || before >= recentStart)) {
      return { bars: recent, archiveIncomplete: false };
    }

    const minimum = daysBefore(until, MAX_CRYPTO_DAYS + (input.metric === 'price' ? 0 : 35));
    const target = before ? (before < minimum ? minimum : before) : extended ? minimum : daysBefore(until, 299);
    const key = JSON.stringify([instrument.id, recentStart, recentEnd, instrument.market === 'crypto' ? [target, until] : null]);
    const saved = cached.get(key);
    if (saved && provider.now().getTime() - saved.at < ARCHIVE_TTL) return saved.history;
    const active = pending.get(key);
    if (active) return active;
    const work = extend(instrument, recent, target, until, archiveOnly).then(history => {
      if (!history.archiveIncomplete) {
        cached.delete(key);
        cached.set(key, { at: provider.now().getTime(), history });
        if (cached.size > 5) cached.delete(cached.keys().next().value!);
      }
      return history;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  };
}
