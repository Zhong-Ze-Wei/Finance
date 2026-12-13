/** Exercise an already trusted release archive against a temporary loopback
 * database. Use either a previous Git revision or a sealed historical archive
 * with its independently recorded digest to exercise the actual upgrade. */
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';

const [input,prior,digest]=process.argv.slice(2);
assert.ok(input && (!digest?(!prior||/^[0-9a-f]{7,40}$/.test(prior)):
  (prior?.endsWith('.tar.gz')&&/^[0-9a-f]{64}$/.test(digest))),
  'Pass <trusted release folder> [local prior commit | sealed prior archive and its expected SHA-256]');
const bundle=resolve(input);
const ops=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(ops,'../..');
execFileSync('python3',[join(ops,'prepare-release.py'),bundle,'--verify'],{stdio:'inherit'});
const manifest=JSON.parse(await readFile(join(bundle,'manifest.json'),'utf8'));
const base=await mkdtemp(join(tmpdir(),'finance-release-check-'));
const data=join(base,'data'),app=join(base,'candidate'),old=join(base,'prior');
const marketFile=join(data,'market.sqlite');
const token=randomBytes(32).toString('hex');
const baseline=join(base,'before.json');
const env={PATH:process.env.PATH,HOME:base,HOST:'127.0.0.1',PORT:'0',DEMO_MODE:'false',
  PUBLIC_BASE_PATH:'/finance',API_TOKEN:token,DATA_DIR:data,FINANCE_MARKET_AUTO:'false'};
const run=(...args)=>execFileSync(process.execPath,args,{cwd:app,env,timeout:30000,encoding:'utf8'});
const fromApp=path=>import(pathToFileURL(join(app,path)).href);

async function serve(cwd,test) {
  const server=spawn(process.execPath,['server/index.ts'],{cwd,env,stdio:['ignore','pipe','inherit']});
  const exit=once(server,'exit');
  try {
    let out='';
    server.stdout.on('data',chunk=>out+=chunk);
    for(let i=0;i<200 && !out.includes('Mode:') && server.exitCode===null;i++)await delay(50);
    const url=out.match(/Local: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    assert.ok(url,'No loopback endpoint from the application');
    env.OBSERVER_URL=url;
    await test(url);
  }finally{
    if(server.exitCode===null)server.kill('SIGTERM');
    const timer=setTimeout(()=>server.kill('SIGKILL'),30000).unref();
    const [code]=await exit;
    clearTimeout(timer);
    assert.equal(code,0,'Graceful service shutdown required');
  }
}

try {
  await Promise.all([mkdir(app),mkdir(data)]);
  execFileSync('tar',['-xzf',join(bundle,'release.tar.gz'),'-C',app]);
  const deps=join(root,'node_modules');
  await symlink(deps,join(app,'node_modules'),'dir');
  if(prior){
    await mkdir(old);
    if(digest){
      const source=join(base,'prior.tar.gz');
      const contents=await readFile(resolve(prior));
      assert.equal(createHash('sha256').update(contents).digest('hex'),digest,'Unexpected prior release digest');
      await writeFile(source,contents,{mode:0o600,flag:'wx'});
      execFileSync('python3',[join(ops,'seal-release.py'),'verify',source]);
      execFileSync('tar',['-xzf',source,'-C',old]);
      const index=await readFile(join(old,'dist/index.html'),'utf8');
      console.log('Checked prior archive',digest.slice(0,12),index.match(/index-[\w-]+\.js/)?.[0]);
    }else{
      const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
      const prefix=git('rev-parse','--show-prefix').replace(/\/$/,'');
      const tree=prior+(prefix?':'+prefix:'');
      const source=join(base,'prior.tar');
      git('-C',git('rev-parse','--show-toplevel'),'archive','--format=tar','--output='+source,tree,'server','shared','package.json','package-lock.json');
      execFileSync('tar',['-xf',source,'-C',old]);
    }
    assert.deepEqual(await readFile(join(old,'package-lock.json')),await readFile(join(app,'package-lock.json')),'Use identical locked runtime dependencies for the offline rehearsal');
    await symlink(deps,join(old,'node_modules'),'dir');
  }
  await copyFile(join(bundle,'market.sqlite'),marketFile);
  const {MarketBook}=await fromApp('server/discovery/book.ts');
  const {Store}=await fromApp('server/store.ts');
  const {createPosition,getSettings,saveSettings,validateRule}=await fromApp('server/domain.ts');
  const {watchInstrument,templates}=await fromApp('shared/screen.ts');
  const {mainlandTime,mainlandLastClosedDate}=await fromApp('shared/mainland-session.ts');
  const {toBar}=await fromApp('server/discovery/sources.ts');
  const market=new MarketBook(marketFile);
  const seed=market.snapshot();
  const store=new Store(join(data,'observer.sqlite'));
  try{
    assert.equal(seed.info.id,manifest.seed.id);
    const settings=getSettings(store);
    settings.reportEnabled=settings.ai.enabled=settings.news.enabled=false;
    saveSettings(store,settings);
    const ids=[];
    for(const code of ['510300','512480']){
      const row=seed.rows.find(r=>r.code===code);
      assert.ok(row?.available,'Release check requires the reference funds');
      const instrument=watchInstrument(row);
      store.put('instruments',instrument);
      const position=createPosition({holdingEnabled:false},instrument.id);
      store.put('positions',position);
      ids.push(position.id);
      const bars=market.packet(instrument.priceId).history.value.rows.slice(-300).map(toBar);
      store.put('bars',{id:instrument.id,bars,fetchedAt:new Date().toISOString(),closingSession:seed.info.day});
      store.put('quotes',{id:instrument.id,instrumentId:instrument.id,price:String(row.values.price),
        currency:'CNY',asOf:bars.at(-1).time,receivedAt:new Date().toISOString(),source:'收盘',quality:'stale'});
    }
    store.put('meta',{id:'board',version:2,order:ids.reverse(),hiddenIds:[ids[1]]});
    store.put('rules',validateRule({positionId:ids[0],threshold:'0.1',operator:'below',channelIds:[]}));
    store.put('meta',{id:'poll',at:new Date().toISOString()});
    market.set('calendarChecked',mainlandTime(Date.now()).date);
    // The worker may check the cached close only. Never update an older
    // release by querying a live provider during a deployment rehearsal.
    const current=mainlandLastClosedDate(Date.now());
    if(seed.info.complete && current===seed.info.day && !seed.info.problems.length &&
        market.get('verified')===current && market.get('reviewed')===current &&
        mainlandLastClosedDate(Date.now()+120000)===current &&
        mainlandTime(Date.now()+120000).date===market.get('calendarChecked'))env.FINANCE_MARKET_AUTO='true';
  }finally{market.close();store.close();}
  console.log(run(join(ops,'check-data-compatibility.mjs'),app).trim());
  await serve(prior?old:app,async()=>console.log(run('scripts/check-release.ts','before',baseline).trim()));
  await serve(app,async url=>{
    const page=await fetch(url+'/');
    assert.ok((await page.text()).includes('/finance/assets/'+manifest.asset));
    console.log(run('scripts/check-release.ts','after',baseline).trim());
    const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
    const call=(path,options={})=>fetch(url+'/api/v1/'+path,{headers,...options,signal:AbortSignal.timeout(12000)});
    const added=await call('screens',{method:'POST',body:JSON.stringify({name:'本地复原演练',spec:templates[0].spec})});
    assert.equal(added.status,201);
    const bars=await (await call('market/instruments/510300/bars')).json();
    assert.ok(bars.candles.length>2400);
    const health=await (await call('dashboard')).json();
    assert.equal(health.board.hiddenIds.length,1);
    assert.equal(health.deliveries.length,0);
    console.log(JSON.stringify({authenticated:true,candles:bars.candles.length,rssMiB:Math.round(health.health.memoryRss/1048576)}));
    const result=JSON.parse(run('scripts/backup.ts','--workspace-snapshot',join(base,'snapshot')));
    assert.ok(result.ok && result.market);
    const drill=JSON.parse(run('scripts/restore-check.ts',join(base,'snapshot','observer.sqlite')));
    assert.ok(drill.ok && drill.allRecordsUnchanged && drill.cardLayoutPreserved && drill.collections.screens===1 && !drill.outboundRequests);
  });
  const check=new MarketBook(join(base,'snapshot','market.sqlite'));
  try{
    assert.equal(check.info().id,manifest.seed.id);
    if(env.FINANCE_MARKET_AUTO==='true')assert.equal(check.runSummary()[0]?.state,'ready');
    console.log(JSON.stringify({snapshotPreserved:true,workspacePreserved:true,worker:check.runSummary()[0]?.state??'off',restored:true}));
  }finally{check.close();}
  if(prior)await serve(old,async()=>{
    const result=JSON.parse(run('scripts/check-release.ts','before',join(base,'rollback.json')));
    assert.equal(result.watch,2);
    assert.equal(result.rules,1);
    assert.deepEqual(await readFile(baseline),await readFile(join(base,'rollback.json')));
    console.log('Prior revision rollback checked on scratch database.');
  });
}finally{await rm(base,{recursive:true,force:true});}
