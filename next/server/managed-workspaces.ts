import { resolve } from 'node:path';
import { AccountRegistry } from './accounts.ts';
import { createAccountGateway } from './account-gateway.ts';
import { createApplication } from './app.ts';
import { AppError } from './domain.ts';
import { Store } from './store.ts';
import { createWorkspaceWorker } from './workspace-worker.ts';

export function createManagedWorkspaces(dataDir: string, owner: ReturnType<typeof createApplication>, publicBasePath?: string) {
  const registry=new AccountRegistry(resolve(dataDir,'accounts.sqlite'));
  const workspaces=new Map<string, {store:Store;services:ReturnType<typeof createApplication>;worker:ReturnType<typeof createWorkspaceWorker>}>();
  let stopping=false, lastCleanAt=0;

  function workspace(id: string) {
    if(stopping || !registry.active(id))throw new AppError('工作区当前不可用',503,'WORKSPACE_UNAVAILABLE');
    const existing=workspaces.get(id);
    if(existing)return existing;
    if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('Invalid workspace directory identity');
    const store=new Store(resolve(dataDir,'workspaces',id,'observer.sqlite'));
    try{
      const active=()=>registry.active(id);
      const services=createApplication({store,market:owner.market,memberId:id,publicBasePath,canDeliver:active});
      const runtime={store,services,worker:createWorkspaceWorker(store,services,active)};
      workspaces.set(id,runtime);
      return runtime;
    }catch(error){store.close();throw error;}
  }

  const app=createAccountGateway({registry,owner,member:id=>workspace(id).services});
  function pulse() {
    if(stopping)return;
    for(const id of registry.activeIds()){
      try{workspace(id).worker.pulse();}
      catch(error){console.error('[workspace]',error instanceof Error?error.name:'failed');}
    }
    if(Date.now()-lastCleanAt>=3_600_000){registry.cleanSessions();lastCleanAt=Date.now();}
  }
  function drain() {
    stopping=true;
    return Promise.allSettled([...workspaces.values()].map(runtime=>runtime.worker.drain()));
  }
  function close(){
    for(const runtime of workspaces.values()){runtime.worker.release();runtime.store.close();}
    registry.close();
  }
  return {app,pulse,drain,close};
}
