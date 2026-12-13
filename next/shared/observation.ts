import type { MarketInfo,RefreshStatus } from './discovery.ts';
export const interactions = ['open','ready','card','chartRange','chartSpan','research','ask','news','discover','screen','compare','watch','save','subscribe','draft'] as const;
export type Interaction = typeof interactions[number];
export type HealthDay = {
  p95?: Record<string,number|null>;
  id:string; counters: Record<string,number>; latency: Record<string,number[]>;
};
export type RuleHealth={
  enabled:number;targets:number;recordOnly:number;email:number;pollAt?:string;heartbeatAt?:string;pollSeconds:number;
  outside:number;waitingReset:number;step:number;cooldown:number;completed:number;triggered:number;unobserved:number;
  blocked:number;olderQuotes:number;
};
export type Observation = {
  days:number; through:string; first:string|null; ui:boolean; series:HealthDay[];
  totals:Record<string,number>; latency:Record<string,{samples:number;p50:number|null;p95:number|null;p99:number|null}>;
  rules?:RuleHealth;
  screens?:{saved:number;active:number;blocked:number;waiting:number;current:number};
  snapshot?:MarketInfo; refresh?:RefreshStatus; sessions:MarketInfo[];
};
export const interactionLabels: Record<Interaction,string> = {
  open:'打开看盘',ready:'首张图表可用',card:'切换关注',chartRange:'切换时间跨度',chartSpan:'研究区间',research:'打开研究',ask:'发起问答',
  news:'查看新闻',discover:'打开发现',screen:'执行筛选',compare:'比较产品',watch:'从发现关注',save:'保存筛选',subscribe:'保存订阅',draft:'生成条件草稿',
};
