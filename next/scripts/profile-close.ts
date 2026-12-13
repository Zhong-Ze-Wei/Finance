/** Recalculate a closed market import under the actual worker limits.
 * No network access, notification worker, or write to the input database. */
import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,rmSync,existsSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Worker,workerData,parentPort} from 'node:worker_threads';
import {setTimeout as wait} from 'node:timers/promises';
import {MarketBook,buildSnapshot} from '../server/discovery/book.ts';
import {marketWorkerLimits} from '../server/discovery/background.ts';
import {templates} from '../shared/screen.ts';
import {screen} from '../server/discovery/screener.ts';

const rss=()=>Math.ceil(process.memoryUsage.rss()/1048576);
if(parentPort){
  const book=new MarketBook(workerData.file);
  try{
    const start=performance.now();
    const info=buildSnapshot(book,book.directory()!);
    parentPort.postMessage({id:info.id,rebuildMs:Math.round(performance.now()-start)});
  }finally{book.close();}
}else{
  const src=resolve(process.argv[2]??'');
  assert.ok(src.endsWith('/market.sqlite')&&(!existsSync(src+'-wal') || !statSync(src+'-wal').size),'Pass a closed public market seed');
  const folder=mkdtempSync(join(tmpdir(),'finance-size-'));
  let book:MarketBook|undefined,worker:Worker|undefined;
  try{
    const file=join(folder,'market.sqlite');
    copyFileSync(src,file);
    book=new MarketBook(file);
    const seed=book.snapshot()!;
    assert.ok(seed.info.complete);
    const rssStartMiB=rss(),latency:number[]=[];
    let rssPeakMiB=rssStartMiB;
    worker=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{file},resourceLimits:marketWorkerLimits});
    const runner=worker;
    let stopped=false;
    const result=await new Promise<{id:string;rebuildMs:number}>((ok,bad)=>{
      let answer:{id:string;rebuildMs:number}|undefined;
      runner.once('message',v=>answer=v);
      runner.once('error',bad);
      runner.once('exit',code=>{
        stopped=true;
        if(!code && answer)ok(answer);else bad(new Error('Rebuild failed'));
      });
      const exercise=async()=>{
        while(!stopped){
          rssPeakMiB=Math.max(rssPeakMiB,rss());
          const start=performance.now();
          screen(book!,seed,templates[latency.length%templates.length].spec);
          latency.push(performance.now()-start);
          await wait(50);
        }
      };
      void exercise().catch(bad);
    });
    assert.equal(result.id,seed.info.id,'Unexpected revision for an identical import');
    latency.sort((a,b)=>a-b);
    console.log(JSON.stringify({...result,universe:seed.info.universe,rssStartMiB,rssPeakMiB,screens:latency.length,
      p95Ms:Math.round(10*latency[Math.ceil(latency.length*.95)-1])/10}));
  }finally{
    await worker?.terminate();
    book?.close();
    rmSync(folder,{recursive:true,force:true});
  }
}
