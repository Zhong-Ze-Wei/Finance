import test from 'node:test';
import assert from 'node:assert/strict';
import { chartAnalysisInput } from './chart-analysis.ts';
import { createPosition, positionView, validateRule } from './domain.ts';
import { CATALOGUE } from './market.ts';
import type { Bar, Quote } from '../shared/contracts.ts';
import { Store } from './store.ts';
import { createApplication } from './app.ts';
import { DEFAULT_SETTINGS, saveSettings } from './domain.ts';
import type { AddressInfo } from 'node:net';

const bars:Bar[]=Array.from({length:260},(_,i)=>({time:new Date(Date.UTC(2025,0,2+i)).toISOString(),sessionDate:new Date(Date.UTC(2025,0,1+i)).toISOString().slice(0,10),open:'100',high:'120',low:'90',close:'110',volume:'20'}));
const quote:Quote={instrumentId:CATALOGUE[3].id,price:'111',currency:'USDT',asOf:bars.at(-1)!.time,receivedAt:'2026-11-16T00:00:00Z',source:'fixture',quality:'stale'};
test('chart watch-only context preserves sixty sessions and long-term factors without implying a holding',()=>{
  const p=createPosition({holdingEnabled:false,thesis:'长期观察',account:'private account'},CATALOGUE[3].id);
  const view=positionView(p,CATALOGUE[3],quote);
  const r=validateRule({positionId:p.id,metric:'price',threshold:'100'});
  const input=chartAnalysisInput(view,bars,[r]);const data=JSON.parse(input.prompt);
  assert.deepEqual(data.holding,{status:'watch_only',quantity:null,averageCost:null,profit:null});
  assert.equal(data.history.sessions,260);assert.equal(data.recentBars.rows.length,60);assert.equal(data.indicators.sma['250'],'110');assert.equal(data.indicators.rsi,'50');assert.equal(data.configuredRules[0].threshold,'100');assert.equal(data.liveQuote.quality,'stale');
  assert.equal(input.maxTokens,4096);assert.equal(input.reasoning,'off');assert.match(input.system,/不得假定已有持仓/);assert.doesNotMatch(input.prompt,/private account|receivedAt/);
  const repolled={...view,quote:{...quote,receivedAt:'2026-11-16T01:00:00Z'}};
  assert.equal(chartAnalysisInput(repolled,bars,[r]).prompt,input.prompt);
});
test('chart separates last closed factors from live quote deviations, rolling changes and numerical SMA ordering',()=>{
  const p=createPosition({holdingEnabled:false},CATALOGUE[3].id);
  const varying=bars.map((bar,index)=>({...bar,close:index===259?'80':'100'}));
  const live={...quote,price:'120',changePercent:'2.5'};
  const input=chartAnalysisInput(positionView(p,CATALOGUE[3],live),varying),data=JSON.parse(input.prompt);
  assert.equal(data.liveQuote.price,'120');assert.equal(data.closedSessionPrice,'80');assert.equal(data.closedSessionDate,varying.at(-1)!.sessionDate);assert.equal(data.liveQuote.changeBasis,'rolling24h');assert.equal(data.indicators.basis,'last_closed_session');
  assert.ok(Number(data.indicators.closedPriceToSma20DeviationPercent)<0);assert.ok(Number(data.quoteToSmaDeviation['20'])>0);
  assert.deepEqual(data.indicators.movingAveragesDescending.map((m:{sessions:number})=>m.sessions),[250,120,60,20]);assert.ok(Object.values(data.quoteVsMovingAverages).every(r=>r==='above'));
  const stock=JSON.parse(chartAnalysisInput(positionView({...p,instrumentId:CATALOGUE[0].id},CATALOGUE[0],{...live,currency:'CNY'}),varying).prompt);assert.equal(stock.liveQuote.changeBasis,'previousClose');
  const equal=JSON.parse(chartAnalysisInput(positionView(p,CATALOGUE[3],{...live,price:'99'}),varying).prompt);assert.equal(equal.quoteVsMovingAverages['20'],'equal');assert.equal(equal.quoteVsMovingAverages['60'],'below');assert.match(input.system,/不得自行调换/);
});
test('chart averages retain significant precision for very low-price assets',()=>{
  const p=createPosition({holdingEnabled:false},CATALOGUE[3].id);
  const tiny=bars.map(b=>({...b,close:'0.000000000123456789'}));
  const input=chartAnalysisInput(positionView(p,CATALOGUE[3],quote),tiny);
  assert.equal(JSON.parse(input.prompt).indicators.sma['250'],'0.000000000123456789');
});
test('chart held context uses supplied holdings and ignores bars unavailable at the quote timestamp',()=>{
  const p=createPosition({quantity:'2',averageCost:'100',direction:'long'},CATALOGUE[3].id);
  const earlier={...quote,asOf:bars[19].time};const data=JSON.parse(chartAnalysisInput(positionView(p,CATALOGUE[3],earlier),bars).prompt);
  assert.equal(data.holding.status,'held');assert.equal(data.holding.quantity,'2');assert.equal(data.holding.profit,'22');assert.equal(data.history.sessions,20);assert.equal(data.indicators.sma['60'],null);
});

test('history coverage counts calendar dates independently of the available daily bars', () => {
  const position = createPosition({ holdingEnabled: false }, CATALOGUE[3].id);
  const view = positionView(position, CATALOGUE[3], { ...quote, asOf: '2026-11-16T20:10:00Z' });
  const sample = [
    { ...bars[0], sessionDate: '2026-01-21', time: '2026-01-22T00:00:00Z' },
    { ...bars[1], sessionDate: '2026-11-15', time: '2026-11-16T00:00:00Z' },
    { ...bars[2], sessionDate: '2026-11-16', time: '2026-11-17T00:00:00Z' },
  ];
  const report = chartAnalysisInput(view, sample);
  assert.deepEqual(report.history, { sessions: 2, from: '2026-01-21', to: '2026-11-15', calendarDaysInclusive: 299 });
  assert.deepEqual(JSON.parse(report.prompt).history, report.history);
  assert.equal(chartAnalysisInput(view, sample.slice(0, 1)).history.calendarDaysInclusive, 1);
  assert.deepEqual(chartAnalysisInput(view, []).history, { sessions: 0, from: null, to: null, calendarDaysInclusive: null });
});

test('analysis focuses preserve evidence, isolate cache purposes and default to long-term observation',()=>{
 const p=createPosition({holdingEnabled:false,thesis:'长期等待价格回落'},CATALOGUE[3].id),view=positionView(p,CATALOGUE[3],quote);
 const normal=chartAnalysisInput(view,bars),risk=chartAnalysisInput(view,bars,[],'risk'),technical=chartAnalysisInput(view,bars,[],'technical');
 assert.equal(JSON.parse(normal.prompt).analysisFocus,'long-term');assert.match(normal.system,/不等于估值便宜/);assert.match(normal.system,/没有多年数据/);
 assert.match(risk.system,/相矛盾的证据/);assert.match(technical.system,/不让指标机械投票/);
 assert.equal(new Set([normal.purpose,risk.purpose,technical.purpose]).size,3);
 for(const input of [normal,risk,technical]){assert.equal(JSON.parse(input.prompt).observationThesis,p.thesis);assert.match(input.system,/不得假定已有持仓/);assert.deepEqual(JSON.parse(input.prompt).indicators,JSON.parse(normal.prompt).indicators);}
});

test('analysis retains paused targets and distinguishes mixed ordering from a price below every average',()=>{
 const p=createPosition({holdingEnabled:false},CATALOGUE[3].id),view=positionView(p,CATALOGUE[3],{...quote,price:'50'});
 const paused=validateRule({positionId:p.id,metric:'price',threshold:'100',enabled:false});
 const other=validateRule({positionId:'another-position',metric:'price',threshold:'999'});
 const mixed=bars.map((bar,index)=>({...bar,close:index>=240?'80':index>=200?'130':'100'}));
 const input=chartAnalysisInput(view,mixed,[paused,other]),data=JSON.parse(input.prompt);
 assert.deepEqual(data.configuredRules,[{name:paused.name,enabled:false,metric:'price',operator:paused.operator,threshold:'100'}]);
 assert.ok(Object.values(data.quoteVsMovingAverages).every(value=>value==='below'));
 assert.equal(data.indicators.smaArrangement,'mixed');assert.match(input.system,/已暂停/);
 const descending=bars.map((bar,index)=>({...bar,close:String(400-index)}));
 assert.equal(JSON.parse(chartAnalysisInput(view,descending).prompt).indicators.smaArrangement,'bearish');
 const ascending=bars.map((bar,index)=>({...bar,close:String(100+index)}));
 assert.equal(JSON.parse(chartAnalysisInput(view,ascending).prompt).indicators.smaArrangement,'bullish');
 assert.equal(JSON.parse(chartAnalysisInput(view,bars.slice(0,20)).prompt).indicators.smaArrangement,'insufficient');
});

test('analysis HTTP validates focus before upstream access and caches each focus independently',async()=>{
 const store=new Store(),instrument=CATALOGUE[3],position=createPosition({holdingEnabled:false},instrument.id);
 store.put('instruments',instrument);store.put('positions',position);
 const settings=structuredClone(DEFAULT_SETTINGS);settings.ai={...settings.ai,enabled:true,baseUrl:'https://api.openai.com/v1',model:'fixture-model',apiKey:'fixture-only'};saveSettings(store,settings);
 let calls=0,historyCalls=0,olderCalls=0;const prompts:string[]=[];
 const {app}=createApplication({store,serverAiKey:'',engineOptions:{barFetcher:async()=>{historyCalls++;return bars;}},fetchImpl:(async(url,options)=>{
  const actual = new URL(String(url));
  if (actual.hostname === 'www.okx.com') {
    olderCalls++;
    const at = Number(actual.searchParams.get('after')) - 86_400_000;
    return Response.json({ code: '0', data: [[String(at),'100','120','90','110','20','1','1','1']] });
  }
  calls++;prompts.push(String(options?.body));return new Response(JSON.stringify({model:'fixture-model',choices:[{message:{content:'隔离分析结果'}}],usage:{prompt_tokens:10,completion_tokens:10}}),{status:200,headers:{'Content-Type':'application/json'}});
 }) as typeof fetch});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/positions/${position.id}/analyze`;
 const post=(body:unknown)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  for(const focus of ['invalid',['risk'],1]){assert.equal((await post({focus})).status,400);}assert.equal(historyCalls,0);assert.equal(calls,0);
  for(const focus of ['long-term','risk','technical','long-term']){const response=await post({focus});assert.equal(response.status,200);const result=await response.json();assert.equal(result.focus,focus);assert.equal(result.content,'隔离分析结果');assert.equal(result.history.calendarDaysInclusive,260);}
  assert.equal(calls,3);assert.equal(prompts.length,3);assert.equal(store.list('events').length,0);assert.equal(store.list('deliveries').length,0);
  assert.equal((await post({focus:'risk',extendedHistory:true})).status,400);
  assert.equal((await post({extendedHistory:'true'})).status,400);
  assert.equal(olderCalls,0);
  const cacheBefore=store.list('bars');
  const extended=await post({focus:'long-term',extendedHistory:true});
  assert.equal(extended.status,200);
  const result=await extended.json();
  assert.equal(result.history.sessions,263);
  assert.equal(olderCalls,3);
  assert.equal(calls,4);
  const request=JSON.parse(prompts.at(-1)!);
  const context=JSON.parse(request.messages.find((message:{role:string})=>message.role==='user').content);
  assert.deepEqual(context.history,result.history);
  assert.ok(context.lastAvailableCloseByMonth.length>1);
  assert.deepEqual(store.list('bars'),cacheBefore);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('analysis progress arrives before the provider finishes and preserves the JSON cache', { timeout: 5000 }, async () => {
 const store = new Store(), instrument = CATALOGUE[3], position = createPosition({holdingEnabled:false}, instrument.id);
 store.put('instruments', instrument);
 store.put('positions', position);
 const settings = structuredClone(DEFAULT_SETTINGS);
 settings.ai = {...settings.ai,enabled:true,baseUrl:'https://api.openai.com/v1',model:'fixture-model',apiKey:'fixture-only'};
 saveSettings(store, settings);
 let release!: () => void;
 const provider = new Promise<void>(resolve => { release = resolve; });
 let calls = 0;
 const services = createApplication({store,serverAiKey:'',engineOptions:{barFetcher:async()=>bars},fetchImpl:async()=>{
  calls++;
  await provider;
  return Response.json({choices:[{message:{content:'完成的报告'}}]});
 }});
 const server = services.app.listen(0,'127.0.0.1');
 await new Promise<void>(resolve=>server.once('listening',resolve));
 const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/positions/${position.id}/analyze`;
 const post = (accept:string) => fetch(url,{method:'POST',headers:{Accept:accept,'Content-Type':'application/json'},body:'{}'});
 try {
  const response = await post('application/x-ndjson');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type') ?? '',/application\/x-ndjson/);
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let progress = '';
  while (!progress.includes('"generation"')) {
   const frame = await reader.read();
   assert.equal(frame.done,false);
   progress += frame.value;
  }
  assert.deepEqual(progress.trim().split('\n').map(line=>JSON.parse(line)),[
   {type:'progress',phase:'history'}, {type:'progress',phase:'generation'},
  ]);
  release();
  let result = '';
  for (;;) {
   const frame = await reader.read();
   if (frame.done) break;
   result += frame.value;
  }
  const final = JSON.parse(result);
  assert.equal(final.type,'result');
  assert.equal(final.report.content,'完成的报告');
  const cached = await (await post('application/json')).json();
  assert.equal(cached.content,final.report.content);
  assert.equal(cached.cached,true);
  assert.equal(calls,1);
 } finally {
  release();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await services.waitForRequests();
  store.close();
 }
});
