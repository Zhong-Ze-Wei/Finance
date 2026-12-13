import type { ChartCandle } from './chart-wire.ts';
import type { NewsPriceContext, PublicationPriceComparison } from './news-price-context.ts';

export interface ResearchSource {
  label: string;
  title: string;
  url?: string;
  articleId?: string;
  date?: string;
  material?: ResearchNewsMaterial;
}

export type ResearchExternalSource = {
  label: string;
  title: string;
  url?: string;
  institution?: true;
  excerpt?: string;
};

export type ResearchNewsMaterial = {
  kind: 'title'|'feed'|'article'|'related';
  publisher: string;
  url: string;
  excerpt: string;
  retrievedAt?: string;
  retrievedTitle?: string;
  originalUrl?: true;
};

const researchNewsMaterialLabel: Record<ResearchNewsMaterial['kind'], string> = {
  title:'仅标题', feed:'订阅摘要', article:'正文摘录', related:'匹配报道摘录',
};
export function researchNewsMaterialName(material: ResearchNewsMaterial) {
  return material.originalUrl ? '发布方原文摘录' : researchNewsMaterialLabel[material.kind];
}

export type ResearchArticle = { id: string; title: string };
export const MAX_RESEARCH_ARTICLES = 3;

export type ResearchArticleChart = {
  label: string;
  newsLabel: string;
  articleId: string;
  title: string;
} & (NewsPriceContext | {status:'unsupported-market'});

export const researchSearchFallbackLabel = {
  'daily-limit':'外部检索额度已用完',
  'rate-limit':'外部检索服务暂时限流',
  timeout:'外部检索超时',
  unavailable:'外部检索暂不可用',
  failed:'外部检索未能完成',
};
export type ResearchSearchFallback = keyof typeof researchSearchFallbackLabel;

export interface ResearchAnswer {
  content: string;
  model: string;
  searched: boolean;
  searchProvider?: 'tavily'|'aiping';
  searchFallback?: ResearchSearchFallback;
  news: ResearchSource[];
  external: ResearchExternalSource[];
  articleCharts?: ResearchArticleChart[];
  chart: {from:string; to:string; sessions:number; source:string; candles?:ChartCandle[]; anchor?:string;
    publication?: PublicationPriceComparison; publicationArticleId?:string;
  } | null;
}


