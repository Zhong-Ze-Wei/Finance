import assert from 'node:assert/strict';
import test from 'node:test';
import type { ResearchAnswer } from '../shared/research.ts';
import { ResearchSessions, researchSessionKey } from '../web/research-sessions.ts';

const answer: ResearchAnswer = {
  content:'请核对【新闻1】、【联网1】及【日线】。', model:'fixture', searched:true,
  news:[{label:'新闻1',title:'报道',articleId:'news-1'}],
  external:[{label:'联网1',title:'公告',url:'https://example.org/notice'}],
  chart:{from:'2026-11-16',to:'2026-11-16',source:'fixture',sessions:1,candles:[['2026-11-16T00:00:00Z','8','10','7','9']]},
};

function deferredAnswer() {
  let resolve!: (answer: ResearchAnswer) => void;
  const promise = new Promise<ResearchAnswer>(done=>{resolve=done;});
  return {promise,resolve};
}

test('research sessions isolate drafts and complete concurrent questions after an asset is hidden', async () => {
  const sessions=new ResearchSessions();
  const btc=researchSessionKey('btc','BTC-USDT'), etf=researchSessionKey('fund','SSE:512480');
  const delayed=deferredAnswer();
  sessions.update(btc,{question:'BTC 的新闻',articles:[{id:'news-1',title:'报道'}],online:false});
  const updates: string[]=[];
  const leave=sessions.subscribe(btc,()=>updates.push('BTC'));
  assert.equal(sessions.ask(btc,'BTC 的新闻',()=>delayed.promise),true);
  assert.equal(sessions.ask(btc,'重复请求',()=>{assert.fail('A pending question must be submitted only once');}),false);
  leave();
  sessions.update(etf,{question:'ETF 的消息'});
  const etfAnswer={...answer,content:'ETF 回答'};
  assert.equal(sessions.ask(etf,'ETF 的消息',async()=>etfAnswer),true);
  await Promise.resolve();
  assert.equal(sessions.read(etf).answer?.data,etfAnswer);
  assert.equal(sessions.read(btc).busy,true);
  delayed.resolve(answer);
  await Promise.resolve();
  assert.deepEqual(updates,['BTC']);
  assert.deepEqual(sessions.read(btc).answer,{question:'BTC 的新闻',data:answer});
  assert.equal(sessions.read(btc).articles[0]?.id,'news-1');
  assert.equal(sessions.read(btc).online,false);
  assert.equal(sessions.read(etf).articles.length,0);
  sessions.update(btc,{question:'还没提交的追问'});
  assert.equal(sessions.ask(btc,'还没提交的追问',async()=>{throw new Error('供应商繁忙');}),true);
  await Promise.resolve();
  assert.equal(sessions.read(btc).error,'供应商繁忙');
  assert.equal(sessions.read(btc).pendingQuestion,undefined);
  assert.equal(sessions.read(btc).question,'还没提交的追问');
  assert.equal(sessions.read(btc).answer?.data,answer);
  assert.equal(sessions.read(etf).error,null);
  sessions.update(btc,{question:'现在提交追问'});
  assert.equal(sessions.ask(btc,'现在提交追问',async()=>answer),true);
  assert.equal(sessions.read(btc).pendingQuestion,'现在提交追问');
  await Promise.resolve();
  assert.equal(sessions.read(btc).question,'');
  assert.equal(sessions.read(btc).history[0]?.question,'BTC 的新闻');
  assert.equal(sessions.read(etf).history.length,0);
});

test('selecting reports preserves order, accepts toggles at the limit and keeps other positions separate',()=>{
  const sessions=new ResearchSessions();
  const btc=researchSessionKey('btc','BTC-USDT'), eth=researchSessionKey('eth','ETH-USDT');
  const [one,two,three,four]=['one','two','three','four'].map(id=>({id,title:id}));
  assert.equal(sessions.toggleArticle(btc,one),'added');
  assert.equal(sessions.toggleArticle(btc,two),'added');
  assert.equal(sessions.toggleArticle(btc,three),'added');
  assert.equal(sessions.toggleArticle(btc,four),'limit');
  assert.equal(sessions.toggleArticle(btc,two),'removed');
  assert.equal(sessions.toggleArticle(btc,four),'added');
  assert.deepEqual(sessions.read(btc).articles.map(item=>item.id),['one','three','four']);
  assert.equal(sessions.read(eth).articles.length,0);
});

test('removing a position and ending the workspace discard pending results, even when the old transport resolves',async()=>{
  const sessions=new ResearchSessions();
  const key=researchSessionKey('shared-position','BTC-USDT'), retained=researchSessionKey('other','SSE:512480');
  const delayed=deferredAnswer();
  let signal!:AbortSignal;
  sessions.ask(key,'旧工作区的问题',request=>{signal=request;return delayed.promise;});
  sessions.update(retained,{question:'另一只标的'});
  sessions.retain(new Set([retained]));
  assert.equal(signal.aborted,true);
  assert.equal(sessions.read(retained).question,'另一只标的');
  sessions.clear();
  assert.equal(sessions.read(retained).question,'');

  const later=deferredAnswer();
  sessions.update(key,{question:'新工作区的问题'});
  sessions.ask(key,'新工作区的问题',()=>later.promise);
  delayed.resolve(answer);
  await Promise.resolve();
  assert.equal(sessions.read(key).busy,true);
  assert.equal(sessions.read(key).answer,undefined);
  later.resolve({...answer,content:'新的回答'});
  await Promise.resolve();
  assert.equal(sessions.read(key).answer?.question,'新工作区的问题');
});
