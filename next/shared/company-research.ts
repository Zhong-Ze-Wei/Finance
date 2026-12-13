export interface ResearchFiling {
  form: string;
  filedOn: string;
  url: string;
}

export interface ResearchFact {
  metric: 'revenue' | 'grossProfit' | 'netIncome' | 'operatingCash' | 'assets' | 'cash';
  value: number;
  unit: string;
  periodStart: string | null;
  periodEnd: string;
  url: string;
}

export interface CompanyResearch {
  symbol: string;
  company: { name: string; cik: string; sic: string | null; industry: string | null; url: string } | null;
  financials: ResearchFact[];
  filings: ResearchFiling[];
  annualReport: ResearchFiling | null;
  excerpts: { section: 'risks' | 'discussion'; text: string; url: string }[];
  industry: { name: string; sector: string | null; url: string; peers: { symbol: string; name: string }[] } | null;
  news: { title: string; date: string | null; publisher: string; symbols: string[]; url: string }[];
  issues: string[];
  fetchedAt: string;
}
