import { Worker,parentPort,workerData } from 'node:worker_threads';
import { getDefaultAutoSelectFamilyAttemptTimeout,setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { MarketBook } from './book.ts';
import { refreshBook,slotAt } from './update.ts';
import { applyYears,type CalendarYear } from './calendar.ts';

// Leave space for request handling, delivery, SQLite and decompression on
// the small shared service host. These are V8 heap limits, not an RSS cap.
export const marketWorkerLimits={maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:12};
if(parentPort && workerData?.job==='market-close') {
  // Some exchange hosts advertise both families even when only one can
  // connect from the service host. Keep the change local to this worker.
  setDefaultAutoSelectFamilyAttemptTimeout(Math.max(2500,getDefaultAutoSelectFamilyAttemptTimeout()));
  const book=new MarketBook(workerData.file);
  const controller=new AbortController();
  parentPort.once('message',()=>controller.abort());
  try { await refreshBook(book,{signal:controller.signal}); }
  catch { process.exitCode=1; }
  finally { book.close();parentPort.close(); }
}
export function marketWorker(file:string,book:MarketBook,enabled:boolean) {
  let child:Worker|undefined,stopped=false;
  let last=book.get<string>('lastSlot');
  function pulse() {
    if (stopped || child || !enabled) return;
    const slot=slotAt(Date.now()) ?? new Date().toISOString().slice(0,10)+'@start';
    if (last===slot) return;
    last=slot;book.set('lastSlot',slot);
    try {
      child=new Worker(new URL('./background.ts',import.meta.url),{
        execArgv:[],workerData:{file,job:'market-close'},resourceLimits:marketWorkerLimits,
      });
      child.once('error',()=>console.error('[market-close] refresh interrupted'));
      child.once('exit',()=>{
        child=undefined;
        applyYears(book.get<CalendarYear[]>('calendar')??[]);
        const status=book.status();
        if(status.phase==='loading') book.status({...status,phase:'error',note:'更新中断，将在下次补齐'});
      });
    } catch {child=undefined;book.status({phase:'error',updatedAt:new Date().toISOString(),note:'无法启动收盘更新'});}
  }
  async function stop() {
    stopped=true;
    if(!child)return;
    const worker=child;
    await new Promise<void>(resolve=>{
      const timer=setTimeout(()=>void worker.terminate(),4000);
      worker.once('exit',()=>{clearTimeout(timer);resolve();});
      worker.postMessage('stop');
    });
  }
  return {pulse,stop};
}
