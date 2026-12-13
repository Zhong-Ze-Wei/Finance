import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.ts';
import { DEFAULT_SETTINGS, saveSettings } from './domain.ts';
import { checkRestore } from '../scripts/restore-check.ts';

test('restore drill preserves all metadata and pending delivery without running workers or disclosing secrets',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'restore-test-')),path=join(directory,'observer.sqlite');const store=new Store(path);
 try{
  const settings=structuredClone(DEFAULT_SETTINGS);settings.ai.apiKey='private-key-canary';saveSettings(store,settings);
  store.put('events',{id:'event',kind:'external',title:'test',body:'private-body-canary',occurredAt:'2026-11-17T00:00:00Z',channelIds:['mail'],evidence:{}});
  store.put('eventViews',{id:'event',read:true,archived:true,version:2,updatedAt:'2026-11-17T00:00:00Z'});
  store.put('deliveries',{id:'delivery',eventId:'event',channelId:'mail',status:'pending',attempts:0,nextAttemptAt:'2020-01-01T00:00:00Z'});
  store.put('meta',{id:'board',version:7,order:[],hiddenIds:[]});
  const before=store.db.prepare('SELECT * FROM records ORDER BY collection,id').all();
  const result=await checkRestore(path);
  assert.equal(result.ok,true);assert.equal(result.collections.eventViews,1);assert.equal(result.collections.deliveries,1);assert.equal(result.workersStarted,false);
  assert.doesNotMatch(JSON.stringify(result),/private-key-canary|private-body-canary/);
  assert.deepEqual(store.db.prepare('SELECT * FROM records ORDER BY collection,id').all(),before);
  store.db.exec('PRAGMA user_version=999');await assert.rejects(checkRestore(path),/schema version/);
 }finally{store.close();await rm(directory,{recursive:true,force:true});}
});
test('restore drill rejects corrupt snapshots instead of replacing or initializing them',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'restore-bad-')),path=join(directory,'bad.sqlite');
 try{await writeFile(path,'not a database',{mode:0o600});await assert.rejects(checkRestore(path));await assert.rejects(checkRestore(join(directory,'missing.sqlite')));}
 finally{await rm(directory,{recursive:true,force:true});}
});
