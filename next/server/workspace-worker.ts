import { screenTick } from './discovery/subscriptions.ts';
import { randomUUID } from 'node:crypto';
import type { createApplication } from './app.ts';
import { getSettings } from './domain.ts';
import type { Store } from './store.ts';

export function createWorkspaceWorker(store: Store, services: ReturnType<typeof createApplication>, active = () => true) {
  const owner = randomUUID();
  let navTask:Promise<void>|undefined;
  let indexTask:Promise<void>|undefined,lastIndexAt=0;
  let lastNavAt=0,lastSnapshotAt=0;
  let ticking=false, delivering=false, stopping=false, lastNewsAt=0, lastScreenAt=0;
  let marketTask:Promise<void>=Promise.resolve(), deliveryTask:Promise<void>=Promise.resolve(), newsTask:Promise<unknown>=Promise.resolve();

  async function tick() {
    if(ticking || stopping || !active() || !store.acquireLease('scheduler',owner,120000))return;
    ticking=true;
    try {
      const settings=getSettings(store);
      const last=store.get<{at:string}>('meta','poll');
      if (!last || Date.now()-Date.parse(last.at)>=settings.pollSeconds*1000) await services.engine.poll();
      else await services.engine.pollFirstQuotes();
      if (!active()) return;
      if(!stopping && !getSettings(store).demoMode && Date.now()-lastSnapshotAt>=300_000) {
        lastSnapshotAt=Date.now();
        services.book.capture();
      }
      services.engine.reportIfDue();
      if(!stopping && settings.news.enabled && !settings.demoMode && Date.now()-lastNewsAt>=settings.news.intervalMinutes*60_000){
        lastNewsAt=Date.now();
        newsTask=services.news.refresh().catch(error=>console.error('[news]',error.code??error.name));
      }
      store.put('meta',{id:'scheduler',lastTickAt:new Date().toISOString(),error:null});
      for(const session of store.list<{id:string;expires:string}>('sessions'))if(Date.parse(session.expires)<=Date.now())store.remove('sessions',session.id);
    }catch(error){
      console.error('[scheduler]',error instanceof Error?error.message:'failed');
      store.put('meta',{id:'scheduler',lastTickAt:new Date().toISOString(),error:'后台任务失败，请查看数据源和投递状态'});
    }finally{ticking=false;store.releaseLease('scheduler',owner);}
  }

  function pulse() {
    if(stopping || !active())return;
    if(services.market && Date.now()-lastScreenAt>=60_000 && store.acquireLease('screen-changes',owner,120000)){
      lastScreenAt=Date.now();
      try {screenTick(services.market,store,new Date());}
      catch {console.error('[screen-changes] unable to update one or more subscriptions');}
      finally {store.releaseLease('screen-changes',owner);}
    }
    if(!navTask && Date.now()-lastNavAt>=30_000) {
      lastNavAt=Date.now();
      if(store.list('fundHoldings',{limit:1}).length && !getSettings(store).demoMode && store.acquireLease('fund-nav',owner,90_000)) {
        navTask=services.funds.refresh(()=>!stopping && active() && !getSettings(store).demoMode)
          .catch(()=>console.error('[fund-nav] update failed')).finally(()=>{
            store.releaseLease('fund-nav',owner);
            navTask=undefined;
          });
      }
    }
    if(!indexTask && Date.now()-lastIndexAt>=30_000 && store.list('indexPlans',{limit:1}).length &&
       store.acquireLease('index-alerts',owner,90_000)) {
      lastIndexAt=Date.now();
      indexTask=services.indices.tick(()=>!stopping && active()).catch(()=>console.error('[index-alerts] update failed')).finally(()=>{
        store.releaseLease('index-alerts',owner);
        indexTask=undefined;
      });
    }
    if(!ticking)marketTask=tick();
    if(!delivering){
      delivering=true;
      deliveryTask=services.deliveries.drain().catch(error=>console.error('[delivery]',error instanceof Error?error.message:'failed')).finally(()=>{delivering=false;});
    }
  }

  async function drain() {
    stopping=true;
    await Promise.allSettled([marketTask,deliveryTask,navTask,indexTask]);
    await Promise.allSettled([newsTask,services.waitForRequests()]);
  }

  return {pulse,drain,release:()=>store.releaseLease('scheduler',owner)};
}
