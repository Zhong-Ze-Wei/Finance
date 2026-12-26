import type { PriceLevelOrigin } from './price-levels.ts';
import type { AccountViewer } from './accounts.ts';

export type Market = 'cn' | 'crypto' | 'us' | 'hk';
export interface Instrument {
  id: string; name: string; symbol: string; market: Market; type: 'etf' | 'crypto' | 'stock' | 'index';
  currency: string; priceSource: 'sina' | 'okx' | 'yahoo' | 'demo'; priceId: string;
  ohlcId?: string; newsKeywords: string[]; verified?: boolean; verificationNote?: string;
}
export type AssetSearchCandidate = Instrument & { matchReason?: string; quote?: Quote };
export interface AssetSearchResult { candidates: AssetSearchCandidate[]; method: 'ai' | 'catalogue'; note?: string; }
export interface Quote { instrumentId: string; price: string; currency: string; asOf: string; receivedAt: string; source: string; changePercent?: string; quality: 'fresh' | 'stale' | 'demo'; }
export interface Bar { time: string; sessionDate?: string; open: string; high: string; low: string; close: string; volume?: string; }
export interface AssetTrend { values: string[]; from: string; to: string; }
export interface HoldingTrade {
  id: string; side: 'buy' | 'sell'; executedAt: string; price: string; fee: string;
  inputMode: 'amount' | 'quantity'; input: string;
}
export interface HoldingLedger {
  id: string;
  opening: { quantity: string; averageCost: string; carryingCost?: string } | null;
  trades: HoldingTrade[];
}
export interface HoldingSummary { carryingCost: string; realizedProfit: string; tradeCount: number; }
export interface Position { id: string; instrumentId: string; holdingEnabled?: boolean; dailyAlertLimit?: number; quantity: string; averageCost: string; averageCostKnown?: boolean; manualTotalCost?: string; direction: 'long' | 'short'; thesis: string; account: string; version: number; createdAt: string; updatedAt: string; holdingSummary?: HoldingSummary; }
export interface HoldingLedgerView { position: Position; ledger: HoldingLedger; }
export interface PositionView extends Position { instrument: Instrument; quote: Quote | null; marketValue: string | null; costValue: string | null; profit: string | null; profitPercent: string | null; }
export type Metric = 'price' | 'profit' | 'profitPercent' | 'drawdownPercent' | 'profitDrawdownPercent' | 'rsi' | 'maDeviation' | 'ma50Deviation' | 'ma200Deviation' | 'ema12Deviation' | 'ema144Deviation' | 'atrPercent' | 'changePercent' | 'absoluteChangePercent' | 'vegasDeviation';
export interface Rule { id: string; positionId: string; name: string; nameMode?: 'auto' | 'custom'; metric: Metric; operator: 'above' | 'below'; threshold: string; mode: 'cross' | 'once' | 'step'; stepSize?: string; initialTrigger: boolean; cooldownMinutes: number; enabled: boolean; channelIds: string[]; version: number; createdAt: string; priceLevel?: PriceLevelOrigin; }
export interface RuleEvaluationReceipt {
  at: string;
  outcome: 'outside' | 'initial_inside' | 'waiting_reset' | 'step_pending' | 'cooldown' | 'completed' | 'triggered';
  cooldownUntil?: string;
}
export interface RuleState { id: string; ruleVersion: number; positionVersion: number; observationKey?: string; conditionKey?: string; stepAnchor?: string | null; previousValue: string | null; previousMatched: boolean | null; lastObservedAt: string | null; lastTriggeredAt: string | null; peakPrice: string | null; peakProfit: string | null; fired: boolean; sequence: number; evaluation?: RuleEvaluationReceipt; }
export interface EventRecord { id: string; kind: 'rule' | 'index' | 'movement' | 'external' | 'test' | 'report'; title: string; body: string; occurredAt: string; ruleId?: string; positionId?: string; evidence: Record<string, unknown>; channelIds: string[]; }
export interface Delivery { id: string; eventId: string; channelId: string; status: 'pending' | 'sending' | 'accepted' | 'preview' | 'failed' | 'unknown'; attempts: number; nextAttemptAt: string; lastError?: string; acceptedAt?: string; messageId?: string; preview?: string; leaseUntil?: string; retryChannelVersion?: number; pushVersion?: number; retryMovementVersion?: number; }
export interface ChannelTestRecord { event: EventRecord; delivery?: Pick<Delivery, 'id' | 'status' | 'attempts' | 'lastError'>; }
export interface EmailConnectionCheck {
  status: 'verified' | 'private_key_missing' | 'rejected' | 'limited' | 'unavailable';
  checkedAt: string;
  matchingSuccessfulSend?: boolean;
}
export interface SmtpConnectionCheck {
  status: 'verified' | 'auth_rejected' | 'tls_failed' | 'unavailable';
}
export type DeliverySummary = Pick<Delivery, 'id' | 'eventId' | 'channelId' | 'status'> & { lastAttemptAt?: string; failureHttpStatus?: string };
export interface EventView { id: string; read: boolean; archived: boolean; version: number; updatedAt: string | null; }
export interface EventPage { events: EventRecord[]; deliveries: DeliverySummary[]; nextCursor: string | null; views?: EventView[]; }
export interface Channel { deliveryIssues?: number; activeDeliveryIssues?: number; id: string; name: string; kind: import('./channels.ts').ChannelKind; enabled: boolean; config: Record<string, unknown>; version: number; }
export interface AiSettings { enabled: boolean; protocol: 'openai' | 'anthropic'; baseUrl: string; apiKey: string; model: string; timeoutMs: number; dailyLimit: number; officialOnly?: boolean; apiKeyConfigured?: boolean; credentialSource?: 'server' | 'settings'; }
export interface NewsSettings { enabled: boolean; autoAnalyze: boolean; intervalMinutes: number; maxItems: number; doubleScore: boolean; feeds: Array<{ id: string; name: string; url: string; tier: 'official' | 'media'; keywords: string[] }>; }
export type ReportPeriod = 'daily' | 'weekly';
export interface AppSettings { pollSeconds: number; staleAfterMinutes: number; demoMode: boolean; ai: AiSettings; news: NewsSettings; reportHour: number; reportEnabled: boolean; reportFrequency?: ReportPeriod; reportChannelIds: string[]; timezone: string; }
export interface NewsSource { url: string; source: string; }
export interface NewsItem extends NewsSource { id: string; title: string; content: string; tier: 'official' | 'media'; publishedAt: string | null; receivedAt: string; instrumentIds: string[]; topicIds?:string[]; status: 'pending' | 'analyzed' | 'skipped' | 'failed'; otherSources?: NewsSource[]; eventId?: string; analysis?: { title: string; summary: string; relevance: number; importance: number; sentiment: 'bullish' | 'bearish' | 'neutral'; intensity: number; reason: string; facts: string[]; score2?: number; promptVersion: string; model: string }; error?: string; }
export interface NewsEvent { id: string; title: string; summary: string; itemIds: string[]; instrumentIds: string[]; topicIds?:string[]; firstSeenAt: string; updatedAt: string; }
export interface Board { version: number; order: string[]; hiddenIds: string[]; }
export interface AlertBudget { limit: number; used: number; exhausted: boolean; timezone: string; }
export interface MovementPreferences { version:number; threshold:number; fundChannels?: {id:string;version:number}[] }
export interface Dashboard { portfolioRevision?:string; hasFundTrades?:boolean; indexPlans?:import('./index-plans.ts').IndexPlan[]; movement?:MovementPreferences; fundHoldings?:import('./fund.ts').FundView[]; previewDay?:string; uiObservation?:boolean; viewer?:AccountViewer; recentEventIds?: string[]; recordsRevision?: string; alertBudgets?: Record<string, AlertBudget>; positions: PositionView[]; instruments: Instrument[]; rules: Rule[]; ruleStates?: RuleState[]; events: EventRecord[]; deliveries: Delivery[]; deliveryIssueCount?: number; activeDeliveryIssueCount?: number; channels: Channel[]; channelTests?: Record<string, ChannelTestRecord>; settings: AppSettings; board: Board; health: Record<string, unknown>; trends?: Record<string, AssetTrend>; }
export interface AiClient { complete: (input: { system: string; prompt: string; purpose: string; json?: boolean; maxTokens?: number; reasoning?: 'off'; webSearch?: boolean }, onText?: (text: string) => void) => Promise<{ content: string; model: string; cached?: boolean; sources?: Array<{ title: string; url: string }>; searchCalls?: number }>; }
export interface ListOptions { limit?: number; newestFirst?: boolean; statuses?: string[]; dueBefore?: string; eventId?: string; kind?: string; instrumentId?: string; topicIds?:string[]; }
export interface StoreLike { get<T>(collection: string, id: string): T | undefined; list<T>(collection: string, options?: ListOptions): T[]; put<T extends { id: string }>(collection: string, item: T): T; remove(collection: string, id: string): void; transaction<T>(fn: () => T): T; }

export interface TechnicalFactors { version: string; asOf: string | null; ema12: string | null; ema144: string | null; ema169: string | null; atr14: string | null; atrPercent: string | null; vegas: {lower:string; upper:string; distanceFromEma144Percent:string} | null; }

