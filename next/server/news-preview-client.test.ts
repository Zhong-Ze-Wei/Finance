import test from 'node:test';
import assert from 'node:assert/strict';
import { newsPreview } from '../shared/news-preview.ts';

test('news preview suppresses RSS title repetition with trailing publisher while preserving full material', () => {
  assert.equal(newsPreview('比特币跌向 60,000 美元 - 金融界', '比特币跌向60,000美元 金融界', '金融界'), '');
  assert.equal(newsPreview('ETF 连续三周流出', ' ETF 连续三周流出 '), '');
  const material = 'ETF 连续三周流出，本周累计流出 12 亿美元。';
  assert.equal(newsPreview('ETF 连续三周流出', material), material);
});

test('news preview never hides changed numbers, direction or distinct facts as title duplication', () => {
  for (const [title, summary] of [['BTC +10%', 'BTC -10%'], ['ETF 1.23', 'ETF 123'], ['流入10亿', '流出10亿'], ['BTC $60,000', 'BTC $50,000']]) {
    assert.equal(newsPreview(title, summary), summary);
  }
  assert.equal(newsPreview('每日新闻', undefined), '');
});
