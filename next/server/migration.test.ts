import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.ts';
import { importLegacy } from './migration.ts';
import { getBoard } from './board.ts';
import type { Instrument, Position, Rule } from '../shared/contracts.ts';

function card(overrides: Record<string, unknown> = {}) {
  return { id: 'etf_old', name: '沪深300ETF', symbol: 'SSE:510300', priceSource: 'yahoo', priceId: '510300.SS', ohlcSource: 'yahoo', ohlcId: '510300.SS', type: 'etf', category: 'A股', newsKeywords: ['沪深300ETF', '510300'], visible: true, order: 1,
    position: { enabled: true, direction: 'long', amount: 1000, entryPrice: 3.01, currency: 'CNY' },
    alert: { enabled: true, cooldownMinutes: 120, dailyLimit: 5, conditions: [{ id: 'above', type: 'price_above', value: 4, triggerMode: 'cross' }] }, ...overrides };
}
function withStore(fn: (store: Store) => void) {
  const store = new Store();
  try { fn(store); } finally { store.close(); }
}

test('legacy dry-run is default and shows exact amount-as-quantity mapping without writes', () => withStore(store => {
  const r = importLegacy(store, { cards: [card()] });
  assert.equal(r.dryRun, true);
  assert.equal(r.committed, false);
  assert.equal(r.errors.length, 0);
  assert.equal(r.positions[0]?.quantity, '1000');
  assert.equal(r.positions[0]?.averageCost, '3.01');
  assert.equal(r.positions[0]?.instrumentId, 'cn:sh510300');
  assert.equal(r.instruments[0]?.priceSource, 'sina');
  assert.equal(r.instruments[0]?.currency, 'CNY');
  assert.equal(r.rules[0]?.threshold, '4');
  assert.equal(r.rules[0]?.enabled, false);
  assert.deepEqual(r.rules[0]?.channelIds, []);
  assert.equal(store.list('positions').length, 0);
  assert.equal(store.list('legacyImports').length, 0);
}));

test('committed import persists opening holdings and disabled rules but no events or deliveries', () => withStore(store => {
  const r = importLegacy(store, { cards: [card({ visible: false, thesis: '长期观察指数' })], dryRun: false });
  assert.equal(r.committed, true);
  assert.equal(r.imported, 1);
  assert.equal(store.list('positions').length, 1);
  assert.equal(store.list('rules').length, 1);
  assert.equal(store.list('channels').length, 0);
  assert.equal(store.list('events').length, 0);
  assert.equal(store.list('deliveries').length, 0);
  assert.equal(store.list<Position>('positions')[0]?.thesis, '长期观察指数');
  assert.ok(r.warnings.some(x => x.code === 'OPENING_POSITION_ONLY'));
  assert.ok(r.warnings.some(x => x.code === 'HIDDEN_VIEW'));
}));

test('same source is idempotent and does not overwrite subsequent edits or resurrect deleted holdings', () => withStore(store => {
  const input = { cards: [card()], dryRun: false };
  importLegacy(store, input);
  const saved = store.list<Position>('positions')[0]!;
  store.put('positions', { ...saved, quantity: '1200', version: 2 });
  const again = importLegacy(store, input);
  assert.equal(again.imported, 0);
  assert.equal(again.skipped, 1);
  assert.equal(store.list<Position>('positions')[0]?.quantity, '1200');
  store.remove('positions', saved.id);
  const afterDelete = importLegacy(store, input);
  assert.equal(afterDelete.skipped, 1);
  assert.equal(store.list('positions').length, 0);
  assert.ok(afterDelete.warnings.some(x => x.code === 'PREVIOUS_IMPORT_REMOVED'));
}));

test('a changed source fingerprint is an explicit conflict and never changes existing data', () => withStore(store => {
  importLegacy(store, { cards: [card()], dryRun: false });
  const before = store.list<Position>('positions');
  const changed = card({ position: { enabled: true, direction: 'long', amount: 2000, entryPrice: 3.01, currency: 'CNY' } });
  const r = importLegacy(store, { cards: [changed], dryRun: false });
  assert.equal(r.committed, false);
  assert.equal(r.imported, 0);
  assert.equal(r.errors[0]?.code, 'IMPORT_CONFLICT');
  assert.deepEqual(store.list('positions'), before);
}));

test('one invalid row prevents every write in a batch and identifies the bad card', () => withStore(store => {
  const invalid = card({ id: 'bad_currency', position: { enabled: true, amount: 1, entryPrice: 3, direction: 'long', currency: 'USD' } });
  const r = importLegacy(store, { cards: [card(), invalid], dryRun: false });
  assert.equal(r.committed, false);
  assert.equal(r.errors[0]?.index, 1);
  assert.equal(r.errors[0]?.cardId, 'bad_currency');
  assert.equal(r.errors[0]?.code, 'CURRENCY_MISMATCH');
  assert.equal(store.list('positions').length, 0);
  assert.equal(store.list('instruments').length, 0);
  assert.equal(store.list('legacyImports').length, 0);
}));

test('legacy USD crypto cannot silently become USDT cost; explicitly USDT positions preserve decimals', () => withStore(store => {
  const crypto = card({ id: 'btc_old', name: 'BTC', symbol: 'BINANCE:BTCUSDT', type: 'crypto', priceSource: 'coingecko', priceId: 'bitcoin', ohlcId: 'BTC-USDT', newsKeywords: ['BTC', 'Bitcoin'], position: { enabled: true, direction: 'long', amount: 1e-8, entryPrice: 50000, currency: 'USD' } });
  const failed = importLegacy(store, { cards: [crypto], dryRun: false });
  assert.equal(failed.errors[0]?.code, 'CURRENCY_MISMATCH');
  const exact = { ...crypto, position: { ...crypto.position, currency: 'USDT' } };
  const ok = importLegacy(store, { cards: [exact], dryRun: false });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.positions[0]?.quantity, '0.00000001');
  assert.equal(ok.positions[0]?.averageCost, '50000');
  assert.equal(ok.instruments[0]?.priceId, 'BTC-USDT');
}));

test('short positions and zero cost retain meaning while missing direction or unsafe values are rejected', () => withStore(store => {
  const short = card({ position: { enabled: true, direction: 'short', amount: '10.5', entryPrice: '0', currency: 'CNY' } });
  const r = importLegacy(store, { cards: [short] });
  assert.equal(r.positions[0]?.direction, 'short');
  assert.equal(r.positions[0]?.averageCost, '0');
  assert.ok(r.warnings.some(x => x.code === 'SHORT_ESTIMATE'));
  const missing = importLegacy(store, { cards: [card({ position: { enabled: true, amount: 1, entryPrice: 3, currency: 'CNY' } })] });
  assert.equal(missing.errors[0]?.code, 'DIRECTION_INVALID');
  const unsafe = importLegacy(store, { cards: [card({ position: { enabled: true, direction: 'long', amount: Number.MAX_SAFE_INTEGER + 1, entryPrice: 3, currency: 'CNY' } })] });
  assert.equal(unsafe.errors[0]?.code, 'PRECISION_UNSAFE');
}));

test('price step migrates explicitly while unsupported alert types remain archived', () => withStore(store => {
  const r = importLegacy(store, { cards: [card({ alert: { cooldownMinutes: 0, conditions: [
    { type: 'price_below', value: 2, triggerMode: 'step', stepSize: 0.1 },
    { type: 'volatility', value: 5, triggerMode: 'cross' },
    { type: 'vegas_breakout', value: 1, triggerMode: 'once' },
    { type: 'rsi_overbought', value: 0, triggerMode: 'once', hasTriggered: true },
  ] } })], dryRun: false });
  assert.equal(r.errors.length, 0);
  assert.equal(r.rules.length, 3);
  assert.equal(r.rules[0]?.mode, 'step');
  assert.equal(r.rules[0]?.stepSize, '0.1');
  assert.equal(r.positions[0]?.dailyAlertLimit,5);
  assert.equal(r.rules[1]?.metric, 'absoluteChangePercent');
  assert.equal(r.rules[1]?.threshold, '5');
  assert.ok(r.warnings.some(x=>x.code==='CROSS_BEHAVIOR_FIXED'));
  r.rules.splice(0,2);
  assert.equal(r.rules[0]?.metric, 'rsi');
  assert.equal(r.rules[0]?.threshold, '70');
  assert.equal(r.rules[0]?.cooldownMinutes, 0);
  assert.equal(r.rules[0]?.enabled, false);
  assert.equal(r.rules[0]?.initialTrigger, false);
  assert.ok(r.warnings.some(x => x.code === 'STEP_BASELINE_RESET'));
  assert.equal(r.warnings.filter(x => x.code === 'UNSUPPORTED_RULE').length, 1);
  assert.ok(r.warnings.some(x=>x.code==='LEGACY_VEGAS_REVIEW'));
  const receipt = store.list<{ source: { alert: { conditions: unknown[] } } }>('legacyImports')[0];
  assert.equal(receipt?.source.alert.conditions.length, 4);
}));

test('legacy change rules preserve signed semantics, archive source and never overwrite edited imports',()=>withStore(store=>{
 const source=card({position:{enabled:false},alert:{conditions:[
  {type:'change_up',value:'2.500',triggerMode:'cross'},
  {type:'change_down',value:'-5.25',triggerMode:'once'},
  {type:'volatility',value:'7',triggerMode:'once'},
  {type:'change_up',value:'3',triggerMode:'step',stepSize:'1'},
 ]}});
 const result=importLegacy(store,{cards:[source],dryRun:false});
 assert.equal(result.errors.length,0);
 assert.deepEqual(result.rules.map(r=>[r.metric,r.operator,r.threshold]),[['changePercent','above','2.5'],['changePercent','below','-5.25'],['absoluteChangePercent','above','7']]);
 assert.ok(result.rules.every(r=>!r.enabled&&!r.initialTrigger&&r.channelIds.length===0));
 assert.equal(result.warnings.filter(w=>w.code==='CHANGE_BASIS').length,3);
 assert.equal(result.warnings.filter(w=>w.code==='CROSS_BEHAVIOR_FIXED').length,1);
 assert.ok(result.warnings.some(w=>w.code==='UNSUPPORTED_TRIGGER'));
 const receipt=store.list<{source:unknown}>('legacyImports')[0];assert.deepEqual(receipt.source,source);
 const edited={...result.rules[0],threshold:'8',enabled:true};store.put('rules',edited);
 assert.equal(importLegacy(store,{cards:[source],dryRun:false}).skipped,1);
 assert.deepEqual(store.get('rules',edited.id),edited);
 assert.equal(store.list('events').length,0);assert.equal(store.list('deliveries').length,0);
}));

test('watchlist card stays visible as explicitly unheld and retains disabled price rules', () => withStore(store => {
  const r = importLegacy(store, { cards: [card({ position: { enabled: false, amount: 0, entryPrice: 0, direction: 'long', currency: 'USD' } })], dryRun: false });
  assert.equal(r.imported, 1);
  assert.equal(store.list('positions').length, 1);
  assert.equal(store.list<Position>('positions')[0]?.holdingEnabled, false);
  assert.equal(store.list('instruments').length, 1);
  assert.equal(store.list('rules').length, 1);
  assert.equal(store.list<Rule>('rules')[0]?.enabled, false);
  assert.ok(r.warnings.some(x => x.code === 'WATCHLIST_ONLY'));
}));
test('legacy import preserves order and hidden state without rearranging existing cards', () => withStore(store => {
  const original=importLegacy(store,{cards:[card({id:'existing'})],dryRun:false}).positions[0];
  const result=importLegacy(store,{cards:[card({id:'last',order:9,visible:false,position:{enabled:false}}),card({id:'first',order:1,position:{enabled:false}})],dryRun:false});
  assert.equal(result.committed,true);
  const board=getBoard(store); assert.deepEqual(board.order,[original.id,result.positions[1].id,result.positions[0].id]); assert.deepEqual(board.hiddenIds,[result.positions[0].id]);
}));

test('same instrument in two legacy cards creates distinct holdings and only one instrument', () => withStore(store => {
  const r = importLegacy(store, { cards: [card(), card({ id: 'second_account', account: '第二账户' })], dryRun: false });
  assert.equal(r.imported, 2);
  assert.equal(r.instruments.length, 1);
  assert.equal(r.positions.length, 2);
  assert.notEqual(r.positions[0]?.id, r.positions[1]?.id);
  assert.equal(store.list('instruments').length, 1);
}));

test('existing instrument is reused without overwriting user name or keywords', () => withStore(store => {
  const preview = importLegacy(store, { cards: [card()] });
  const original: Instrument = { ...preview.instruments[0]!, name: '我自己的 ETF 名称', newsKeywords: ['用户自定关键词'] };
  store.put('instruments', original);
  const r = importLegacy(store, { cards: [card()], dryRun: false });
  assert.equal(r.errors.length, 0);
  assert.equal(r.newInstruments, 0);
  assert.deepEqual(store.get('instruments', original.id), original);
}));

test('conflicting symbol/data source mappings and duplicate source IDs fail before commit', () => withStore(store => {
  const mismatch = importLegacy(store, { cards: [card({ symbol: 'SZSE:159915' })], dryRun: false });
  assert.equal(mismatch.errors[0]?.code, 'SYMBOL_CONFLICT');
  const duplicate = importLegacy(store, { cards: [card(), card({ name: '不同内容' })], dryRun: false });
  assert.equal(duplicate.errors[0]?.code, 'DUPLICATE_ID_CONFLICT');
  assert.equal(store.list('positions').length, 0);
  const exactDuplicate = importLegacy(store, { cards: [card(), card()], dryRun: false });
  assert.equal(exactDuplicate.imported, 1);
  assert.equal(exactDuplicate.skipped, 1);
}));

test('old default TradingView-only stock and padded Hong Kong code normalize without guessing currencies', () => withStore(store => {
  const apple = card({ id: 'apple_default', name: 'Apple', symbol: 'NASDAQ:AAPL', priceSource: 'none', priceId: 'apple', ohlcSource: 'tv', ohlcId: 'NASDAQ:AAPL', type: 'stock', position: { enabled: true, direction: 'long', amount: 5, entryPrice: 150, currency: 'USD' } });
  const hk = card({ id: 'hk', name: '腾讯', symbol: 'HKEX:700', priceId: '0700.HK', ohlcId: '0700.HK', type: 'stock', position: { enabled: true, direction: 'long', amount: 100, entryPrice: 300, currency: 'HKD' } });
  const r = importLegacy(store, { cards: [apple, hk] });
  assert.equal(r.errors.length, 0);
  assert.equal(r.instruments[0]?.priceId, 'AAPL');
  assert.equal(r.instruments[1]?.currency, 'HKD');
}));
test('legacy index aliases and global quotation codes are preserved as watch-only', () => withStore(store => {
  const watch = {enabled:false};
  const cards = [
    card({id:'nasdaq',symbol:'NASDAQ:COMP',priceId:'^IXIC',ohlcId:'^IXIC',type:'index',position:watch}),
    card({id:'sector',symbol:'NASDAQ:SOX',priceId:'^SOX',ohlcId:'^SOX',type:'index',position:watch}),
    card({id:'gold-spot',symbol:'OANDA:XAUUSD',priceId:'XAUUSD=X',ohlcId:'XAUUSD=X',type:'index',position:watch}),
    card({id:'gold-future',symbol:'COMEX:GC1!',priceId:'GC=F',ohlcId:'GC=F',type:'index',position:watch}),
  ];
  const result = importLegacy(store,{cards,dryRun:false});
  assert.equal(result.errors.length,0); assert.equal(result.positions.length,4); assert.ok(result.positions.every(p=>p.holdingEnabled===false));
  assert.deepEqual(result.instruments.map(i=>i.priceId),['^IXIC','^SOX','hf_XAU','GC=F']);
  assert.match(result.instruments[2].verificationNote!,/CFD/);
  const future = {...cards[3],id:'held-future',position:{enabled:true,amount:1,entryPrice:100,currency:'USD',direction:'long'}};
  assert.equal(importLegacy(store,{cards:[future]}).errors[0]?.code,'UNSUPPORTED_HOLDING');
}));

test('bad root input, ambiguous IDs and nonboolean dryRun are rejected', () => withStore(store => {
  assert.equal(importLegacy(store, { cards: Array(501).fill(card()) }).errors[0]?.code, 'INPUT_INVALID');
  assert.equal(importLegacy(store, { cards: [card()], dryRun: 'false' }).errors[0]?.code, 'INPUT_INVALID');
  assert.equal(importLegacy(store, { cards: [card({ id: '' })] }).errors[0]?.code, 'LEGACY_ID_REQUIRED');
  assert.equal(importLegacy(store, { cards: [card({ position: 'bad' })] }).errors[0]?.code, 'POSITION_INVALID');
  assert.equal(store.list('positions').length, 0);
}));

test('database failure rolls back entire import', () => withStore(store => {
  const put = store.put.bind(store);
  store.put = function <T extends { id: string }>(collection: string, item: T): T {
    if (collection === 'rules') throw new Error('simulated disk failure');
    return put(collection, item);
  };
  const r = importLegacy(store, { cards: [card()], dryRun: false });
  assert.equal(r.committed, false);
  assert.equal(r.errors[0]?.code, 'COMMIT_FAILED');
  assert.equal(store.list('instruments').length, 0);
  assert.equal(store.list('positions').length, 0);
  assert.equal(store.list('legacyImports').length, 0);
}));

test('legacy zero/default caps retain five, invalid steps stay archived and repeated imports do not overwrite edits',()=>withStore(store=>{
 const source=card({alert:{dailyLimit:0,conditions:[{type:'price_below',value:0.8,triggerMode:'step'}]}});
 const first=importLegacy(store,{cards:[source],dryRun:false});assert.equal(first.positions[0].dailyAlertLimit,5);assert.equal(first.rules.length,0);assert.ok(first.warnings.some(w=>w.code==='INVALID_STEP'));
 store.put('positions',{...first.positions[0],dailyAlertLimit:2});
 const repeat=importLegacy(store,{cards:[source],dryRun:false});assert.equal(repeat.skipped,1);assert.equal(store.get<Position>('positions',first.positions[0].id)?.dailyAlertLimit,2);
 const invalid=importLegacy(store,{cards:[card({id:'bad-limit',alert:{dailyLimit:-1,conditions:[{type:'price_above',value:3}]}})],dryRun:false});assert.equal(invalid.committed,false);assert.ok(invalid.errors.some(e=>e.code==='ALERT_LIMIT_INVALID'));
}));
