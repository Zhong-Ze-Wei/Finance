import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { createEngine } from './engine.ts';
import { createPosition, evaluateRule, validateRule } from './domain.ts';
import { CATALOGUE, MarketError } from './market.ts';
import type { Bar, EventRecord, Quote, RuleState } from '../shared/contracts.ts';

const at = new Date('2026-11-16T04:00:00Z');
const instrument = CATALOGUE[3];
const bars: Bar[] = Array.from({ length: 20 }, (_, index) => ({
  time: new Date(Date.UTC(2026, 9, 27 + index)).toISOString(),
  open: String(100 + index), high: String(102 + index), low: String(99 + index), close: String(101 + index),
}));
function setup() {
  const store = new Store();
  const position = createPosition({ holdingEnabled: false }, instrument.id, at);
  store.put('instruments', instrument); store.put('positions', position);
  const rules = [
    validateRule({ positionId: position.id, name: 'price', metric: 'price', operator: 'above', threshold: '50', initialTrigger: true }),
    validateRule({ positionId: position.id, name: 'rsi', metric: 'rsi', operator: 'above', threshold: '70', initialTrigger: true }),
    validateRule({ positionId: position.id, name: 'ma', metric: 'maDeviation', operator: 'above', threshold: '1', initialTrigger: true }),
  ];
  rules.forEach(rule => store.put('rules', rule));
  const quote: Quote = { instrumentId: instrument.id, price: '120', currency: 'USDT', source: 'test', asOf: at.toISOString(), receivedAt: at.toISOString(), quality: 'fresh' };
  return { store, rules, quote };
}

test('failed daily refresh suspends indicator rules without consuming their state; price alerts and recovery remain functional', async () => {
  const { store, rules, quote } = setup();
  store.put('bars', { id: instrument.id, bars, fetchedAt: '2026-11-15T00:00:00Z' });
  let failing = true;
  const options = { now: () => at, quoteFetcher: async () => quote, barFetcher: async () => { if (failing) throw new Error('history unavailable'); return bars; } };
  try {
    const engine = createEngine(store, options);
    const failed = await engine.poll();
    assert.equal(failed.errors.length, 1);
    assert.equal(failed.events, 1, 'only the independent price rule may trigger');
    assert.equal(store.get<{status:string}>('marketHealth', instrument.id)?.status, 'history_error');
    assert.deepEqual(store.list<EventRecord>('events').map(event => event.ruleId), [rules[0].id]);
    for (const rule of rules.slice(1)) assert.equal(store.get<RuleState>('ruleStates', rule.id), undefined);
    const restarted = createEngine(store, options);
    assert.equal(restarted.evaluateAll(), 0, 'restart must not revive stale indicator data');
    failing = false;
    assert.equal((await restarted.poll()).events, 2, 'successful refresh must evaluate both indicators even at the same quote timestamp');
    assert.equal((await restarted.poll()).events, 0, 'the same successful observation cannot notify twice');
    assert.equal(store.list('events').length, 3);
    assert.equal(store.list('deliveries').length, 0);
  } finally { store.close(); }
});

test('unknown, expired and future history refresh timestamps never authorize indicator evaluation', () => {
  for (const fetchedAt of [undefined, 'invalid', '2026-11-16T03:00:00Z', '2026-11-17T04:00:00Z']) {
    const { store, rules, quote } = setup();
    try {
      store.put('quotes', { ...quote, id: instrument.id });
      store.put('bars', { id: instrument.id, bars, fetchedAt });
      assert.equal(createEngine(store, { now: () => at }).evaluateAll(), 1);
      for (const rule of rules.slice(1)) assert.equal(store.get('ruleStates', rule.id), undefined);
    } finally { store.close(); }
  }
});

test('recently validated daily history is reused within its existing one-hour lifetime', async () => {
  const { store, quote } = setup(); let historyRequests = 0;
  try {
    store.put('bars', { id: instrument.id, bars, fetchedAt: '2026-11-16T03:30:00Z' });
    const engine = createEngine(store, { now: () => at, quoteFetcher: async () => quote, barFetcher: async () => { historyRequests++; return bars; } });
    assert.equal((await engine.poll()).events, 3);
    assert.equal(historyRequests, 0);
  } finally { store.close(); }
});

test('mainland daily cache refreshes at the close boundary, throttles a missing row, and protects confirmed history', async () => {
  const store=new Store(), etf=CATALOGUE[0];
  const previous:Bar={...bars[0],time:'2026-11-17T07:00:00Z',sessionDate:'2026-11-17'};
  const today:Bar={...previous,time:'2026-11-18T07:00:00Z',sessionDate:'2026-11-18'};
  let clock='2026-11-18T07:34:00Z', supplied=[previous], requests=0;
  store.put('bars',{id:etf.id,bars:[previous],fetchedAt:clock});
  const engine=createEngine(store,{now:()=>new Date(clock),barFetcher:async()=>{requests++;return supplied;}});
  try {
    assert.deepEqual(await engine.barsFor(etf),[previous]);assert.equal(requests,0);
    clock='2026-11-18T07:35:00Z';
    // Older releases stored successful fetch times even when today's row was intentionally excluded.
    store.put('bars',{id:etf.id,bars:[previous],fetchedAt:clock});
    await Promise.all([engine.barsFor(etf),engine.barsFor(etf)]); assert.equal(requests,1);
    clock='2026-11-18T07:39:59Z';supplied=[previous,today];
    assert.deepEqual(await engine.barsFor(etf),[previous]);assert.equal(requests,1);
    clock='2026-11-18T07:40:00Z';
    assert.deepEqual(await engine.barsFor(etf),supplied);assert.equal(requests,2);
    clock='2026-11-18T08:45:00Z';supplied=[previous];
    await assert.rejects(engine.barsFor(etf),{code:'MARKET_OLDER_HISTORY'});
    assert.deepEqual(store.get<{bars:Bar[]}>('bars',etf.id)?.bars,[previous,today]);
  } finally {store.close();}
});

test('a missing mainland closing row suspends technical rules but allows live price evaluation', async () => {
  const store=new Store(), etf=CATALOGUE[0];
  let clock=new Date('2026-11-18T07:35:00Z');
  const position=createPosition({holdingEnabled:false},etf.id,clock);
  store.put('instruments',etf);store.put('positions',position);
  const price=store.put('rules',validateRule({positionId:position.id,metric:'price',operator:'above',threshold:'1',initialTrigger:true}));
  const rsi=store.put('rules',validateRule({positionId:position.id,metric:'rsi',operator:'above',threshold:'1',initialTrigger:true}));
  const previous=bars.map((bar,index)=>({...bar,time:new Date(Date.UTC(2026,9,29+index,7)).toISOString()}));
  const engine=createEngine(store,{now:()=>clock,quoteFetcher:async()=>({instrumentId:etf.id,source:'sina',currency:'CNY',price:'120',asOf:'2026-11-18T07:35:00Z',receivedAt:clock.toISOString(),quality:'fresh'}),barFetcher:async()=>clock.getUTCMinutes()<40?previous:[...previous,{...previous.at(-1)!,time:'2026-11-18T07:00:00Z',sessionDate:'2026-11-18'}]});
  try {
    assert.equal((await engine.poll()).events,1);
    assert.equal(store.get<{status:string}>('marketHealth',etf.id)?.status,'history_pending');
    assert.equal(store.get<RuleState>('ruleStates',rsi.id),undefined);
    assert.deepEqual(store.list<EventRecord>('events').map(item=>item.ruleId),[price.id]);
    clock=new Date('2026-11-18T07:40:00Z');
    assert.equal((await engine.poll()).events,1);
    assert.equal(store.get<{status:string}>('marketHealth',etf.id)?.status,undefined);
    assert.ok(store.get<RuleState>('ruleStates',rsi.id));
    assert.equal(store.list('deliveries').length,0);
  } finally {store.close();}
});

test('live rules share one history read and preserve independent evaluation and evidence', () => {
  const { store, rules, quote } = setup();
  const history = Array.from({ length: 180 }, (_, index) => ({
    ...bars[0],
    time: new Date(at.getTime() + (index - 175) * 86_400_000).toISOString(),
    close: String(index < 176 ? 100 + index / 100 : 1_000 + index),
  }));
  try {
    for (const metric of ['rsi', 'atrPercent', 'ema144Deviation'] as const) {
      const rule = validateRule({ positionId: rules[0].positionId, metric, operator: 'above', threshold: '0', initialTrigger: true });
      rules.push(rule);
      store.put('rules', rule);
    }
    store.put('quotes', { ...quote, id: instrument.id });
    store.put('bars', { id: instrument.id, bars: history, fetchedAt: at.toISOString() });
    const engine = createEngine(store, { now: () => at });
    const [view] = engine.getViews();
    const expected = rules.map(rule => evaluateRule(rule, view, view.quote!, undefined, at, history));
    let historyReads = 0;
    const read = store.get.bind(store);
    store.get = (collection, id) => {
      if (collection === 'bars') historyReads++;
      return read(collection, id);
    };

    assert.equal(engine.evaluateAll(), expected.filter(item => item.event).length);
    assert.equal(historyReads, 1);
    for (const item of expected) {
      assert.deepEqual(store.get('ruleStates', item.state.id), item.state);
      if (item.event) assert.deepEqual(store.get('events', item.event.id), JSON.parse(JSON.stringify(item.event)));
    }
  } finally { store.close(); }
});

test('a bad provider timestamp cannot replace a valid quote or prevent recovery from bad saved data', async () => {
  const { store, quote } = setup();
  let incoming = quote;
  const engine = createEngine(store, { now: () => at, quoteFetcher: async () => incoming, barFetcher: async () => bars });
  try {
    store.put('quotes', { ...quote, id: instrument.id });
    for (const badTime of ['invalid', '2026-11-17T04:00:00Z']) {
      incoming = { ...quote, price: '999', asOf: badTime };
      const poll = await engine.poll();
      assert.match(poll.errors[0]?.error ?? '', /报价时间无效/);
      assert.equal(engine.getViews()[0].quote?.price, quote.price);
      store.put('quotes', { ...incoming, id: instrument.id });
      assert.equal(engine.getViews()[0].quote?.quality, 'stale');
      incoming = quote;
      assert.equal((await engine.poll()).errors.length, 0);
      assert.equal(engine.getViews()[0].quote?.asOf, quote.asOf);
    }
    incoming = { ...quote, price: '80', asOf: '2026-11-16T03:59:00Z' };
    assert.equal((await engine.poll()).errors.length, 0);
    assert.equal(engine.getViews()[0].quote?.price, quote.price);
    assert.equal(store.get<{ asOf: string }>('marketHealth', instrument.id)?.asOf, quote.asOf);
    assert.equal(store.get<{status:string}>('marketHealth', instrument.id)?.status, 'older_quote');
  } finally { store.close(); }
});

test('failed or regressive quotes cannot initialize alerts from cache; a genuinely newer quote resumes crossing exactly once', async () => {
  const {store,rules,quote} = setup();
  const priceRule = rules[0];
  store.remove('rules',rules[1].id); store.remove('rules',rules[2].id);
  let clock = at.getTime();
  // The cached price satisfies an enabled first-observation rule.
  const saved = {...quote,id:instrument.id,price:'60'};
  let mode: 'offline' | 'older' | 'recovered' | 'crossed' = 'offline';
  const options = {now:()=>new Date(clock),quoteFetcher:async()=>{
    if(mode==='offline')throw new Error('provider offline');
    if(mode==='older')return {...quote,price:'80',asOf:new Date(at.getTime()-60_000).toISOString()};
    return {...quote,price:mode==='crossed'?'60':'40',asOf:new Date(clock).toISOString()};
  }};
  try {
    store.put('quotes',saved);
    assert.equal((await createEngine(store,options).poll()).events,0);
    assert.equal(store.get<{status:string}>('marketHealth',instrument.id)?.status,'quote_error');
    assert.equal(createEngine(store,options).evaluateAll(),0);
    assert.equal(store.get('ruleStates',priceRule.id),undefined);
    assert.deepEqual(store.get('quotes',instrument.id),saved);
    mode='older'; clock+=60_000;
    assert.equal((await createEngine(store,options).poll()).events,0);
    assert.equal(createEngine(store,options).evaluateAll(),0);
    assert.equal(store.get('ruleStates',priceRule.id),undefined);
    mode='recovered'; clock+=60_000;
    assert.equal((await createEngine(store,options).poll()).events,0);
    assert.equal(store.get<RuleState>('ruleStates',priceRule.id)?.previousMatched,false);
    mode='crossed'; clock+=60_000;
    const engine=createEngine(store,options);
    assert.equal((await engine.poll()).events,1);
    assert.equal((await engine.poll()).events,0);
    assert.equal(store.list('events').length,1);
  } finally {store.close();}
});

test('a provider with no trade preserves the quote and defers rule checks until a real quote arrives', async () => {
  const { store, rules, quote } = setup();
  let hasTrade = false;
  const engine = createEngine(store, { now: () => at, barFetcher: async () => bars, quoteFetcher: async () => {
    if (!hasTrade) throw new MarketError('MARKET_NO_TRADE', 'No trade');
    return quote;
  } });
  try {
    const saved = { ...quote, id: instrument.id, asOf: '2026-11-16T03:59:00Z' };
    store.put('quotes', saved);
    assert.deepEqual(await engine.poll(), { busy: false, events: 0, errors: [] });
    assert.deepEqual(store.get('quotes', instrument.id), saved);
    assert.equal(store.get('ruleStates', rules[0].id), undefined);
    assert.equal(store.get<{ status: string }>('marketHealth', instrument.id)?.status, 'no_trade');
    hasTrade = true;
    assert.equal((await engine.poll()).events, 3);
    assert.equal(store.get<{ status?: string }>('marketHealth', instrument.id)?.status, undefined);
  } finally { store.close(); }
});
