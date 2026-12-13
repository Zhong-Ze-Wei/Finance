import type { EventRecord, Quote, ReportPeriod } from './contracts.ts';

export interface ReportAsset {
  id: string;
  name: string;
  symbol: string;
  currency: string;
  hidden: boolean;
  quote: Pick<Quote,'price'|'currency'|'asOf'|'quality'> | null;
  holding: {quantity:string; profit:string|null; profitPercent:string|null; marketValue?:string|null; averageCostKnown?:boolean} | null;
  realizedProfit?: string;
  comparison: {kind:'price'|'profit'; value:string} | null;
  carriedQuote: boolean;
}

export interface ReportSnapshot {
  version: 1;
  period: ReportPeriod;
  timezone: string;
  comparedAt: string | null;
  assets: ReportAsset[];
  triggers: Array<{id:string; title:string; at:string}>;
  triggerCount: number;
  news: Array<{id:string; title:string; summary:string; publishedAt:string; source:string; url:string}> | null;
}

export interface ReportDraft extends Pick<EventRecord,'title'|'body'|'occurredAt'|'channelIds'> {
  snapshot?: ReportSnapshot;
}

export function reportTime(value:string, timezone:string, includeDate=true) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN',{
    timeZone:timezone, ...(includeDate ? {month:'2-digit',day:'2-digit'} as const : {}),
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }).format(date);
}
