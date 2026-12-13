import test from 'node:test';
import assert from 'node:assert/strict';
import { liveAppUrl } from '../scripts/live-url.ts';

test('live acceptance keeps the reverse proxy mount with either trailing-slash spelling', () => {
  for (const origin of ['https://example.com/finance', 'https://example.com/finance/', 'https://example.com/finance/?view=old#asset-board']) {
    assert.equal(liveAppUrl(origin).href, 'https://example.com/finance/');
    assert.equal(liveAppUrl(origin, '/api/v1/dashboard').href, 'https://example.com/finance/api/v1/dashboard');
    assert.equal(liveAppUrl(origin, 'api/v1/news?instrumentId=BTC%2FUSDT').href, 'https://example.com/finance/api/v1/news?instrumentId=BTC%2FUSDT');
  }
  assert.equal(liveAppUrl('http://127.0.0.1:3100', 'api/v1/dashboard').href, 'http://127.0.0.1:3100/api/v1/dashboard');
  assert.throws(() => liveAppUrl('file:///finance'), /HTTP or HTTPS/);
});
