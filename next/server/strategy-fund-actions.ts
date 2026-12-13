import { Decimal } from 'decimal.js';
import { dayMs, mainlandTime } from '../shared/mainland-session.ts';
import { usesFundShareBasis, type ChartPriceBasis } from '../shared/chart-price-basis.ts';
import type { Bar, Instrument, StoreLike } from '../shared/contracts.ts';
import { strategyCalendarCovers, strategyGap, type StrategyFundAction, type StrategyFundCoverage } from '../shared/strategy-data.ts';
import { fetchMainlandFundActionPage } from './market.ts';

type Split = Extract<StrategyFundAction, { kind: 'split' }>;
type Dividend = Extract<StrategyFundAction, { kind: 'dividend' }>;
type SplitRow = { reported: string; ratio: string };
type FundRows = { dividends: Dividend[]; splits: SplitRow[]; incomplete: boolean };
const day = (bar: Bar) => bar.sessionDate || bar.time.slice(0, 10);

const issuerDates: Record<string, Array<Split & { reported: string }>> = {
  '512480': [
    { kind:'split', source:'issuer', reported:'2021-03-26', day:'2021-03-26', ratio:'2', suspended:true, sourceUrl:'https://www.sse.com.cn/disclosure/fund/announcement/c/2021-03-17/512480_20210317_1.pdf' },
    { kind:'split', source:'issuer', reported:'2026-07-02', day:'2026-07-03', ratio:'2', sourceUrl:'https://notice.10jqka.com.cn/api/pdf/47db8b358e7de123.pdf' },
  ],
};

export function knownFundSuspensions(code: string | undefined) {
  return code ? new Set((issuerDates[code] ?? []).filter(action=>action.suspended).map(action=>action.day)) : undefined;
}

function isDay(value: string) {
  const time = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

export function parseFundActions(html: string, code: string): FundRows {
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1];
  if (!title?.includes(`(${code})基金分红送配`)) throw new Error('基金分红档案与代码不符');
  const tables = [...html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)].map(match => match[0]);
  const dividends: Dividend[] = [], splits: SplitRow[] = [];
  let incomplete = false;

  function rows(headers: string[], empty: RegExp) {
    const table = tables.find(text => headers.every(header => text.includes(`>${header}</th>`)));
    const body = table && /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(table)?.[1];
    if (!body) { incomplete = true; return []; }
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match =>
      [...match[1].matchAll(/<td\b[^>]*>([^<]*)<\/td>/gi)].map(cell => cell[1].trim()));
    if (rows.length === 1 && rows[0].length === 1 && empty.test(rows[0][0])) return [];
    if (!rows.length) incomplete = true;
    return rows;
  }

  for (const row of rows(['权益登记日','除息日','每10份分红','分红发放日'], /^暂无(?:基金)?分红信息[!！。]?$/)) {
    const [, record, exDate, amount, payDay] = row;
    const value = /^每10份派现金(\d{1,6}(?:\.\d{1,12})?)元$/.exec(amount)?.[1];
    if (row.length !== 5 || !isDay(record) || !isDay(exDate) || !isDay(payDay) || record >= exDate || exDate > payDay || !value || Number(value) <= 0) { incomplete = true; continue; }
    dividends.push({kind:'dividend', day:exDate, payDay, cashPerUnit:new Decimal(value).div(10).toFixed()});
  }
  for (const row of rows(['拆分折算日','拆分类型','拆分折算比例'], /^暂无(?:基金)?(?:拆分|拆分折算|拆分折算或份额折算|折算)信息[!！。]?$/)) {
    const [, reported,, value] = row;
    const numbers = /^(\d{1,6}(?:\.\d{1,12})?)\s*[:：]\s*(\d{1,6}(?:\.\d{1,12})?)$/.exec(value);
    if (row.length !== 4 || !isDay(reported) || !numbers || !Number(numbers[1]) || !Number(numbers[2])) { incomplete = true; continue; }
    const ratio = new Decimal(numbers[2]).div(numbers[1]);
    if (ratio.lt(.001) || ratio.gt(1000)) { incomplete = true; continue; }
    if (!ratio.eq(1)) splits.push({reported,ratio:ratio.toFixed()});
  }
  return {dividends,splits,incomplete};
}

function confirmedOpen(split: SplitRow, bars: Bar[], start: string, end: string): string | undefined {
  // The fund page can label either the registration day or effective day.
  // For dates without an issuer override require a unique matching price break.
  const ratio = Number(split.ratio);
  const target = Date.parse(split.reported);
  const candidates: string[] = [];
  for (let i=1; i<bars.length; i++) {
    const when = day(bars[i]);
    const distance = Date.parse(when) - target;
    if (distance < 0) continue;
    if (distance > 14 * dayMs || when > end) break;
    const before = day(bars[i-1]);
    if (when <= start || before > split.reported || !strategyCalendarCovers('mainland',before,when) || strategyGap('mainland',before,when)) continue;
    const jump = Number(bars[i].open) / Number(bars[i-1].close);
    if ((jump < .85 || jump > 1.15) && jump * ratio >= .85 && jump * ratio <= 1.15) candidates.push(when);
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function fundActionCoverage(code: string, data: FundRows | null, bars: Bar[], end: string): StrategyFundCoverage {
  const sourceUrl = `https://fundf10.eastmoney.com/fhsp_${code}.html`;
  const start = bars[0] ? day(bars[0]) : end;
  const relevant = (date: string) => date > start && date <= end;
  const issuer = issuerDates[code] ?? [];
  const known = issuer.filter(action => relevant(action.day)).map(({reported: _reported, ...action}) => action);
  if (!data) return {status:known.length?'partial':'unavailable',sourceUrl,actions:known};
  let incomplete = data.incomplete;
  const actions: StrategyFundAction[] = [...known];
  const unique = new Map<string, Dividend>();
  const conflicts = new Set<string>();
  for (const dividend of data.dividends) {
    if (!relevant(dividend.day)) continue;
    const previous = unique.get(dividend.day);
    if (previous && (previous.payDay !== dividend.payDay || previous.cashPerUnit !== dividend.cashPerUnit)) {
      incomplete = true;
      conflicts.add(dividend.day);
      continue;
    }
    unique.set(dividend.day, dividend);
  }
  actions.push(...[...unique.values()].filter(action=>!conflicts.has(action.day)));
  for (const split of data.splits) {
    const override = issuer.find(action => action.reported === split.reported || action.day === split.reported);
    if (override) {
      if (relevant(override.day) && override.ratio !== split.ratio) incomplete = true;
      continue;
    }
    if (split.reported > end || Date.parse(start) - Date.parse(split.reported) > 14 * dayMs) continue;
    const effective = confirmedOpen(split,bars,start,end);
    if (!effective) { incomplete = true; continue; }
    const existing = actions.find((action): action is Split => action.kind==='split' && action.day===effective);
    if (existing) {
      if (existing.ratio !== split.ratio) incomplete = true;
      continue;
    }
    actions.push({kind:'split',day:effective,ratio:split.ratio,source:'ohlc'});
  }
  actions.sort((a,b)=>a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind));
  return {status:incomplete?'partial':'available',sourceUrl,actions};
}

export function chartFundPriceBasis(coverage: StrategyFundCoverage, selectedDay: string, today: string, reference?: Bar): ChartPriceBasis {
  if (coverage.status!=='available') return {status:'unavailable'};
  const applied = (asOf:string) => coverage.actions.filter((action): action is Split=>action.kind==='split' && action.day>asOf && action.day<=today);
  const factor = (splits:Split[]) => splits.reduce((value,split)=>value.mul(split.ratio),new Decimal(1));
  const splits = applied(selectedDay);
  const ratio = factor(splits);
  const close = reference && new Decimal(reference.close).div(factor(applied(day(reference)))).toDecimalPlaces(18);
  const comparison = reference && close?.gt(0) ? {comparison:{price:close.toFixed(),kind:'close' as const,observedAt:day(reference)}} : {};
  if (ratio.eq(1)) return {status:'same',...comparison};
  return {status:'adjusted',ratio:ratio.toFixed(),splits:splits.map(({day,ratio})=>({day,ratio})),
    sourceUrl:splits.length===1 ? splits[0].sourceUrl ?? coverage.sourceUrl : coverage.sourceUrl,...comparison};
}

export function createFundActionReader(options: { fetchImpl?: typeof fetch; now: () => Date; store?: StoreLike }) {
  const cached = new Map<string,{marketDay:string; validUntil:number; result:Promise<FundRows|null>}>();
  type Verified = {id:string; checkedAt:number; rows:FundRows};
  const verifiedHours = 6 * 60 * 60_000;
  return async (instrument: Instrument, {reuseVerified = false}: {reuseVerified?:boolean} = {}) => {
    const code = usesFundShareBasis(instrument) ? instrument.priceId.slice(2) : undefined;
    if (!code) return null;
    const now = options.now().getTime();
    const marketDay=mainlandTime(now).date;
    const verified = options.store?.get<Verified>('verifiedFundActions',code);
    const sameDay = verified && verified.checkedAt<=now && mainlandTime(verified.checkedAt).date===marketDay ? verified : undefined;
    if (reuseVerified && sameDay && now-sameDay.checkedAt < verifiedHours) return {code,data:sameDay.rows};
    const saved = cached.get(code);
    if (saved?.marketDay===marketDay && saved.validUntil > now) return {code,data:await saved.result};
    if (sameDay && now-sameDay.checkedAt < 60*60_000) return {code,data:sameDay.rows};
    const read = fetchMainlandFundActionPage(code,options)
      .catch(error => {
        if (error instanceof TypeError || error?.name === 'TimeoutError') return fetchMainlandFundActionPage(code,options);
        throw error;
      })
      .then(html=>parseFundActions(html,code)).catch(()=>null);
    const result = read.then(data=>{
      const checkedAt=options.now().getTime();
      if (data && !data.incomplete) {
        record.validUntil=checkedAt+60*60_000;
        options.store?.put('verifiedFundActions',{id:code,checkedAt,rows:data});
        return data;
      }
      const usable=!data && sameDay && checkedAt-sameDay.checkedAt<verifiedHours && marketDay===mainlandTime(checkedAt).date;
      record.validUntil=checkedAt+(usable?60_000:5_000);
      return usable ? sameDay.rows : data;
    });
    const record = {marketDay,validUntil:now + 60_000,result};
    cached.delete(code);
    cached.set(code,record);
    if (cached.size > 25) cached.delete(cached.keys().next().value!);
    return {code,data:await result};
  };
}
