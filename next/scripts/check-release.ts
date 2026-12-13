/** Private release checks. Compare hashes, never log user records or credentials. */
import {strict as assert} from 'node:assert';
import {readFile,writeFile} from 'node:fs/promises';
import {liveFingerprints,changedLiveFingerprints} from './live-baseline.ts';
import type {MarketInfo} from '../shared/discovery.ts';
import type {ScreenResult} from '../shared/screen.ts';
import {templates} from '../shared/screen.ts';
import {liveAppUrl} from './live-url.ts';

const [action,file]=process.argv.slice(2);
assert.ok(['before','after','preview'].includes(action) && (file||action==='preview'));
const origin=process.env.OBSERVER_URL??'http://127.0.0.1:3100';
const base=liveAppUrl(origin);
const loopback=base.protocol==='http:'&&base.hostname==='127.0.0.1';
const site=base.origin==='https://www.zz-home.site' && base.pathname==='/finance/';
assert.ok(!base.username&&!base.password&&(loopback||site),'Unrecognized Finance mount');
assert.ok(action!=='preview'||loopback);
const token=action==='preview'?undefined:process.env.API_TOKEN;
if(action!=='preview')assert.ok(token&&token.length>=24,'Management authentication required');
const endpoint=(p:string)=>liveAppUrl(origin,'api/v1/'+p);
async function request<T>(path:string,input?:unknown) {
  const response=await fetch(endpoint(path),{redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{...(token?{Authorization:'Bearer '+token}:{}),'X-Finance-Probe':'1',...(input?{'Content-Type':'application/json'}:{})},
    ...(input?{method:'POST',body:JSON.stringify(input)}:{})});
  assert.equal(response.status,200,'Unexpected HTTP result for '+path.split('?')[0]);
  return await response.json() as T;
}
if(token) {
  const denied=await fetch(endpoint('dashboard'),{redirect:'error',signal:AbortSignal.timeout(5000)});
  assert.equal(denied.status,401);
  await denied.body?.cancel();
}
const data=await request<Parameters<typeof liveFingerprints>[0]&{settings:{demoMode:boolean}}>('export');
assert.equal(data.settings.demoMode,false);
const fingerprints=liveFingerprints(data);
if(action==='before')await writeFile(file,JSON.stringify({fingerprints}),{mode:0o600,flag:'wx'});
if(action==='after')assert.deepEqual(changedLiveFingerprints(fingerprints,JSON.parse(await readFile(file,'utf8'))),[],
  'Watch list, rules or recipient configuration changed. Inspect before proceeding.');
const counts={watch:data.positions.length,rules:data.rules.length,channels:data.channels.length};
if(action==='before')console.log(JSON.stringify({stage:'before',...counts}));
else {
  if(token){
    for(const path of ['discovery/catalog','screens','observation']){
      const blocked=await fetch(endpoint(path),{redirect:'error',signal:AbortSignal.timeout(5000)});
      await blocked.body?.cancel();assert.equal(blocked.status,401);
    }
  }
  const catalog=await request<{latest:MarketInfo}>('discovery/catalog');
  const latest=catalog.latest;
  assert.ok(latest && latest.universe>=800);
  const result=await request<ScreenResult>('discovery/preview',{spec:templates[0].spec,snapshot:latest.id,page:1,size:3});
  assert.ok(result.groups.length>0 && result.info.id===latest.id);
  const report=await request<{days:number}>('observation?days=7');
  assert.equal(report.days,7);
  console.log(JSON.stringify({stage:action,...counts,day:latest.day,complete:latest.complete,universe:latest.universe,groups:result.total}));
}
