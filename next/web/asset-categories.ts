import type { Instrument } from '../shared/contracts.ts';

export const assetCategories = [
  ['all', '全部'], ['crypto', '加密货币'], ['stock', '股票'], ['etf', 'ETF'],
  ['forex', '外汇'], ['commodity', '商品'], ['index', '指数'],
] as const;
export type AssetCategory = typeof assetCategories[number][0];

/** Display taxonomy is independent of the quote adapter's legacy index type. */
export function assetCategory(instrument: Instrument): Exclude<AssetCategory, 'all'> {
  if (instrument.type === 'etf') return 'etf';
  if (instrument.market === 'crypto' || instrument.type === 'crypto') return 'crypto';
  const id = instrument.priceId.toUpperCase();
  if (id === 'HF_XAU' || /^(GC|SI|CL|BZ|NG|HG|PL|PA|ZC|ZW|ZS|KC|CC|CT|SB)=F$/.test(id) || /(?:^|:)(XAUUSD|XAGUSD)$/.test(instrument.symbol)) return 'commodity';
  if (/^[A-Z]{3}(?:[A-Z]{3})?=X$/.test(id)) return 'forex';
  return instrument.type === 'index' ? 'index' : 'stock';
}

export function categoryLabel(instrument: Instrument) {
  return assetCategories.find(([id]) => id === assetCategory(instrument))![1];
}
