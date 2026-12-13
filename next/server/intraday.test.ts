import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBars,CATALOGUE,type BarInterval} from './market.ts';
import {Store} from './store.ts';
import {createEngine} from './engine.ts';
const crypto=CATALOGUE.find(i=>i.market==='crypto')!;
test('OKX intraday intervals exclude unconfirmed and future closes, preserve full timestamps',async()=>{
 const start=Date.parse('2026-11-16T00:00:00Z');
 for(const [interval,api,ms] of [['15m','15m',900000],['1h','1H',3600000],['4h','4H',14400000]] as const){
 const fetchImpl=(async(url:unknown)=>{assert.equal(new URL(String(url)).searchParams.get('bar'),api);return new Response(JSON.stringify({code:'0',data:[[start,'10','12','9','11','100','0','0','1'],[start+ms,'11','13','10','12','100','0','0','0'],[start+ms*3,'11','13','10','12','100','0','0','1']]}));}) as typeof fetch;
 const bars=await fetchBars(crypto,{interval,fetchImpl,now:()=>new Date(start+ms*2)});
 assert.equal(bars.length,1);assert.equal(bars[0].time,new Date(start+ms).toISOString());assert.equal(bars[0].sessionDate,undefined);
 }
 await assert.rejects(fetchBars(CATALOGUE[0],{interval:'4h'}),/Intraday/);
});
test('intraday cache keys and freshness remain separate from daily indicator history',async()=>{
 const store=new Store();let clock=Date.parse('2026-11-16T08:00:00Z');const calls:BarInterval[]=[];
 try{
 const engine=createEngine(store,{now:()=>new Date(clock),barFetcher:async(_instrument,options)=>{const interval=options?.interval||'1d';calls.push(interval);return [{time:new Date(clock-60000).toISOString(),open:'1',high:'2',low:'1',close:interval==='1d'?'1':'2'}];}});
 await engine.barsFor(crypto);await engine.barsFor(crypto,'15m');await engine.barsFor(crypto,'1h');await engine.barsFor(crypto,'15m');assert.deepEqual(calls,['1d','15m','1h']);
 clock+=61000;await engine.barsFor(crypto,'15m');await engine.barsFor(crypto);assert.deepEqual(calls,['1d','15m','1h','15m']);assert.equal(store.list('bars').length,3);
 }finally{store.close();}
});

test('bars HTTP endpoint only falls back to matching interval and never labels intraday as daily factors',async()=>{
 const {createApplication}=await import('./app.ts');const {createPosition}=await import('./domain.ts');const {barDate}=await import('../web/chart-data.ts');
 const store=new Store();const p={...createPosition({holdingEnabled:false},crypto.id),id:'intraday-test'};
 store.put('instruments',crypto);store.put('positions',p);
 const bar={time:'2026-11-16T08:00:00.000Z',open:'10',high:'12',low:'9',close:'11'};
 store.put('bars',{id:crypto.id,bars:[bar],fetchedAt:'2026-11-15T00:00:00.000Z'});
 const calls: BarInterval[] = [];
 const {app}=createApplication({store,now:()=>new Date('2026-11-16T09:00:00Z'),engineOptions:{barFetcher:async(_instrument, options)=>{
   calls.push(options?.interval ?? '1d');
   throw Error('offline');
 }}});const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
 try{
 const base=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/api/v1/positions/${p.id}/bars`;
 assert.equal((await fetch(base+'?interval=invalid')).status,400);
 const cacheFirst = base+'?interval=1h&view=chart&technical=defer&useSaved=1';
 const missing=await fetch(cacheFirst);assert.equal(missing.status,500);
 const saved={id:crypto.id+':1h',bars:[bar],fetchedAt:'2026-11-15T00:00:00.000Z'};store.put('bars',saved);
 const preview=await (await fetch(cacheFirst)).json();
 assert.equal(preview.refreshPending,true);
 assert.equal(preview.cachedAt,saved.fetchedAt);
 assert.equal(preview.interval,'1h');
 assert.deepEqual(preview.candles,[[bar.time,bar.open,bar.high,bar.low,bar.close]]);
 assert.deepEqual(calls,['1h']);
 const response=await fetch(base+'?interval=1h');const body=await response.json();assert.equal(response.status,200);assert.equal(body.interval,'1h');assert.equal(body.technical,undefined);assert.equal(body.cachedAt,saved.fetchedAt);assert.deepEqual(body.bars,[bar]);assert.match(body.basis,/UTC/);
 assert.equal(body.refreshPending,undefined);
 assert.match(body.refreshError,/显示此周期上次保存的数据/);
 store.put('bars',{...saved,fetchedAt:'2026-11-16T08:59:30.000Z'});
 const current=await (await fetch(cacheFirst)).json();
 assert.deepEqual(current.candles,preview.candles);
 assert.equal(current.refreshPending,undefined);
 assert.deepEqual(calls,['1h','1h']);
 const daily=await (await fetch(base)).json();assert.equal(daily.interval,'1d');assert.ok(daily.technical);
 assert.equal(barDate(bar,true),'2026-11-16 08:00 UTC');assert.equal(barDate(bar),'2026-11-16');
 }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();}
});

test('CN intraday timestamps are session closes, skip lunch/off-grid rows and wait past close boundary',async()=>{
 const rows=['2026-11-16 09:30:00','2026-11-16 10:30:00','2026-11-16 11:30:00','2026-11-16 12:30:00','2026-11-16 14:00:00','2026-11-16 15:00:00'].map(day=>({day,open:'1',high:'2',low:'1',close:'1.5',volume:'20'}));
 const fetchImpl=(async(url:unknown)=>{assert.equal(new URL(String(url)).searchParams.get('scale'),'60');return new Response(JSON.stringify(rows));}) as typeof fetch;
 const bars=await fetchBars(CATALOGUE[0],{interval:'1h',fetchImpl,now:()=>new Date('2026-11-16T06:00:00Z')});
 assert.deepEqual(bars.map(b=>b.time),['2026-11-16T02:30:00.000Z','2026-11-16T03:30:00.000Z']);
 const later=await fetchBars(CATALOGUE[0],{interval:'1h',fetchImpl,now:()=>new Date('2026-11-16T06:00:06Z')});assert.equal(later.at(-1)?.time,'2026-11-16T06:00:00.000Z');assert.equal(later.at(-1)?.sessionDate,undefined);
 const {chartPeriods}=await import('../shared/chart-periods.ts');assert.deepEqual(chartPeriods(CATALOGUE[0]),['1d','1h','15m']);assert.deepEqual(chartPeriods({...CATALOGUE[0],market:'us'}),['1d']);
});

test('demo daily fixtures cannot masquerade as intraday candles',async()=>{
 const {chartPeriods}=await import('../shared/chart-periods.ts');
 const demo={...crypto,priceSource:'demo' as const};
 assert.deepEqual(chartPeriods(demo),['1d']);
 const store=new Store();try{await assert.rejects(createEngine(store).barsFor(demo,'15m'),/Unsupported/);assert.equal(store.list('bars').length,0);}finally{store.close();}
});
