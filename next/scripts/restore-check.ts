import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { Store } from '../server/store.ts';
import { createApplication } from '../server/app.ts';
import { getBoard } from '../server/board.ts';

/** A restore drill, never an in-place restore. Starts no scheduler or delivery worker. */
export async function checkRestore(snapshot: string) {
  const source = new DatabaseSync(resolve(snapshot), {readOnly:true});
  let directory: string | undefined, store: Store | undefined;
  let server: ReturnType<ReturnType<typeof createApplication>['app']['listen']> | undefined;
  let outbound=0;
  const rows=(db:DatabaseSync)=>db.prepare('SELECT collection,id,value,updated_at FROM records ORDER BY collection,id').all();
  const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  try {
    assert.equal(Object.values(source.prepare('PRAGMA quick_check').get()!)[0],'ok','Snapshot integrity check failed');
    assert.equal(Number(Object.values(source.prepare('PRAGMA user_version').get()!)[0]),1,'Unsupported snapshot schema version');
    // The online backup API also safely handles an explicitly supplied live WAL source.
    directory=await mkdtemp(join(tmpdir(),'finance-restore-check-'));await chmod(directory,0o700);
    const restored=join(directory,'observer.sqlite');const reserved=await open(restored,'wx',0o600);await reserved.close();
    await backup(source,restored);
    const restoredRead=new DatabaseSync(restored,{readOnly:true});
    const expected=rows(restoredRead);restoredRead.close();
    assert.ok(expected.some(row=>row.collection==='settings'&&row.id==='app'),'Snapshot lacks application settings');
    store=new Store(restored);
    const beforeBoard=getBoard(store),token=randomBytes(32).toString('hex');
    const {app}=createApplication({store,token,measureHttp:false,serverAiKey:'',fetchImpl:(async()=>{outbound++;throw new Error('Outbound provider calls forbidden during restore drill');}) as typeof fetch});
    server=app.listen(0,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server!.once('listening',resolve);server!.once('error',reject);});
    const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    assert.equal((await fetch(`${origin}/dashboard`)).status,401,'Restored API must still require authentication');
    async function read(path:string) {
      const response=await fetch(origin+path,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(10000)});
      assert.equal(response.status,200,`Restore request failed: ${path.split('?')[0]}`);return response.json();
    }
    const dashboard=await read('/dashboard');
    assert.deepEqual(dashboard.board,beforeBoard,'Card order/hidden state must survive');
    assert.equal(dashboard.positions.length,store.list('positions').length);
    assert.equal(dashboard.rules.length,store.list('rules').length);
    assert.equal(dashboard.settings.ai.apiKey,'','AI key must remain redacted');
    await read('/events?limit=20&view=all');
    const instrument=store.list<{id:string}>('instruments')[0];
    if(instrument)await read(`/news/archive?instrumentId=${encodeURIComponent(instrument.id)}&limit=1`);
    const after=rows(store.db);
    assert.equal(digest(after),digest(expected),'Read-only recovery drill must preserve every record, including metadata and pending deliveries');
    assert.equal(outbound,0);
    const counts:Record<string,number>={};for(const row of after)counts[String(row.collection)]=(counts[String(row.collection)]||0)+1;
    return {ok:true,kind:'isolated-backup-restore-drill',schemaVersion:1,records:after.length,collections:counts,recordsDigest:digest(after),allRecordsUnchanged:true,cardLayoutPreserved:true,authenticationRequired:true,outboundRequests:outbound,workersStarted:false,sourceOpenedReadOnly:true};
  } finally {
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    store?.close();source.close();if(directory)await rm(directory,{recursive:true,force:true});
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(process.argv.length!==3){console.error('Usage: node scripts/restore-check.ts /private/path/snapshot.sqlite');process.exitCode=1;}
  else try{console.log(JSON.stringify(await checkRestore(process.argv[2]),null,2));}
  catch(error){console.error(`Restore drill failed: ${error instanceof Error?error.message:'unknown error'}`);process.exitCode=1;}
}
