import type { RequestHandler } from 'express';
import type {Rule,RuleState,Channel,Position} from '../shared/contracts.ts';
import {getSettings} from './domain.ts';
import { interactions,type Observation,type HealthDay,type RuleHealth } from '../shared/observation.ts';
import { screenStatus } from './discovery/subscriptions.ts';
import { changeLabels } from '../shared/subscriptions.ts';
import { dayMs,mainlandTime } from '../shared/mainland-session.ts';
import type { MarketBook } from './discovery/book.ts';
import type { Store } from './store.ts';

const buckets=[10,25,50,100,150,250,400,600,800,1000,1500,2000,3000,5000,8000,12000,20000,30000,60000,120000,300000];
const blank=(id:string):HealthDay=>({id,counters:{},latency:{}});
const pending=new WeakMap<Store,Map<string,HealthDay>>();
const previousFlush=new WeakMap<Store,number>();
const count=(d:HealthDay,k:string,n=1)=>{d.counters[k]=(d.counters[k]??0)+n;};
function duration(d:HealthDay,k:string,ms:number) {
  if(!Number.isFinite(ms) || ms<0)return;
  const v=d.latency[k]??=Array(buckets.length+1).fill(0);
  const i=buckets.findIndex(t=>t>=ms);
  v[i<0?buckets.length:i]++;
}
function merge(into:HealthDay,from:HealthDay) {
  for(const [k,n] of Object.entries(from.counters))count(into,k,n);
  for(const [k,h] of Object.entries(from.latency)) {
    const a=into.latency[k]??=Array(h.length).fill(0);
    h.forEach((n,i)=>a[i]+=n);
  }
}
export function flushObservation(store:Store,at=Date.now(),force=false) {
  const queue=pending.get(store);
  if(!queue?.size || (!force && at-(previousFlush.get(store)??0)<60_000))return;
  try {
    store.transaction(()=>{
      for(const item of queue.values()) {
        const current=store.get<HealthDay>('dailyObservations',item.id) ?? blank(item.id);
        merge(current,item);
        store.put('dailyObservations',current);
      }
      store.db.prepare("DELETE FROM records WHERE collection='dailyObservations' AND id<?").run(mainlandTime(at-89*dayMs).date);
    });
    previousFlush.set(store,at);
    queue.clear();
  }catch { /* Telemetry cannot prevent alerts or change the result of an HTTP request. */ }
}
export function observe(store:Store,at:number,counts:Record<string,number>,timings:Record<string,number>={}) {
  if(!store.db.isOpen)return;
  let map=pending.get(store);
  if(!map)pending.set(store,map=new Map());
  const id=mainlandTime(at).date;
  const item=map.get(id)??blank(id);
  for(const [k,n] of Object.entries(counts))if(Number.isFinite(n)&&n>=0)count(item,k,n);
  for(const [k,n] of Object.entries(timings))duration(item,k,n);
  map.set(id,item);
  if(map.size>3)map.delete(map.keys().next().value!);
  if(!store.db.isTransaction)flushObservation(store,at);
}
export function observeHTTP(store:Store,now:()=>Date):RequestHandler {
  return (req,res,next)=>{
    if (/^\/(?:observation|health|auth)(?:\/|$)/.test(req.path)) return next();
    const t=performance.now();
    // These labels are a fixed set. Never append URLs, payloads, identities or error text.
    const family=/^\/dashboard/.test(req.path)?'dashboard':/\/bars\b/.test(req.path)?'chart':/^\/(discovery|screens)\b/.test(req.path)?'discovery'
      :/\/interval$/.test(req.path)?'interval'
      :/\/research\/ask|\/interval\/ask|\/analy(?:ze|sis)/.test(req.path)?'qa':/^\/news/.test(req.path)?'news':/^\/instruments/.test(req.path)?'search':'other';
    const probe=req.get('X-Finance-Probe')==='1';
    let done=false;
    function finish(abort:boolean) {
      if(done)return;
      done=true;
      const ms=performance.now()-t;
      const status=abort?'abort':res.statusCode>=500?'5xx':res.statusCode>=400?'4xx':'ok';
      if(probe) {observe(store,+now(),{['probe.'+status]:1},{probe:ms});return;}
      observe(store,+now(),{http:1,['http.'+status]:1,['api.'+family]:1,
        bytes:Number(res.getHeader('Content-Length')||0)},{http:ms,[family]:ms});
    }
    res.once('finish',()=>finish(false));
    res.once('close',()=>finish(true));
    next();
  };
}
export function uiEnabled(store:Store) {
  return store.get<{enabled:boolean}>('prefs','usage')?.enabled===true;
}
export function clientObservation(store:Store,at:number,body:unknown) {
  if(!Array.isArray(body)||body.length>20||!uiEnabled(store))return false;
  for(const item of body) if(!item || typeof item!=='object' || !interactions.includes(item.kind) ||
    Object.keys(item).some(k=>k!=='kind' && k!=='ms') ||
    (item.ms!==undefined && !(Number.isInteger(item.ms) && item.ms>=0 && item.ms<=300000)))return false;
  for(const item of body)observe(store,at,{['ui.'+item.kind]:1},item.ms===undefined?{}:{['ui.'+item.kind]:item.ms});
  return true;
}
function summary(h:number[]) {
  const samples=h.reduce((a,b)=>a+b,0);
  function percentile(q:number) {
    let n=Math.ceil(samples*q);
    for(let i=0;i<h.length;i++) if((n-=h[i])<=0)return buckets[i]??null;
    return null;
  }
  return {samples,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99)};
}
function ruleHealth(store:Store):RuleHealth|undefined {
  const cfg=getSettings(store);
  if(cfg.demoMode)return;
  const rules=store.list<Rule>('rules').filter(r=>r.enabled);
  const email=new Set(store.list<Channel>('channels').filter(c=>c.enabled && c.kind==='email' && c.config.preview===false).map(c=>c.id));
  const positions=new Map(store.list<Position>('positions').map(p=>[p.id,p]));
  const heldIds=new Set([...positions.values()].map(p=>p.instrumentId));
  const health=store.list<{id:string;status?:string;error?:string}>('marketHealth');
  const blocked=new Set(health.filter(x=>x.status==='older_quote'||x.status==='no_trade'||x.status==='quote_error'||(!x.status&&x.error)).map(x=>x.id));
  const result:RuleHealth={enabled:rules.length,targets:new Set(rules.map(r=>r.positionId)).size,
    recordOnly:0,email:0,pollSeconds:cfg.pollSeconds,pollAt:store.get<{at:string}>('meta','poll')?.at,
    heartbeatAt:store.get<{lastTickAt:string}>('meta','scheduler')?.lastTickAt,
    outside:0,waitingReset:0,step:0,cooldown:0,completed:0,triggered:0,unobserved:0,
    blocked:0,olderQuotes:health.filter(x=>x.status==='older_quote'&&heldIds.has(x.id)).length};
  for(const rule of rules){
    if(!rule.channelIds.length)result.recordOnly++;
    if(rule.channelIds.some(id=>email.has(id)))result.email++;
    const p=positions.get(rule.positionId),state=store.get<RuleState>('ruleStates',rule.id);
    if(!p || blocked.has(p.instrumentId))result.blocked++;
    const valid=p && state && state.positionVersion===p.version && state.ruleVersion===rule.version && state.lastObservedAt &&
      state.previousValue!=null && state.previousMatched!=null;
    switch(valid?state.evaluation?.outcome:undefined) {
      case 'outside':result.outside++;break;
      case 'initial_inside':
      case 'waiting_reset':result.waitingReset++;break;
      case 'step_pending':result.step++;break;
      case 'cooldown':result.cooldown++;break;
      case 'completed':result.completed++;break;
      case 'triggered':result.triggered++;break;
      default:result.unobserved++;
    }
  }
  return result;
}
export function observation(store:Store,now:Date,days:number,market?:MarketBook): Observation {
  flushObservation(store,+now,true);
  const end=mainlandTime(+now).day,start=end-(days-1)*dayMs;
  const from=new Date(start-8*3600000).toISOString();
  const first=store.db.prepare("SELECT min(id) AS d FROM records WHERE collection='dailyObservations'").get()?.d;
  const map=new Map<string,HealthDay>();
  for(let t=start;t<=end;t+=dayMs) {
    const key=new Date(t).toISOString().slice(0,10);
    map.set(key,store.get<HealthDay>('dailyObservations',key) ?? blank(key));
  }
  const until=now.toISOString();
  // Use a cohort by event occurrence. Tests and preview deliveries stay separate.
  const rows=store.db.prepare(
    "SELECT json_extract(e.value,'$.occurredAt') day,json_extract(e.value,'$.kind') kind,"+
    "json_extract(e.value,'$.evidence.screenId') AS screen,json_array_length(e.value,'$.channelIds') channels,"+
    "json_extract(d.value,'$.status') status,json_extract(d.value,'$.acceptedAt') accepted,"+
    "json_extract(d.value,'$.attempts') attempts,e.id eid FROM records e LEFT JOIN records d ON d.collection='deliveries' "+
    "AND json_extract(d.value,'$.eventId')=e.id WHERE e.collection='events' AND json_extract(e.value,'$.occurredAt') BETWEEN ? AND ?"
  ).iterate(from,until);
  const seen=new Set<string>();
  for (const r of rows) {
    const when=Date.parse(String(r.day));
    if(!Number.isFinite(when))continue;
    const d=map.get(mainlandTime(when).date);
    if(!d)continue;
    if(!seen.has(String(r.eid))) {
      seen.add(String(r.eid));
      count(d,r.screen?'screenEvents':r.kind==='rule'?'triggers':r.kind==='test'?'tests':r.kind==='report'?'reports':'external');
      if(!r.channels && r.kind!=='test')count(d,'recordOnly');
      if(r.kind!=='test')count(d,'intended',Number(r.channels)||0);
    }
    if(r.kind==='test'||!r.status)continue;
    count(d,'delivery.'+r.status);
    if(r.status==='preview')continue;
    count(d,'deliveries');count(d,'attempts',Number(r.attempts)||0);
    if(r.accepted)duration(d,'accept',Date.parse(String(r.accepted))-when);
  }
  const jobs=store.db.prepare(
    "SELECT json_extract(value,'$.createdAt') day,json_extract(value,'$.completedAt') finish,json_extract(value,'$.status') state,"+
    "json_extract(value,'$.usage') usage,json_extract(value,'$.searchCalls') web FROM records WHERE collection='ai_receipts' "+
    "AND json_extract(value,'$.createdAt') BETWEEN ? AND ?"
  ).iterate(from,until);
  for(const job of jobs) {
    const when=Date.parse(String(job.day));
    if(!Number.isFinite(when))continue;
    const d=map.get(mainlandTime(when).date);
    if(!d)continue;
    count(d,'ai');count(d,'ai.'+job.state);count(d,'ai.search',Number(job.web)||0);
    if(job.finish)duration(d,'aiTask',Date.parse(String(job.finish))-when);
    if(job.usage) {
      const u=JSON.parse(String(job.usage));
      count(d,'ai.tokens',Number(u.total_tokens ?? ((u.input_tokens||u.prompt_tokens||0)+(u.output_tokens||u.completion_tokens||0))));
      count(d,'ai.metered');
    }
  }
  for(const r of store.db.prepare("SELECT substr(datetime(json_extract(value,'$.receivedAt'),'+8 hours'),1,10) day, json_extract(value,'$.status') status,count(*) n FROM records WHERE collection='newsItems' AND json_extract(value,'$.receivedAt') BETWEEN ? AND ? GROUP BY day,status").all(from,until)){
    const d=map.get(String(r.day));if(d){count(d,'news',Number(r.n));count(d,'news.'+r.status,Number(r.n));}
  }
  // Attribute a corrected screen to its last calculation for that trading
  // date and subscription version, never sum both drafts of the same list.
  const changes=store.db.prepare(
    "WITH latest AS (SELECT value,row_number() OVER(PARTITION BY json_extract(value,'$.screen'),json_extract(value,'$.day'),"+
    "substr(id,1,length(id)-length(json_extract(value,'$.snapshot'))-1) ORDER BY updated_at DESC,rowid DESC) rank "+
    "FROM records WHERE collection='screenChanges' AND json_extract(value,'$.at') BETWEEN ? AND ?) "+
    "SELECT substr(datetime(json_extract(value,'$.at'),'+8 hours'),1,10) AS date,json_extract(value,'$.mode') AS mode,"+
    "json_extract(value,'$.held') held,json_extract(value,'$.at') calculated,json_extract(value,'$.reviewedAt') reviewed,"+
    "json_extract(value,'$.changes') changes FROM latest WHERE rank=1"
  ).iterate(new Date(Date.parse(from)-7*dayMs).toISOString(),until);
  for(const r of changes) {
    const items=JSON.parse(String(r.changes??'[]'));
    const startAt=Date.parse(String(r.calculated)), finishAt=startAt+7*dayMs, review=Date.parse(String(r.reviewed));
    const hasChanges=r.mode!=='baseline' && items.length>0;
    const reviewed=Number.isFinite(review)&&review>=startAt&&review<=+now;
    // Assign review opportunities to the day their full seven-day window
    // expires. Newly published records cannot dilute the completed cohort.
    if(hasChanges && Number.isFinite(finishAt) && finishAt<=+now){
      const mature=map.get(mainlandTime(finishAt).date);
      if(mature){
        count(mature,'screen.due7d');
        if(reviewed && review<=finishAt)count(mature,'screen.reviewed7d');
      }
    }
    const d=map.get(String(r.date));
    if(!d)continue;
    if(hasChanges){
      count(d,'screen.changed');
      if(reviewed)count(d,'screen.reviewed');
    }
    count(d,'screen.runs');
    if(r.mode==='baseline'){count(d,'screen.baselines');continue;}
    if(r.mode==='correction')count(d,'screen.corrections');
    count(d,'screen.held',Number(r.held)||0);
    for(const change of items)if(Object.hasOwn(changeLabels,change.kind))count(d,'screen.'+change.kind);
  }
  if(market) {
    for(const row of market.db.prepare('SELECT started,finished,state FROM runs WHERE started BETWEEN ? AND ?').iterate(from,until)){
      const d=map.get(mainlandTime(Date.parse(String(row.started))).date);
      if(!d)continue;
      count(d,'market.checks');
      if(['ready','error','partial','running'].includes(String(row.state)))count(d,'market.'+row.state);
      if(row.finished)duration(d,'refresh',Date.parse(String(row.finished))-Date.parse(String(row.started)));
    }
  }
  const aggregate=blank('');
  for(const d of map.values()) {
    merge(aggregate,d);
    d.p95=Object.fromEntries(Object.entries(d.latency).map(([k,h])=>[k,summary(h).p95]));
  }
  const snapshot=market?.info();
  const screens={saved:0,active:0,blocked:0,waiting:0,current:0};
  for(const row of store.db.prepare("SELECT id FROM records WHERE collection='screens'").all()){
    screens.saved++;
    const status=screenStatus(store,String(row.id));
    if(!status?.active)continue;
    screens.active++;
    if(status.blocked)screens.blocked++;
    else if(!snapshot?.complete || status.snapshot!==snapshot.id)screens.waiting++;
    else screens.current++;
  }
  return {days,through:until,first:first?String(first):null,ui:uiEnabled(store),series:[...map.values()],totals:aggregate.counters,
    latency:Object.fromEntries(Object.entries(aggregate.latency).map(([k,h])=>[k,summary(h)])),
    rules:ruleHealth(store),screens,snapshot,refresh:market?.status(),sessions:market?.recent(days)??[]};
}
