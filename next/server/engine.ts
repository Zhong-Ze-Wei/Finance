import { observe } from './observation.ts';
import { createTechnicalAccumulator, technicalFactors } from './technical-factors.ts';
import {chartPeriods} from '../shared/chart-periods.ts';
import { mainlandSinaSession } from '../shared/mainland-session.ts';
import { dailyRuleEvents } from './alert-budget.ts';
import { randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type { Bar, Channel, EventRecord, Instrument, NewsEvent, NewsItem, Position, Quote, ReportPeriod, Rule, RuleState } from '../shared/contracts.ts';
import { Store } from './store.ts';
import { AppError, createPosition, createRsiAccumulator, decimal, evaluateRule, factorValues, getSettings, metricUsesHistory, movingAveragePeriods, positionView, saveSettings, usesTechnicalFactors, validateRule } from './domain.ts';
import { enqueueEvent } from './notifications.ts';
import { formatReportBody, makeReportSnapshot } from './report.ts';
import { fetchBars, fetchQuote, MarketError, type BarInterval } from './market.ts';

export const DEMO_ETF: Instrument = { id: 'demo:etf', name: '沪深300 ETF（演示）', symbol: 'DEMO:510300', market: 'cn', type: 'etf', currency: 'CNY', priceSource: 'demo', priceId: 'etf', newsKeywords: ['沪深300', 'ETF'], verified: false, verificationNote: '固定演示数据，不是真实行情' };
export const DEMO_BTC: Instrument = { id: 'demo:btc', name: '比特币（演示）', symbol: 'DEMO:BTCUSDT', market: 'crypto', type: 'crypto', currency: 'USDT', priceSource: 'demo', priceId: 'btc', newsKeywords: ['Bitcoin', '比特币'], verified: false, verificationNote: '固定演示数据，不是真实行情' };
export function demoBars(instrument: Instrument): Bar[] {
  const base = instrument.id === DEMO_ETF.id ? 3 : 62000;
  return Array.from({ length: 100 }, (_, i) => {
    const close = new Decimal(base).mul(1 + i * 0.001 + Math.sin(i / 5) * 0.045).toDecimalPlaces(instrument.market === 'cn' ? 3 : 2);
    return { time: new Date(Date.UTC(2026, 6, 1 + i, 7)).toISOString(), open: close.mul('0.995').toFixed(), high: close.mul('1.01').toFixed(), low: close.mul('0.99').toFixed(), close: close.toFixed(), volume: '100000' };
  });
}
export function seedDemo(store: Store, now = new Date()) {
  store.transaction(() => {
    if (['positions','fundHoldings','fundFills','indexPlans'].some(key=>store.list(key,{limit:1}).length))
      throw new AppError('只能在空持仓库中创建演示数据', 409);
    const settings = getSettings(store); settings.demoMode = true; settings.news.enabled = true; settings.news.autoAnalyze = false; saveSettings(store, settings);
    const channel: Channel = { id: 'demo:email', name: '演示邮件 · 本地预览', kind: 'email', enabled: true, version: 1, config: { preview: true, from: 'observer@localhost', to: 'preview@localhost' } };
    store.put('channels', channel);
    for (const instrument of [DEMO_ETF, DEMO_BTC]) {
      store.put('instruments', instrument);
      const position = { ...createPosition({ quantity: instrument.market === 'cn' ? '1000' : '0.15', averageCost: instrument.market === 'cn' ? '3' : '62000', account: '演示账户', thesis: instrument.market === 'cn' ? '长期观察宽基 ETF，回到目标价时提醒，减少盯盘。' : '长期持有，关注价格区间、盈利变化与关键事件。' }, instrument.id, now), id: `${instrument.id}:position` };
      store.put('positions', position);
      const price = instrument.market === 'cn' ? '3.22' : '68000';
      store.put('quotes', { id: instrument.id, instrumentId: instrument.id, price, currency: instrument.currency, asOf: now.toISOString(), receivedAt: now.toISOString(), source: '固定演示数据', quality: 'demo' });
      store.put('bars', { id: instrument.id, bars: demoBars(instrument), fetchedAt: now.toISOString() });
    }
    const rules = [
      { id: 'demo:price', positionId: 'demo:etf:position', name: '跌破我的目标价', metric: 'price', threshold: '3.20', operator: 'below' },
      { id: 'demo:profit', positionId: 'demo:etf:position', name: '浮盈达到 200 元', metric: 'profit', threshold: '200', operator: 'above' },
      { id: 'demo:btc-profit', positionId: 'demo:btc:position', name: '浮盈达到 12%', metric: 'profitPercent', threshold: '12', operator: 'above' },
    ];
    for (const input of rules) store.put('rules', { ...validateRule({ ...input, channelIds: [channel.id], cooldownMinutes: 0 }), id: input.id });
    const event: NewsEvent = { id: 'demo:news-event', title: 'ETF 长期持仓观察示例', summary: '这是用于演示归组与来源展示的合成事件，不是真实新闻，也不是模型实际分析结果。', itemIds: ['demo:news-1', 'demo:news-2'], instrumentIds: [DEMO_ETF.id], firstSeenAt: now.toISOString(), updatedAt: now.toISOString() };
    store.put('newsEvents', event);
    for (let i = 1; i <= 2; i++) store.put<NewsItem>('newsItems', { id: `demo:news-${i}`, url: `https://example.com/demo-etf-${i}`, title: i === 1 ? '模拟基金公告：定期披露与长期观察' : '模拟媒体跟进：同一公告的另一篇报道', content: '合成演示材料：展示两篇报道如何归入同一事件，实际启用新闻后使用真实来源。', source: i === 1 ? '演示公告' : '演示媒体', tier: i === 1 ? 'official' : 'media', publishedAt: now.toISOString(), receivedAt: now.toISOString(), instrumentIds: [DEMO_ETF.id], status: 'analyzed', eventId: event.id, analysis: { title: i === 1 ? '模拟基金定期披露' : '模拟报道跟进', summary: event.summary, relevance: 85, importance: 60, sentiment: 'neutral', intensity: 0, reason: '演示：关联持仓的基金公告；不表示真实投资影响。', facts: ['所有文本均为合成演示数据'], promptVersion: 'demo', model: '未调用模型' } });
    store.put('meta', { id: 'demo', step: 0 });
  });
}
export function finishDemo(store: Store) {
  store.transaction(() => {
    const positions = store.list<Position>('positions').filter(p => p.instrumentId.startsWith('demo:'));
    const ids = new Set(positions.map(p => p.id));
    if (store.list<Rule>('rules').some(r => !ids.has(r.positionId) && r.channelIds.some(id => id.startsWith('demo:')))) throw new AppError('真实持仓的规则仍使用演示邮件，请先为这些规则选择正式渠道或清空渠道，再退出演示', 409);
    const rules = store.list<Rule>('rules').filter(r => ids.has(r.positionId));
    const ruleIds = new Set(rules.map(r => r.id));
    const events = store.list<EventRecord>('events').filter(e => e.id.startsWith('demo:') || (e.ruleId && ruleIds.has(e.ruleId)) || (e.positionId && ids.has(e.positionId)));
    const eventIds = new Set(events.map(e => e.id));
    for (const collection of ['instruments', 'quotes', 'bars', 'channels', 'newsItems', 'newsEvents', 'newsDeep']) for (const row of store.list<{id: string}>(collection)) if (row.id.startsWith('demo:')) store.remove(collection, row.id);
    for (const p of positions) store.remove('positions', p.id);
    for (const r of rules) { store.remove('rules', r.id); store.remove('ruleStates', r.id); }
    for (const e of events) store.remove('events', e.id);
    for (const d of store.list<{id: string; eventId: string}>('deliveries')) if (eventIds.has(d.eventId)) store.remove('deliveries', d.id);
    const settings = getSettings(store); settings.demoMode = false; settings.news.enabled = false; settings.reportChannelIds = settings.reportChannelIds.filter(id => id !== 'demo:email'); saveSettings(store, settings);
    store.remove('meta', 'demo');
  });
}
function validQuoteTime(asOf: string, nowMs: number): number | null {
  const time = Date.parse(asOf);
  return Number.isFinite(time) && time <= nowMs + 60_000 ? time : null;
}
type CachedBars = { bars: Bar[]; fetchedAt: string; closingSession?: string };
const historyCacheId = (instrument: Instrument, interval: BarInterval) => interval === '1d' ? instrument.id : `${instrument.id}:${interval}`;
const barSession = (bar: Bar | undefined) => bar?.sessionDate ?? bar?.time.slice(0,10);
const missingCloseRetryMs = 5 * 60_000;

export function createEngine(store: Store, options: { now?: () => Date; quoteFetcher?: typeof fetchQuote; barFetcher?: typeof fetchBars } = {}) {
  const now = options.now ?? (() => new Date());
  const owner = randomUUID(); let polling = false;
  const historyRequests = new Map<string,Promise<Bar[]>>();
  function currentHistory(saved: { fetchedAt?: string } | undefined, at = now(), maxAge = 3_600_000) {
    const age = at.getTime() - Date.parse(saved?.fetchedAt ?? '');
    return Number.isFinite(age) && age >= 0 && age < maxAge;
  }
  function expectedDailyClose(instrument: Instrument, at: Date) {
    const session = mainlandSinaSession(instrument, at.getTime());
    return session?.dailyDue ? session.date : null;
  }
  function dailyCacheCurrent(saved: CachedBars, expected: string | null, at: Date) {
    return currentHistory(saved, at) && (
      !expected || barSession(saved.bars.at(-1)) === expected ||
      (saved.closingSession === expected && at.getTime() - Date.parse(saved.fetchedAt) < missingCloseRetryMs)
    );
  }
  function historyCurrent(saved: CachedBars, interval: BarInterval, expected: string | null, at: Date) {
    return interval === '1d' ? dailyCacheCurrent(saved, expected, at) : currentHistory(saved, at, 60_000);
  }
  function savedChart(instrument: Instrument, interval: BarInterval, at = now()) {
    const saved = store.get<CachedBars>('bars', historyCacheId(instrument, interval));
    const expected = interval === '1d' ? expectedDailyClose(instrument, at) : null;
    return saved && { ...saved, current: historyCurrent(saved, interval, expected, at) };
  }
  function savedDailyChart(instrument: Instrument, at = now()) {
    return savedChart(instrument, '1d', at);
  }
  function getViews() {
    const settings = getSettings(store);
    return store.list<Position>('positions').map(position => {
      const instrument = store.get<Instrument>('instruments', position.instrumentId);
      if (!instrument) throw new AppError('持仓对应的标的数据缺失', 500);
      const quote = store.get<Quote>('quotes', instrument.id);
      if (quote && quote.quality !== 'demo') {
        const nowMs = now().getTime();
        const quoteTime = validQuoteTime(quote.asOf, nowMs);
        quote.quality = quoteTime === null || nowMs - quoteTime > settings.staleAfterMinutes * 60000 ? 'stale' : 'fresh';
      }
      return positionView(position, instrument, quote);
    });
  }
  function evaluateAll(unavailable?: ReadonlySet<string>) {
    let events = 0;
    const counts={eligible:0,evaluated:0,missingQuote:0,budgetStops:0,missingHistory:0,duplicate:0,
      staleQuote:0,invalidQuote:0,missingHolding:0,missingCost:0,missingFactor:0};
    const views = new Map(getViews().map(v => [v.id, v]));
    const blocked = unavailable ?? new Set(store.list<{id:string;status?:string;error?:string}>('marketHealth')
      .filter(item => item.status === 'no_trade' || item.status === 'quote_error' ||
        item.status === 'older_quote' || (!item.status && item.error)).map(item => item.id));
    const histories = new Map<string, {
      fresh: boolean;
      factors: NonNullable<Parameters<typeof evaluateRule>[6]>;
    }>();
    store.transaction(() => {
      for (const rule of store.list<Rule>('rules')) {
        const view = views.get(rule.positionId);
        if(rule.enabled) counts.eligible++;
        if (!view?.quote || blocked.has(view.instrumentId)) { if(rule.enabled) counts.missingQuote++;continue; }
        if (view.dailyAlertLimit && dailyRuleEvents(store,view.id,now(),getSettings(store).timezone)>=view.dailyAlertLimit) {if(rule.enabled) counts.budgetStops++;continue;}
        let factors: Parameters<typeof evaluateRule>[6];
        if (metricUsesHistory(rule.metric)) {
          const { asOf } = view.quote;
          const key = JSON.stringify([view.instrumentId, asOf]);
          let history = histories.get(key);
          if (!history) {
            const saved = store.get<CachedBars>('bars', view.instrumentId);
            const session = mainlandSinaSession(view.instrument,Date.parse(asOf));
            let closedBars: Bar[] | undefined;
            const closed = () => closedBars ??= (saved?.bars ?? []).filter(bar => bar.time <= asOf &&
              (!session || session.dailyDue || (bar.sessionDate ?? bar.time.slice(0,10)) < session.date));
            let technical: ReturnType<typeof technicalFactors> | undefined;
            let rsi: string | null | undefined;
            history = {
              fresh: view.instrument.priceSource === 'demo' || (currentHistory(saved) &&
                (!session?.dailyDue || barSession(saved?.bars.at(-1)) === session.date)),
              factors: {
                get closedBars() { return closed(); },
                get technical() { return technical ??= technicalFactors(closed()); },
                get rsi() {
                  if (rsi === undefined) rsi = factorValues(closed()).rsi;
                  return rsi;
                },
              },
            };
            histories.set(key, history);
          }
          // Preserve state during stale history so recovery can evaluate this quote.
          if (!history.fresh) { if(rule.enabled) counts.missingHistory++;continue; }
          factors = history.factors;
        }
        const old = store.get<RuleState>('ruleStates', rule.id);
        const result = evaluateRule(rule, view, view.quote, old, now(), [], factors);
        if(rule.enabled) {
          // observationKey identifies the rule inputs; it intentionally stays
          // constant across quotes. Count the evaluator's decision for this tick.
          switch(result.reason) {
            case 'duplicate_or_out_of_order':counts.duplicate++;break;
            case 'disabled_or_stale':counts.staleQuote++;break;
            case 'invalid_quote':counts.invalidQuote++;break;
            case 'holding_required':counts.missingHolding++;break;
            case 'cost_required':counts.missingCost++;break;
            case 'insufficient_data':counts.missingFactor++;break;
            default:counts.evaluated++;
          }
        }
        store.put('ruleStates', result.state);
        if (result.event) { enqueueEvent(store, result.event); events++; }
      }
    });
    if(!getSettings(store).demoMode)observe(store,+now(),counts);
    return events;
  }
  async function barsFor(instrument: Instrument, interval:BarInterval='1d') {
    if(!chartPeriods(instrument).includes(interval)) throw new AppError('Unsupported bar interval for market');
    const cacheId=historyCacheId(instrument,interval);
    const saved = store.get<CachedBars>('bars', cacheId);
    const startedAt = now();
    const expected = interval === '1d' ? expectedDailyClose(instrument, startedAt) : null;
    if (saved && historyCurrent(saved, interval, expected, startedAt)) return saved.bars;
    const requestKey = JSON.stringify([cacheId,expected]);
    const pending = historyRequests.get(requestKey);
    if (pending) return pending;
    const request = (async () => {
      const bars = instrument.priceSource === 'demo' ? demoBars(instrument) : await (options.barFetcher ?? fetchBars)(instrument,{interval,now:()=>startedAt});
      const current = store.get<CachedBars>('bars',cacheId);
      if (current && Date.parse(current.fetchedAt) > startedAt.getTime()) return current.bars;
      if (expected && barSession(current?.bars.at(-1)) === expected && barSession(bars.at(-1)) !== expected) {
        throw new MarketError('MARKET_OLDER_HISTORY','数据源暂未返回已缓存的当日收盘日线');
      }
      store.put('bars', {id:cacheId,bars,fetchedAt:startedAt.toISOString(),...(expected ? {closingSession:expected} : {})});
      return bars;
    })().finally(() => historyRequests.delete(requestKey));
    historyRequests.set(requestKey,request);
    return request;
  }
  async function refreshQuote(instrument: Instrument) {
    const quote = await (options.quoteFetcher ?? fetchQuote)(instrument, { now });
    if (quote.currency !== instrument.currency) throw new AppError('行情币种与标的不匹配');
    decimal(quote.price, '行情价格', { positive: true });
    const checkedAt = now();
    const quoteTime = validQuoteTime(quote.asOf, checkedAt.getTime());
    if (quoteTime === null) throw new AppError('数据源返回的报价时间无效');
    const previous = store.get<Quote>('quotes', instrument.id);
    const previousTime = previous ? validQuoteTime(previous.asOf, checkedAt.getTime()) : null;
    if (previous && previousTime !== null && previousTime > quoteTime) {
      store.put('marketHealth', { id: instrument.id, checkedAt: checkedAt.toISOString(), error: null, status: 'older_quote', asOf: previous.asOf });
      return false;
    }
    store.put('quotes', { ...quote, id: instrument.id });
    store.put('marketHealth', { id: instrument.id, checkedAt: checkedAt.toISOString(), error: null, asOf: quote.asOf });
    return true;
  }
  function recordQuoteFailure(instrument: Instrument, error: unknown) {
    if (error instanceof MarketError && error.code === 'MARKET_NO_TRADE') {
      const previous = store.get<Quote>('quotes', instrument.id);
      store.put('marketHealth', { id: instrument.id, checkedAt: now().toISOString(), error: null, status: 'no_trade', asOf: previous?.asOf });
      return null;
    }
    const message = error instanceof Error ? error.message : '行情失败';
    store.put('marketHealth', { id: instrument.id, checkedAt: now().toISOString(), status: 'quote_error', error: message });
    return message;
  }
  async function pollFirstQuotes() {
    const first = store.list<{id: string}>('firstQuotes', {limit:3});
    if (!first.length || polling || !store.acquireLease('market-poll', owner, 90000, now().getTime())) return;
    polling = true;
    try {
      const watched = new Set(store.list<Position>('positions').map(position => position.instrumentId));
      await Promise.all(first.map(async ({id}) => {
        const instrument = store.get<Instrument>('instruments', id);
        if (watched.has(id) && instrument && instrument.priceSource !== 'demo' && !store.get('quotes',id)) {
          try { await refreshQuote(instrument); } catch (error) { recordQuoteFailure(instrument,error); }
        }
        store.remove('firstQuotes', id);
      }));
    } finally { polling = false; store.releaseLease('market-poll', owner); }
  }
  async function poll() {
    if (polling || !store.acquireLease('market-poll', owner, 90000, now().getTime())) return { busy: true, events: 0, errors: [] };
    const pollStart=performance.now();
    polling = true; const errors: Array<{instrumentId: string; error: string}> = [];
    const unavailable = new Set<string>();
    try {
      const needed = new Set(store.list<Position>('positions').map(p => p.instrumentId));
      const instruments = store.list<Instrument>('instruments').filter(i => needed.has(i.id));
      const indicatorPositions = new Set(store.list<Rule>('rules').filter(r => r.enabled && metricUsesHistory(r.metric)).map(r => r.positionId));
      const indicatorInstruments = new Set(store.list<Position>('positions').filter(p => indicatorPositions.has(p.id)).map(p => p.instrumentId));
      for (let i = 0; i < instruments.length; i += 3) {
        store.acquireLease('market-poll', owner, 90000, now().getTime());
        await Promise.all(instruments.slice(i, i + 3).map(async instrument => {
          if (instrument.priceSource === 'demo') return;
          try {
            if (!await refreshQuote(instrument)) { unavailable.add(instrument.id); return; }
            const asOf = store.get<Quote>('quotes', instrument.id)?.asOf;
            if (indicatorInstruments.has(instrument.id)) {
              try {
                const bars = await barsFor(instrument);
                const session = asOf && mainlandSinaSession(instrument,Date.parse(asOf));
                if (session && session.dailyDue && barSession(bars.at(-1)) !== session.date) {
                  store.put('marketHealth', {id:instrument.id,checkedAt:now().toISOString(),asOf,status:'history_pending',error:null});
                }
              }
              catch (error) {
                const message = error instanceof Error ? error.message : '日线读取失败';
                errors.push({instrumentId: instrument.id, error: message});
                store.put('marketHealth', {id: instrument.id, checkedAt: now().toISOString(), asOf, status: 'history_error', error: message});
              }
            }
          } catch (error) {
            unavailable.add(instrument.id);
            const message = recordQuoteFailure(instrument, error);
            if (message) errors.push({instrumentId: instrument.id,error: message});
          } finally { store.remove('firstQuotes', instrument.id); }
        }));
      }
      const events = evaluateAll(unavailable);
      if(!getSettings(store).demoMode)observe(store,+now(),{polls:1,quoteChecks:instruments.length,quoteBlocked:unavailable.size,pollErrors:errors.length},{poll:performance.now()-pollStart});
      store.put('meta', { id: 'poll', at: now().toISOString(), errors, events });
      return { busy: false, events, errors };
    } finally { polling = false; store.releaseLease('market-poll', owner); }
  }
  function advanceDemo() {
    if (!getSettings(store).demoMode) throw new AppError('当前不是演示模式', 409);
    // Establish baseline before progressing, even when called immediately after seed.
    evaluateAll();
    const record = store.get<{step: number}>('meta', 'demo') ?? { step: 0 };
    const step = record.step + 1;
    const etf = ['3.22', '3.19', '3.21', '3.30', '3.18', '3.24'];
    const btc = ['68000', '67500', '70000', '72000', '68500', '71000'];
    for (const instrument of [DEMO_ETF, DEMO_BTC]) {
      if (!store.get('instruments', instrument.id)) continue;
      const previous = store.get<Quote>('quotes', instrument.id);
      const at = new Date(Math.max(now().getTime(), Date.parse(previous?.asOf ?? '') + 1 || 0)).toISOString();
      store.put('quotes', { id: instrument.id, instrumentId: instrument.id, price: (instrument.market === 'cn' ? etf : btc)[step % etf.length], currency: instrument.currency, asOf: at, receivedAt: at, source: '固定演示数据', quality: 'demo' });
    }
    store.put('meta', { id: 'demo', step });
    return { step, events: evaluateAll() };
  }
  function replay(ruleInput: string | Rule, inputBars: unknown) {
    const rule = typeof ruleInput === 'string' ? store.get<Rule>('rules', ruleInput) : ruleInput;
    if (!rule) throw new AppError('规则不存在', 404);
    if(['changePercent','absoluteChangePercent'].includes(rule.metric)) throw new AppError('涨跌幅回放需要历史行情基准；现有日线不能还原盘中或24小时涨跌幅',422,'REPLAY_BASIS_UNAVAILABLE');
    const position = store.get<Position>('positions', rule.positionId);
    const instrument = position && store.get<Instrument>('instruments', position.instrumentId);
    if (!position || !instrument) throw new AppError('规则对应的标的不存在', 404);
    const raw = inputBars ?? store.get<{bars: Bar[]}>('bars', instrument.id)?.bars;
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 5000) throw new AppError('回放需要 2–5000 根历史日线');
    const bars: Bar[] = raw.map((b: Bar) => { if (!b || !Number.isFinite(Date.parse(b.time))) throw new AppError('历史时间无效'); return { time: new Date(b.time).toISOString(), sessionDate: typeof b.sessionDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.sessionDate) ? b.sessionDate : undefined, open: decimal(b.open, '开盘', {positive: true}), high: decimal(b.high, '最高', {positive: true}), low: decimal(b.low, '最低', {positive: true}), close: decimal(b.close, '收盘', {positive: true}) }; });
    for (let i = 1; i < bars.length; i++) if (bars[i].time <= bars[i - 1].time) throw new AppError('历史时间必须严格递增且不能重复');
    const technical = usesTechnicalFactors(rule.metric) ? createTechnicalAccumulator() : null;
    const rsi = rule.metric === 'rsi' ? createRsiAccumulator() : null;
    const averagePeriod = movingAveragePeriods[rule.metric];
    let state: RuleState | undefined; const events: EventRecord[] = []; const points: Record<string, unknown>[] = [];
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i], at = new Date(bar.time);
      const quote: Quote = { instrumentId: instrument.id, price: bar.close, currency: instrument.currency, asOf: bar.time, receivedAt: bar.time, source: '历史日线回放', quality: 'fresh' };
      technical?.push(bar);
      rsi?.push(bar.close);
      const history = technical ? bars.slice(0, i + 1)
        : averagePeriod ? bars.slice(Math.max(0, i + 1 - averagePeriod), i + 1) : undefined;
      const result = evaluateRule({ ...rule, enabled: true }, positionView(position, instrument, quote), quote, state, at,
        history, { technical: technical?.snapshot(bar.time), rsi: rsi?.value() });
      state = result.state;
      if (result.event) events.push({ ...result.event, channelIds: [] });
      points.push({ time: bar.time, sessionDate: bar.sessionDate, price: bar.close, value: state.previousValue, triggered: !!result.event, reason: result.reason });
    }
    return { events, points, summary: { bars: bars.length, signals: events.length, from: bars[0].time, to: bars.at(-1)!.time, fromSession: bars[0].sessionDate, toSession: bars.at(-1)!.sessionDate, mode: position.holdingEnabled === false ? '仅回放价格和技术条件，不计算持仓收益' : position.averageCostKnown===false ? '均价待补，仅回放价格和技术条件' : '假设整个区间持有当前数量和成本', ...(rule.metric==='vegasDeviation'?{sampling:'daily_close',limitation:'仅按每日收盘报价重算通道，不能还原盘中突破'}:{}),priceBasis: '日线未复权；不含分红、交易和成交费用', deliveries: 0, ruleVersion: rule.version } };
  }
  function reportIfDue(at = now()) {
    const settings = getSettings(store);
    if (!settings.reportEnabled) return;
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: settings.timezone, weekday: 'short', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(at);
    const hour = Number(parts.find(part => part.type === 'hour')?.value);
    const weekday = parts.find(part => part.type === 'weekday')?.value;
    if (hour < settings.reportHour || (settings.reportFrequency === 'weekly' && weekday !== 'Sun')) return;
    return report(true, false, at);
  }
  function report(scheduled = false, preview = false, at = now(), requestedPeriod?: ReportPeriod) {
    const settings = getSettings(store);
    const dateFormat = new Intl.DateTimeFormat('en-CA', {timeZone: settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit'});
    const date = dateFormat.format(at);
    const weekly = (requestedPeriod ?? (scheduled ? settings.reportFrequency : 'daily')) === 'weekly';
    const periodStart = new Date(`${date}T00:00:00Z`);
    if (weekly) periodStart.setUTCDate(periodStart.getUTCDate() - (periodStart.getUTCDay() + 6) % 7);
    const fromDate = periodStart.toISOString().slice(0, 10);
    const period = weekly && fromDate !== date ? `${fromDate} 至 ${date}` : date;
    const baselineId = weekly ? 'last-weekly-report' : 'last-report';
    const id = scheduled ? (weekly ? `report:weekly:${fromDate}` : `report:${date}`) : `report:${randomUUID()}`;
    const existing = store.get<EventRecord>('events', id); if (existing) return existing;
    const positions = getViews();
    const previous = store.get<{positions: ReturnType<typeof getViews>; at?: string}>('meta', baselineId);
    const snapshot = makeReportSnapshot(store, settings, positions, previous, weekly ? 'weekly' : 'daily', fromDate, at, dateFormat);
    const draft: EventRecord = {
      id, kind:'report', title:`${period} 持仓${weekly ? '周报' : '变化报告'}`, body:formatReportBody(snapshot,period),
      occurredAt:at.toISOString(), channelIds:settings.reportChannelIds,
      evidence:{ positions, ruleEventIds:snapshot.triggers.map(trigger=>trigger.id), ruleEventCount:snapshot.triggerCount,
        newsEventIds:snapshot.news?.map(item=>item.id) ?? [], scheduled, snapshot },
    };
    if (preview) return draft;
    return store.transaction(() => {
      const event = enqueueEvent(store, draft);
      store.put('meta', { id: baselineId, positions, at: at.toISOString() });
      return event;
    });
  }
  return { getViews, evaluateAll, poll, pollFirstQuotes, advanceDemo, barsFor, savedChart, savedDailyChart, replay, report, reportIfDue };
}
