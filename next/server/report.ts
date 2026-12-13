import { Decimal } from 'decimal.js';
import type { AppSettings, NewsEvent, NewsItem, PositionView, ReportPeriod } from '../shared/contracts.ts';
import { storedArticleMatchesInstrument } from '../shared/news-relevance.ts';
import { reportTime, type ReportAsset, type ReportSnapshot } from '../shared/report.ts';
import { hasOpenHolding } from '../shared/holding.ts';
import { getBoard } from './board.ts';
import type { Store } from './store.ts';

type Baseline = { positions: PositionView[]; at?: string };

function assetSnapshot(position: PositionView, before: PositionView|undefined, hidden: boolean): ReportAsset {
  const quote = position.quote;
  const previous = before?.instrumentId === position.instrumentId ? before.quote : undefined;
  const comparable = quote && previous && quote.currency === previous.currency;
  const newerQuote = comparable && Date.parse(quote.asOf) > Date.parse(previous.asOf);
  const holding = !hasOpenHolding(position) ? null : {
    quantity: position.quantity, profit: position.profit, profitPercent: position.profitPercent,
    marketValue: position.marketValue, ...(position.averageCostKnown===false && {averageCostKnown:false}),
  };
  let comparison: ReportAsset['comparison'] = null;
  if (newerQuote && !holding) {
    const delta = new Decimal(quote.price).minus(previous.price).div(previous.price).mul(100);
    if (delta.isFinite()) comparison = {kind:'price',value:delta.toFixed(2)};
  }
  if (newerQuote && holding?.profit != null && before?.profit != null && before.holdingEnabled !== false
    && before.quantity === position.quantity && before.averageCost === position.averageCost && before.direction === position.direction
    && before.holdingSummary?.carryingCost === position.holdingSummary?.carryingCost) {
    comparison = {kind:'profit',value:new Decimal(holding.profit).minus(before.profit).toFixed(2)};
  }
  return {
    id:position.id, name:position.instrument.name, symbol:position.instrument.symbol, currency:position.instrument.currency, hidden,
    quote:quote ? {price:quote.price,currency:quote.currency,asOf:quote.asOf,quality:quote.quality} : null,
    holding, ...(position.holdingSummary && {realizedProfit:position.holdingSummary.realizedProfit}),
    comparison, carriedQuote:Boolean(comparable && quote.asOf===previous.asOf && quote.price===previous.price),
  };
}

export function makeReportSnapshot(store: Store, settings: AppSettings, positions: PositionView[], baseline: Baseline|undefined,
  period: ReportPeriod, fromDate: string, at: Date, localDate: Intl.DateTimeFormat): ReportSnapshot {
  const weekly = period === 'weekly';
  // Widen the UTC range enough for any time zone, then check the report's local dates.
  const earliest = new Date(at.getTime() - (weekly ? 8 : 2) * 86_400_000).toISOString();
  const latest = at.toISOString();
  const inPeriod = (iso:string) => {
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) && localDate.format(date)>=fromDate && date.getTime()<=at.getTime();
  };
  const { order, hiddenIds } = getBoard(store);
  const byId = new Map(positions.map(position=>[position.id,position]));
  const previousById = new Map(baseline?.positions.map(position=>[position.id,position]));
  const hidden = new Set(hiddenIds);
  const assets = order.flatMap(id=>{
    const position = byId.get(id);
    return position ? [assetSnapshot(position,previousById.get(id),hidden.has(id))] : [];
  });
  const triggers: ReportSnapshot['triggers'] = [];
  let triggerCount = 0;
  const ruleRows = store.db.prepare(`
    SELECT id, json_extract(value,'$.title') AS title, json_extract(value,'$.occurredAt') AS occurredAt
    FROM records WHERE collection='events' AND json_extract(value,'$.kind')='rule'
      AND json_extract(value,'$.occurredAt') BETWEEN ? AND ?
    ORDER BY occurredAt DESC,id DESC
  `).iterate(earliest,latest);
  for (const row of ruleRows) {
    const time = String(row.occurredAt);
    if (!inPeriod(time)) continue;
    triggerCount++;
    if (triggers.length<10) triggers.push({id:String(row.id),title:String(row.title),at:time});
  }

  const news: ReportSnapshot['news'] = settings.news.enabled ? [] : null;
  if (news && positions.length) {
    const watched = new Map(positions.map(position=>[position.instrumentId,position.instrument]));
    const seen = new Set<string>();
    const reports = store.db.prepare(`
      SELECT value,json_extract(value,'$.publishedAt') AS publishedAt
      FROM records WHERE collection='newsItems' AND json_extract(value,'$.eventId') IS NOT NULL
        AND json_extract(value,'$.publishedAt') BETWEEN ? AND ?
      ORDER BY publishedAt DESC,id ASC
    `).iterate(earliest,latest);
    for (const row of reports) {
      const item = JSON.parse(String(row.value)) as NewsItem;
      if (!item.eventId || seen.has(item.eventId) || !item.analysis || !item.publishedAt || !inPeriod(item.publishedAt)) continue;
      if (!item.instrumentIds.some(id=>{
        const instrument=watched.get(id);
        return instrument!==undefined && storedArticleMatchesInstrument(item,instrument);
      }) || !store.get<NewsEvent>('newsEvents',item.eventId)) continue;
      seen.add(item.eventId);
      news.push({id:item.eventId,title:item.analysis.title,summary:item.analysis.summary,publishedAt:item.publishedAt,source:item.source,url:item.url});
      if (news.length===5) break;
    }
  }
  return {version:1,period,timezone:settings.timezone,comparedAt:baseline?.at ?? null,assets,triggers,triggerCount,news};
}

export function formatReportBody(snapshot: ReportSnapshot, periodLabel: string) {
  const time = (value:string, includeDate=true) => reportTime(value,snapshot.timezone,includeDate);
  const weekly = snapshot.period === 'weekly';
  const assets = snapshot.assets.map(asset=>{
    const { quote, holding, comparison } = asset;
    const suffix = comparison
      ? comparison.kind === 'price'
        ? `；较上次报告报价 ${Number(comparison.value)>0 ? '+' : ''}${comparison.value}%`
        : `；较上次报告浮盈亏变化 ${comparison.value} ${asset.currency}`
      : asset.carriedQuote ? '；沿用上次报告报价' : '';
    const valuation = holding
      ? `${holding.marketValue===undefined?holding.quantity:holding.marketValue===null?'市值暂无行情':`市值 ${new Decimal(holding.marketValue).toFixed(2)} ${asset.currency}`}，${holding.averageCostKnown===false?'均价待补':`浮盈亏 ${holding.profit===null ? '暂无行情' : `${new Decimal(holding.profit).toFixed(2)} ${asset.currency}`}`}`
      : quote ? `${quote.price} ${quote.currency}` : '暂无行情';
    const kind = holding ? '' : asset.realizedProfit!==undefined ? '（当前未持有）' : '（仅关注）';
    const realized = asset.realizedProfit===undefined ? '' : `；记账以来已实现 ${new Decimal(asset.realizedProfit).toFixed(2)} ${asset.currency}`;
    return `${asset.name}${kind}：${valuation}${realized}${quote ? `；行情时间 ${time(quote.asOf)}` : ''}${suffix}。${quote?.quality==='stale' ? '沿用最近可用行情。' : ''}`;
  });
  const triggers = snapshot.triggers.map(trigger=>`• ${time(trigger.at,weekly)} ${trigger.title}`);
  if (snapshot.triggerCount>snapshot.triggers.length) triggers.push(`另有 ${snapshot.triggerCount-snapshot.triggers.length} 条，请在提醒记录查看。`);
  const news = snapshot.news?.map(item=>`• ${time(item.publishedAt,weekly)} ${item.title}：${item.summary}`);
  const blocks = [
    `${periodLabel} 持仓观察（${snapshot.timezone}）`,
    snapshot.comparedAt ? `变化对照 ${time(snapshot.comparedAt)} 的报告。` : '',
    assets.join('\n') || '暂无关注或持仓',
    `${weekly ? '本周' : '今日'}规则触发（${snapshot.timezone}）：\n${triggers.join('\n') || '截至生成时暂无规则触发。'}`,
    news && `本期相关新闻：\n${news.join('\n') || '本期暂无已分析新闻。'}`,
    snapshot.assets.some(asset=>asset.holding || asset.realizedProfit!==undefined) ? '金额按原币分别列示；未进行跨币种合并。' : '',
  ];
  return blocks.filter(Boolean).join('\n\n');
}
