import { automaticRuleName } from '../shared/rule-presentation.ts';
import { createHash } from 'node:crypto';
import { Decimal } from 'decimal.js';
import type { Instrument, Position, Rule, StoreLike } from '../shared/contracts.ts';
import { createPosition, decimal, validateRule } from './domain.ts';
import { normalizeIdentifiedInstrument, validateInstrument } from './market.ts';
import { getBoard, saveBoard } from './board.ts';

export interface MigrationIssue { index: number; cardId: string | null; code: string; message: string; }
export interface MigrationReport {
  dryRun: boolean; committed: boolean; imported: number; skipped: number;
  positions: Position[]; instruments: Instrument[]; rules: Rule[];
  warnings: MigrationIssue[]; errors: MigrationIssue[];
  plannedCards: number; newInstruments: number;
}
interface ImportReceipt {
  id: string; fingerprint: string; legacyId: string; instrumentId: string; positionId: string | null;
  ruleIds: string[]; importedAt: string; source: Record<string, unknown>;
}
type ObjectValue = Record<string, unknown>;
const sha = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);
const object = (value: unknown): value is ObjectValue => !!value && typeof value === 'object' && !Array.isArray(value);
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
function problem(message: string, code: string) { return Object.assign(new Error(message), { code }); }
function legacyDecimal(value: unknown, label: string, positive: boolean, signed = false): string {
  if (!['string', 'number'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) throw problem(`${label}缺失或无效`, 'POSITION_INVALID');
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) throw problem(`${label}超出旧 JSON 数值安全精度，请改用精确十进制字符串`, 'PRECISION_UNSAFE');
  let normalized: string;
  try { normalized = new Decimal(value as string | number).toFixed(); }
  catch { throw problem(`${label}不是有效十进制数值`, 'POSITION_INVALID'); }
  return decimal(normalized, label, positive ? { positive: true } : signed ? {} : { nonnegative: true });
}
function tradingViewId(symbol: string, type: string): string | null {
  // Match explicit index aliases: Yahoo and TradingView use different symbols.
  if (type === 'index') {
    const alias = symbol.toUpperCase().split(':').at(-1)!;
    const indices: Record<string, string> = { IXIC: '^IXIC', COMP: '^IXIC', NDX: '^NDX', SPX: '^GSPC', GSPC: '^GSPC', DJI: '^DJI', RUT: '^RUT', VIX: '^VIX' };
    if (indices[alias]) return indices[alias];
  }
  const cn = symbol.match(/^(SSE|SZSE):(\d{6})$/i);
  if (cn) return `${cn[2]}.${cn[1]!.toUpperCase() === 'SSE' ? 'SS' : 'SZ'}`;
  const hk = symbol.match(/^HKEX:(\d{1,5})$/i);
  if (hk) return `${hk[1]!.padStart(4, '0')}.HK`;
  const us = symbol.match(/^(?:NASDAQ|NYSE|AMEX):([A-Z][A-Z0-9.^-]{0,14})$/i);
  if (us) return us[1]!.toUpperCase();
  const crypto = symbol.match(/^(?:BINANCE|OKX|COINBASE|CRYPTO):([A-Z0-9]{2,20})(USDT|USDC|USD|BTC|ETH)$/i);
  if (crypto && type === 'crypto') return `${crypto[1]!.toUpperCase()}-${crypto[2]!.toUpperCase()}`;
  return null;
}
function equalMarketId(left: string, right: string): boolean {
  const normalize = (value: string) => {
    const upper = value.toUpperCase();
    const prefixed = upper.match(/^(SH|SZ)(\d{6})$/);
    if (prefixed) return `${prefixed[2]}.${prefixed[1] === 'SH' ? 'SS' : 'SZ'}`;
    if (/^\d+\.HK$/.test(upper)) return `${parseInt(upper, 10)}.HK`;
    return upper;
  };
  return normalize(left) === normalize(right);
}
function instrumentFromLegacy(card: ObjectValue): Instrument {
  const type = typeof card.type === 'string' ? card.type : 'stock';
  if (!['etf', 'stock', 'crypto', 'index'].includes(type)) throw problem(`暂不支持旧标的类型 ${type}，已保留原卡片`, 'UNSUPPORTED_ASSET');
  let symbol = typeof card.symbol === 'string' ? card.symbol.trim().toUpperCase() : '';
  let ohlcId = typeof card.ohlcId === 'string' ? card.ohlcId.trim() : '';
  const priceId = typeof card.priceId === 'string' ? card.priceId.trim() : '';
  if (ohlcId.includes(':')) ohlcId = tradingViewId(ohlcId, type) ?? ohlcId;
  const sameIndexAlias = type === 'index' && /^\^[A-Z0-9]+$/.test(ohlcId) && symbol.split(':').at(-1) === ohlcId.slice(1);
  const tvId = sameIndexAlias ? ohlcId : tradingViewId(symbol, type);
  if (!ohlcId || ohlcId === 'none') ohlcId = tvId ?? priceId;
  if (tvId && !equalMarketId(tvId, ohlcId)) throw problem('TradingView 代码与行情代码冲突，请先核对旧卡片', 'SYMBOL_CONFLICT');
  if (/^s[hz]\d{6}$/i.test(priceId) && !equalMarketId(priceId, ohlcId)) throw problem('报价代码与 K 线代码冲突，请先核对旧卡片', 'SYMBOL_CONFLICT');
  if (!symbol) {
    const cn = ohlcId.match(/^(\d{6})\.(SS|SZ)$/i);
    if (cn) symbol = `${cn[2]!.toUpperCase() === 'SS' ? 'SSE' : 'SZSE'}:${cn[1]}`;
    else if (/^s[hz]\d{6}$/i.test(ohlcId)) symbol = `${ohlcId.slice(0, 2).toLowerCase() === 'sh' ? 'SSE' : 'SZSE'}:${ohlcId.slice(2)}`;
    else if (/^\d{1,5}\.HK$/i.test(ohlcId)) symbol = `HKEX:${parseInt(ohlcId, 10)}`;
    else if (type === 'crypto' && /^[A-Z0-9]+-[A-Z]+$/i.test(ohlcId)) symbol = `OKX:${ohlcId.replace('-', '').toUpperCase()}`;
    else symbol = ohlcId.toUpperCase();
  }
  const keywords = card.newsKeywords ?? [card.name, symbol];
  if (!Array.isArray(keywords) || keywords.length > 12 || keywords.some(x => typeof x !== 'string' || x.length > 100)) throw problem('旧卡片新闻关键词格式无效', 'KEYWORDS_INVALID');
  return normalizeIdentifiedInstrument({ name: card.name, symbol, type, priceSource: card.priceSource, priceId, ohlcId, newsKeywords: keywords });
}

/**
 * Safe one-way import. amount in the previous application is quantity (the editor
 * divides investmentValue by entryPrice before writing it), never invested cash.
 * This function never deletes records, edits existing positions, migrates secrets,
 * enables imported rules, or creates any event/delivery.
 */
export function importLegacy(store: StoreLike, input: unknown): MigrationReport {
  const dryRun = !object(input) || input.dryRun !== false;
  const report: MigrationReport = { dryRun, committed: false, imported: 0, skipped: 0, positions: [], instruments: [], rules: [], warnings: [], errors: [], plannedCards: 0, newInstruments: 0 };
  const add = (kind: 'warnings' | 'errors', index: number, cardId: string | null, code: string, message: string) => report[kind].push({ index, cardId, code, message });
  if (!object(input) || !Array.isArray(input.cards) || input.cards.length > 500) {
    add('errors', -1, null, 'INPUT_INVALID', '请提供 cards 数组，最多 500 张卡片'); return report;
  }
  try {
    if (JSON.stringify(input.cards).length > 2_000_000) { add('errors', -1, null, 'INPUT_TOO_LARGE', '旧版卡片导入内容超过 2 MB'); return report; }
  } catch { add('errors', -1, null, 'INPUT_INVALID', '旧版卡片必须是可序列化的 JSON'); return report; }
  if (input.dryRun !== undefined && typeof input.dryRun !== 'boolean') { add('errors', -1, null, 'INPUT_INVALID', 'dryRun 必须为布尔值'); return report; }
  const now = new Date();
  const receipts: ImportReceipt[] = [];
  const plannedInstruments = new Map<string, Instrument>();
  const batchIds = new Map<string, string>();

  for (const [index, value] of input.cards.entries()) {
    let cardId: string | null = null;
    try {
      if (!object(value)) throw problem('卡片必须是 JSON 对象', 'CARD_INVALID');
      if ((typeof value.id !== 'string' && typeof value.id !== 'number') || !String(value.id).trim() || String(value.id).length > 200) throw problem('卡片缺少可追踪的旧版 ID，不能安全去重导入', 'LEGACY_ID_REQUIRED');
      cardId = String(value.id);
      const fingerprint = sha(stable(value));
      if (batchIds.has(cardId)) {
        if (batchIds.get(cardId) !== fingerprint) throw problem('本批次同一个旧卡片 ID 出现不同内容', 'DUPLICATE_ID_CONFLICT');
        report.skipped++; add('warnings', index, cardId, 'DUPLICATE_IN_BATCH', '本批次重复卡片已跳过'); continue;
      }
      batchIds.set(cardId, fingerprint);
      const receiptId = `legacy:${sha(cardId)}`;
      const prior = store.get<ImportReceipt>('legacyImports', receiptId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw problem('此旧卡片已导入且源内容发生变化；请在新版手动核对更新，导入不会覆盖已有持仓', 'IMPORT_CONFLICT');
        report.skipped++;
        if (prior.positionId && !store.get('positions', prior.positionId)) add('warnings', index, cardId, 'PREVIOUS_IMPORT_REMOVED', '此卡片曾导入，其持仓后来被删除；重复导入不会自动恢复它');
        continue;
      }
      const instrument = validateInstrument(instrumentFromLegacy(value));
      const existing = store.get<Instrument>('instruments', instrument.id) ?? plannedInstruments.get(instrument.id);
      if (existing) {
        const checked = validateInstrument(existing);
        if (checked.currency !== instrument.currency || checked.type !== instrument.type || checked.market !== instrument.market || checked.priceSource !== instrument.priceSource || checked.priceId !== instrument.priceId) throw problem('同 ID 的已有标的与导入标的属性冲突', 'INSTRUMENT_CONFLICT');
        if (existing.name !== instrument.name) add('warnings', index, cardId, 'EXISTING_INSTRUMENT_REUSED', `复用已有标的“${existing.name}”，未覆盖名称或新闻关键词`);
      }
      const positionInput = value.position;
      if (positionInput !== undefined && !object(positionInput)) throw problem('旧持仓字段必须是对象', 'POSITION_INVALID');
      if (object(positionInput) && positionInput.enabled !== undefined && typeof positionInput.enabled !== 'boolean') throw problem('旧持仓 enabled 必须为布尔值', 'POSITION_INVALID');
      const positionId = `legacy-position:${sha(cardId)}`;
      if (store.get('positions', positionId)) throw problem('目标持仓 ID 已存在且没有匹配导入记录，已拒绝覆盖', 'TARGET_CONFLICT');
      let position: Position;
      if (object(positionInput) && positionInput.enabled === true) {
        if (instrument.priceId === 'hf_XAU' || /=(?:F|X)$/.test(instrument.priceId)) throw problem('连续期货、CFD 或汇率参考报价仅支持关注，不能按现货数量和成本迁移持仓', 'UNSUPPORTED_HOLDING');
        const currency = typeof positionInput.currency === 'string' ? positionInput.currency.toUpperCase().trim() : '';
        if (!currency) throw problem('旧持仓缺少币种，不能根据界面默认值猜测成本币种', 'CURRENCY_REQUIRED');
        if (currency !== instrument.currency) throw problem(`旧成本币种为 ${currency}，新行情币种为 ${instrument.currency}；未进行 1:1 换算，请核对或手动转换后再导入`, 'CURRENCY_MISMATCH');
        if (!['long', 'short'].includes(String(positionInput.direction))) throw problem('旧持仓方向缺失或无效，不能默认为多头', 'DIRECTION_INVALID');
        position = { ...createPosition({
          quantity: legacyDecimal(positionInput.amount, '持仓数量', true),
          averageCost: legacyDecimal(positionInput.entryPrice, '持仓均价', false),
          direction: positionInput.direction,
          thesis: positionInput.thesis ?? value.thesis ?? '',
          account: positionInput.account ?? value.account ?? '旧版导入',
        }, instrument.id, now), id: positionId };
        add('warnings', index, cardId, 'OPENING_POSITION_ONLY', '导入为当前期初持仓；未编造历史成交、买入日期、已实现收益或买入以来的盈利峰值');
        if (position.direction === 'short') add('warnings', index, cardId, 'SHORT_ESTIMATE', '保留空头方向；浮盈亏不包含融资费用、保证金或强平模型');
      } else {
        position = { ...createPosition({ holdingEnabled: false, thesis: value.thesis ?? '', account: value.account ?? '旧版关注' }, instrument.id, now), id: positionId };
        add('warnings', index, cardId, 'WATCHLIST_ONLY', '此卡片导入为关注标的，不代表已持有；数量、成本、市值和盈亏保持未知');
      }

      const plannedRules: Rule[] = [];
      if (value.alert !== undefined && !object(value.alert)) throw problem('旧提醒字段必须是对象', 'ALERT_INVALID');
      const alert = object(value.alert) ? value.alert : {};
      if (alert.conditions !== undefined && (!Array.isArray(alert.conditions) || alert.conditions.length > 100)) throw problem('旧提醒 conditions 必须是最多 100 项的数组', 'ALERT_INVALID');
      const conditions = Array.isArray(alert.conditions) ? alert.conditions : [];
      if (conditions.length) {
        // Legacy used `dailyLimit || 5`, including zero as the five-event default.
        const limit = alert.dailyLimit || 5;
        if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw problem('旧每日提醒上限无效，请核对后再导入', 'ALERT_LIMIT_INVALID');
        position.dailyAlertLimit = limit;
        add('warnings',index,cardId,'DAILY_LIMIT_IMPORTED','每日上限已按资产共享迁移；按新版设置时区计日，失败投递也占额度。旧当日已发次数仅归档，首次启用前请核对，避免迁移当天额外提醒');
      }
      for (const [conditionIndex, conditionValue] of conditions.entries()) {
        if (!object(conditionValue)) throw problem(`第 ${conditionIndex + 1} 条提醒不是有效对象`, 'RULE_INVALID');
        const kind = String(conditionValue.type);
        const mode = conditionValue.triggerMode ?? 'cross';
        if (mode !== 'cross' && mode !== 'once' && mode !== 'step') { add('warnings', index, cardId, 'UNSUPPORTED_TRIGGER', `第 ${conditionIndex + 1} 条提醒使用 ${String(mode)} 模式，未转换为其他触发模式；原配置已归档`); continue; }
        const mapping: Record<string, { metric: Rule['metric']; operator: Rule['operator']; fallback?: number }> = {
          price_above: { metric: 'price', operator: 'above' }, price_below: { metric: 'price', operator: 'below' },
          change_up: { metric: 'changePercent', operator: 'above' }, change_down: { metric: 'changePercent', operator: 'below' },
          volatility: { metric: 'absoluteChangePercent', operator: 'above' },
          rsi_overbought: { metric: 'rsi', operator: 'above', fallback: 70 }, rsi_oversold: { metric: 'rsi', operator: 'below', fallback: 30 },
        };
        const mapped = mapping[kind];
        if (kind === 'vegas_breakout') { add('warnings',index,cardId,'LEGACY_VEGAS_REVIEW','旧 Vegas 检查实际使用实时价格相对 EMA144 的固定±2%，忽略配置阈值；旧定时检查也未传入均线。新版实时 Vegas 使用已收盘日线 EMA144/169 外边界，与旧定义不同。原配置保留归档，请按需要重新创建方向和阈值'); }
        if (!mapped) { add('warnings', index, cardId, 'UNSUPPORTED_RULE', `第 ${conditionIndex + 1} 条提醒 ${kind} 暂不支持等价迁移；原配置已归档，未悄悄改成价格规则`); continue; }
        const rawThreshold = mapped.fallback !== undefined && !conditionValue.value ? mapped.fallback : conditionValue.value;
        const parsedThreshold = legacyDecimal(rawThreshold, '提醒阈值', mapped.metric === 'price', mapped.metric === 'changePercent');
        const threshold = kind === 'change_down' ? new Decimal(parsedThreshold).abs().negated().toFixed() : parsedThreshold;
        if (mapped.metric === 'rsi' && new Decimal(threshold).gt(100)) throw problem('RSI 阈值不能超过 100', 'RULE_INVALID');
        let stepSize: string | undefined;
        if (mode === 'step') {
          if (mapped.metric !== 'price') {add('warnings',index,cardId,'UNSUPPORTED_TRIGGER','非价格分步条件仅归档，未转换指标');continue;}
          const rawStep = conditionValue.stepSize || Math.round(Number(threshold) * 0.01);
          try {stepSize=legacyDecimal(rawStep,'价格步长',true);} catch {add('warnings',index,cardId,'INVALID_STEP','旧分步步长为零或无效，已归档；请明确设置正数步长后重新创建');continue;}
          add('warnings',index,cardId,'STEP_BASELINE_RESET','分步金额已迁移；旧触发价仅归档，新版首次检查建立基线，不立即补发');
        }
        const ruleId = `legacy-rule:${sha(`${cardId}:${conditionIndex}`)}`;
        if (mapped.metric === 'changePercent' || mapped.metric === 'absoluteChangePercent') add('warnings', index, cardId, 'CHANGE_BASIS', '涨跌幅条件已转换：虚拟币使用行情源滚动24小时，其余市场使用上一交易日收盘基准；旧“剧烈波动”取涨跌幅绝对值，不是ATR。日线回放不支持这些条件');
        if (mode === 'cross' && mapped.metric !== 'price') add('warnings', index, cardId, 'CROSS_BEHAVIOR_FIXED', '旧版穿越分支只处理价格条件，其他指标可能从未触发；新版按所选指标重新进入阈值范围触发。首次只建立基线，导入后保持停用，请核对后启用');
        if (store.get('rules', ruleId)) throw problem('目标规则 ID 已存在，已拒绝覆盖', 'TARGET_CONFLICT');
        plannedRules.push({ ...validateRule({ positionId: position.id, name: automaticRuleName({ ...mapped, threshold }, instrument.name, instrument.currency), nameMode: 'auto', ...mapped, threshold, mode, ...(stepSize ? {stepSize} : {}),
          initialTrigger: false, cooldownMinutes: alert.cooldownMinutes ?? 240, enabled: false, channelIds: [] }), id: ruleId, createdAt: now.toISOString() });
        if (conditionValue.hasTriggered) add('warnings', index, cardId, 'CONSUMED_RULE', `第 ${conditionIndex + 1} 条提醒在旧版已触发；新版保持停用，重新启用前请确认是否需要重新观察`);
      }
      if (conditions.length) add('warnings', index, cardId, 'RULES_DISABLED', '导入提醒全部停用且未绑定渠道；旧触发状态、每日已发计数和收件配置只归档，启用前需核对并选择新版渠道');
      if (value.visible === false) add('warnings', index, cardId, 'HIDDEN_VIEW', '旧卡片为隐藏状态，展示偏好已归档；隐藏与后台监控在新版分开管理');

      if (!existing) plannedInstruments.set(instrument.id, instrument);
      if (!report.instruments.some(x => x.id === instrument.id)) report.instruments.push(existing ?? instrument);
      if (position) report.positions.push(position);
      report.rules.push(...plannedRules);
      receipts.push({ id: receiptId, fingerprint, legacyId: cardId, instrumentId: instrument.id, positionId: position?.id ?? null, ruleIds: plannedRules.map(x => x.id), importedAt: now.toISOString(), source: value });
    } catch (e) {
      add('errors', index, cardId, (e as { code?: string }).code ?? 'ROW_INVALID', e instanceof Error ? e.message : '导入行校验失败');
    }
  }
  report.plannedCards = receipts.length;
  report.newInstruments = plannedInstruments.size;
  if (dryRun || report.errors.length) return report;
  try {
    store.transaction(() => {
      const board = getBoard(store);
      // Re-check inside the write transaction; a concurrent import cannot overwrite.
      for (const receipt of receipts) if (store.get('legacyImports', receipt.id)) throw problem('导入期间数据发生变化，请重新预览', 'IMPORT_RACE');
      for (const instrument of plannedInstruments.values()) if (store.get('instruments', instrument.id)) throw problem('导入期间标的发生变化，请重新预览', 'IMPORT_RACE');
      for (const position of report.positions) if (store.get('positions', position.id)) throw problem('导入期间持仓发生变化，请重新预览', 'IMPORT_RACE');
      for (const rule of report.rules) if (store.get('rules', rule.id)) throw problem('导入期间规则发生变化，请重新预览', 'IMPORT_RACE');
      for (const instrument of plannedInstruments.values()) store.put('instruments', instrument);
      for (const position of report.positions) store.put('positions', position);
      for (const rule of report.rules) store.put('rules', rule);
      for (const receipt of receipts) store.put('legacyImports', receipt);
      if (report.positions.length) {
        const ordered = [...receipts].sort((a,b)=>Number(a.source.order??0)-Number(b.source.order??0));
        saveBoard(store,{version:board.version,order:[...board.order,...ordered.map(r=>r.positionId!)],hiddenIds:[...board.hiddenIds,...ordered.filter(r=>r.source.visible===false).map(r=>r.positionId!)]});
      }
    });
    report.committed = true;
    report.imported = receipts.length;
  } catch (e) {
    add('errors', -1, null, (e as { code?: string }).code ?? 'COMMIT_FAILED', e instanceof Error ? e.message : '导入事务失败，已回滚');
  }
  return report;
}
