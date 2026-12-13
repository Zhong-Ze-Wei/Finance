import test from 'node:test';
import assert from 'node:assert/strict';
import { runNewsDetailAnalysis, type NewsDetailAnalysisState } from '../web/news-analysis.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

// Exercise the same asynchronous publisher as News.tsx; these are not browser tests.
test('news detail: failed request publishes the server reason for the current article', async () => {
  const states: NewsDetailAnalysisState[] = [];
  const result = await runNewsDetailAnalysis('news-a', async () => { throw new Error('模型服务超时，请稍后重试'); }, () => true, state => states.push(state));
  assert.equal(result, false);
  assert.deepEqual(states, [
    { itemId: 'news-a', status: 'pending' },
    { itemId: 'news-a', status: 'error', message: '模型服务超时，请稍后重试' },
  ]);
});

test('news detail: retry replaces the old failure immediately and success removes its message', async () => {
  const states: NewsDetailAnalysisState[] = [];
  const publish = (state: NewsDetailAnalysisState) => states.push(state);
  await runNewsDetailAnalysis('news-a', async () => { throw new Error('第一次请求失败'); }, () => true, publish);
  const retry = deferred<{ content?: string }>();
  const pending = runNewsDetailAnalysis('news-a', () => retry.promise, () => true, publish);
  assert.deepEqual(states.at(-1), { itemId: 'news-a', status: 'pending' });
  retry.resolve({ content: '有来源依据的分析结果' });
  assert.equal(await pending, true);
  assert.deepEqual(states.at(-1), { itemId: 'news-a', status: 'success', content: '有来源依据的分析结果' });
});

for (const outcome of ['success', 'failure'] as const) {
  test(`news detail: closing the article suppresses a late ${outcome}`, async () => {
    let open = true;
    const states: NewsDetailAnalysisState[] = [];
    const request = deferred<{ content?: string }>();
    const pending = runNewsDetailAnalysis('news-a', () => request.promise, () => open, state => states.push(state));
    assert.equal(states.length, 1);
    open = false;
    states.length = 0;
    if (outcome === 'success') request.resolve({ content: '已经关闭文章的结果' });
    else request.reject(new Error('已经关闭文章的错误'));
    assert.equal(await pending, false);
    assert.deepEqual(states, []);
  });
}

test('news detail: an old article failure cannot overwrite another article result', async () => {
  let intent = 1;
  const states: NewsDetailAnalysisState[] = [];
  const old = deferred<{ content?: string }>();
  const firstIntent = intent;
  const first = runNewsDetailAnalysis('news-a', () => old.promise, () => intent === firstIntent, state => states.push(state));
  const secondIntent = ++intent;
  await runNewsDetailAnalysis('news-b', async () => ({ content: 'B 的分析' }), () => intent === secondIntent, state => states.push(state));
  const beforeOldFailure = [...states];
  old.reject(new Error('A 的旧错误'));
  assert.equal(await first, false);
  assert.deepEqual(states, beforeOldFailure);
  assert.deepEqual(states.at(-1), { itemId: 'news-b', status: 'success', content: 'B 的分析' });
});

test('news detail: reopening the same article keeps the new request separate from the closed view', async () => {
  let intent = 1;
  const states: NewsDetailAnalysisState[] = [];
  const old = deferred<{ content?: string }>();
  const firstIntent = intent;
  const first = runNewsDetailAnalysis('news-a', () => old.promise, () => intent === firstIntent, state => states.push(state));
  intent++; // Close the original detail.
  const reopenedIntent = ++intent;
  await runNewsDetailAnalysis('news-a', async () => ({ content: '重新打开后的新结果' }), () => intent === reopenedIntent, state => states.push(state));
  const beforeOldResponse = [...states];
  old.resolve({ content: '原弹窗的旧结果' });
  assert.equal(await first, false);
  assert.deepEqual(states, beforeOldResponse);
  assert.deepEqual(states.at(-1), { itemId: 'news-a', status: 'success', content: '重新打开后的新结果' });
});

test('news detail: missing and whitespace model output remain retryable errors', async () => {
  for (const content of [undefined, '', '  \n  ']) {
    const states: NewsDetailAnalysisState[] = [];
    assert.equal(await runNewsDetailAnalysis('news-a', async () => ({ content }), () => true, state => states.push(state)), false);
    assert.deepEqual(states.at(-1), { itemId: 'news-a', status: 'error', message: '模型没有返回分析内容。' });
  }
});

test('news detail: an already invalidated view does not start another model request', async () => {
  let calls = 0;
  const states: NewsDetailAnalysisState[] = [];
  assert.equal(await runNewsDetailAnalysis('news-a', async () => { calls++; return { content: 'unused' }; }, () => false, state => states.push(state)), false);
  assert.equal(calls, 0);
  assert.deepEqual(states, []);
});

test('search sources stay separate from model prose and allow only web URLs without credentials', async () => {
  const states: NewsDetailAnalysisState[] = [];
  const source = { title: '公告 [原文]', url: 'https://news.example/disclosure(1)' };
  assert.equal(await runNewsDetailAnalysis('news-a', async () => ({
    content: '需要核对披露日期',
    sources: [source, { title: 'invalid', url: 'javascript:alert(1)' }, { title: 'invalid', url: 'https://key@news.example/' }],
  }), () => true, state => states.push(state)), true);
  assert.deepEqual(states.at(-1), { itemId: 'news-a', status: 'success', content: '需要核对披露日期', sources: [source] });
});
