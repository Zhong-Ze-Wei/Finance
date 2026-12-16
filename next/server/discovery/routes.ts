import { observe } from '../observation.ts';
import { reviewChange,runSubscription,saveSubscription,screenStatus,viewSubscription } from './subscriptions.ts';
import type { ScreenChange } from '../../shared/subscriptions.ts';
import { randomUUID } from 'node:crypto';
import { Router,type Request,type Response } from 'express';
import { categories,factors,venues } from '../../shared/discovery.ts';
import { opportunityTemplates,templates,type SavedScreen } from '../../shared/screen.ts';
import { packChartCandles } from '../../shared/chart-wire.ts';
import { AppError,getSettings } from '../domain.ts';
import type { Store } from '../store.ts';
import type { MarketBook } from './book.ts';
import { symbolFor,toBar,validDay } from './sources.ts';
import { readSpec,text,integer,object } from './spec.ts';
import { screen } from './screener.ts';
import { fundActionCoverage } from '../strategy-fund-actions.ts';

type Send = (req:Request,res:Response,data:unknown)=>Promise<void>;
export type DiscoveryOptions={book:MarketBook;store:Store;now:()=>Date;send:Send};
export function getScreen(store:Store,id:string) {
  const record=store.get<SavedScreen>('screens',id);
  if(!record)throw new AppError('筛选不存在',404);
  return record;
}
export function discoveryRoutes({book,store,now,send}:DiscoveryOptions) {
  const api=Router();
  const previews=new Map<string,{spec:SavedScreen['spec'];snapshot:string;expires:number}>();
  function data(id?:unknown) {
    if(id!==undefined && (typeof id!=='string' || !id || id.length>80))throw new AppError('快照编号无效');
    const snapshot=book.snapshot(id);
    if(!snapshot) throw new AppError(id?'找不到指定快照':'收盘数据正在准备中，稍后可查看首批结果。',id?404:503,'MARKET_WARMING');
    return snapshot;
  }
  function preview(req:Request,res:Response,spec:SavedScreen['spec'],opportunity?:string) {
    const snapshot=data(req.body?.snapshot);
    const page=integer(req.body?.page??1,1,2000);
    const size=integer(req.body?.size??12,1,48);
    const runId=randomUUID();
    for(const [id,p] of previews)if(p.expires<=+now())previews.delete(id);
    while(previews.size>=24)previews.delete(previews.keys().next().value!);
    previews.set(runId,{spec,snapshot:snapshot.info.id,expires:+now()+600000});
    const result=screen(book,snapshot,spec);
    const response=result.page(runId,page,size,!!opportunity);
    if(opportunity){
      const counts=Object.fromEntries(opportunityTemplates.map(t=>[t.id,t.id===opportunity?response.total:
        screen(book,snapshot,{...t.spec,query:spec.query}).groups.length]));
      return send(req,res,{...response,counts});
    }
    // Count computations, not people. Further pages and release probes do
    // not add another sample. Only aggregate counts leave the screener.
    if(page===1 && req.get('X-Finance-Probe')!=='1')observe(store,+now(),{
      'screen.previews':1,'screen.empty':Number(response.total===0),
      'screen.eligible':response.eligible,'screen.unknown':response.unknown,'screen.matched':response.matched,
    });
    return send(req,res,response);
  }
  api.use(['/discovery','/market/instruments','/screens'],(_req,_res,next)=>{
    if(getSettings(store).demoMode)throw new AppError('请使用正式工作区查看真实 ETF 数据。',409);
    next();
  });
  api.get('/discovery/catalog',async(req,res)=>send(req,res,{
    schema:'etf/1',factors,venues,categories,templates,latest:book.info()??null,status:book.status(),sessions:book.recent(45),
  }));
  api.post('/discovery/opportunities',async(req,res)=>{
    const body=object(req.body,['strategy','query','snapshot','page','size']);
    const preset=opportunityTemplates.find(t=>t.id===body.strategy);
    if(!preset)throw new AppError('未知的发现策略');
    integer(body.size,1,6);
    await preview(req,res,{...preset.spec,query:text(body.query??'',60,true)},preset.id);
  });
  api.post('/discovery/preview',async(req,res)=>{
    object(req.body,['spec','snapshot','page','size']);
    await preview(req,res,readSpec(req.body.spec));
  });
  api.get('/discovery/runs/:run/explain/:code',(req,res)=>{
    const saved=previews.get(req.params.run);
    if(!saved || saved.expires<=+now())throw new AppError('预览已到期，请重新筛选',410);
    const result=screen(book,data(saved.snapshot),saved.spec).explain(req.params.code);
    if(!result)throw new AppError('产品不在该快照中',404);
    res.json(result);
  });
  api.get('/market/instruments/:code',async(req,res)=>{
    const snapshot=data(req.query.snapshot);
    const row=snapshot.rows.find(r=>r.code===req.params.code);
    if(!row)throw new AppError('产品不在该快照中',404);
    const related=row.benchmark?snapshot.rows.filter(r=>r.benchmark===row.benchmark && r.code!==row.code)
      .sort((a,b)=>(b.values.med20??0)-(a.values.med20??0) || a.code.localeCompare(b.code)):[];
    await send(req,res,{row,related,info:snapshot.info});
  });
  api.get('/market/instruments/:code/bars',async(req,res)=>{
    const row=data().rows.find(r=>r.code===req.params.code);
    if(!row)throw new AppError('标的不在沪深股票 ETF 池中',404);
    const packet=book.packet(symbolFor(row.code));
    const {from,to,basis='raw'}=req.query;
    if((from!==undefined && (typeof from!=='string'||!validDay(from))) || (to!==undefined && (typeof to!=='string'||!validDay(to))) ||
      (from && to && from>to) || !['raw','adjusted'].includes(String(basis)) || typeof basis!=='string')throw new AppError('请检查区间与价格口径');
    const history=basis==='adjusted'?packet.adjusted:packet.history;
    if(!history?.value.rows.length)throw new AppError('暂时缺少该价格口径的历史数据。',409);
    const first=packet.profile?.value.established??'';
    const series=history.value.rows.filter(r=>r.day>=first && (!from || r.day>=from) && (!to || r.day<=to)).map(toBar);
    const bars=packet.history?.value.rows.filter(r=>r.day>=first).map(toBar)??[];
    const actions=fundActionCoverage(row.code,packet.actions?.value??null,bars,bars.at(-1)?.sessionDate??'');
    await send(req,res,{candles:packChartCandles(series),basis,source:history.value.source??'eastmoney',receivedAt:history.received,actions});
  });
  api.get('/screens',async(req,res)=>{
    const items=store.list<SavedScreen>('screens',{newestFirst:true});
    if(req.query.summary==='waiting'){
      const snapshot=book.snapshot();
      return send(req,res,items.map(s=>{
        const tracking=screenStatus(store,s.id);
        const view=tracking?viewSubscription(store,s.id):undefined;
        // Only simple, single-product watches have independent milestones.
        // Never flatten OR, ranking or time-window logic into a checklist.
        const q=s.spec.where;
        const simple=!s.spec.group && /^\d{6}$/.test(s.spec.query) && !s.spec.top &&
          !s.spec.formulas.length && 'all' in q && q.all.length>0 && q.all.every(c=>'field' in c);
        const progress=simple && snapshot?screen(book,snapshot,s.spec).explain(s.spec.query):undefined;
        return {...s,tracking,progress,progressDay:progress?snapshot?.info.day:undefined,
          recent:view?.latest?.changes.slice(0,3),note:view?.note,due:view?.due};
      }));
    }
    await send(req,res,req.query.summary==='1'?items.map(s=>({...s,tracking:screenStatus(store,s.id)})):items);
  });
  api.post('/screens',(req,res)=>{
    if(store.list('screens').length>=40)throw new AppError('每个工作区最多保存 40 套条件');
    const body=object(req.body,['name','spec','subscription']);
    const created=now().toISOString();
    const item:SavedScreen={id:randomUUID(),name:text(body.name),spec:readSpec(body.spec),createdAt:created,updatedAt:created,version:1};
    store.transaction(()=>{
      if(body.subscription!==undefined){
        const duplicate=store.list<SavedScreen>('screens').some(s=>JSON.stringify(s.spec)===JSON.stringify(item.spec));
        if(duplicate)throw new AppError('相同条件已保存，请到「我的等待」查看。',409);
      }
      store.put('screens',item);
      if(body.subscription!==undefined){
        const at=now(),sub=saveSubscription(store,item,body.subscription,at);
        if(!sub.enabled)throw new AppError('请确认跟踪方式');
        runSubscription(book,store,sub,at);
      }
    });
    res.status(201).json(item);
  });
  api.patch('/screens/:id',(req,res)=>{
    const prior=getScreen(store,req.params.id);
    const body=object(req.body,['name','spec','version']);
    if(prior.version!==body.version)throw new AppError('此筛选已在其他页面修改，请刷新。',409);
    const next={...prior,name:text(body.name),spec:readSpec(body.spec),version:prior.version+1,updatedAt:now().toISOString()};
    store.transaction(()=>{
      store.put('screenVersions',{...prior,id:prior.id+':'+prior.version});
      store.put('screens',next);
      store.remove('screenSubscriptions',prior.id);
      store.remove('screenState',prior.id);
    });
    res.json(next);
  });
  api.get('/screens/:id/versions',(req,res)=>{
    const current=getScreen(store,req.params.id);
    const history=store.list<SavedScreen>('screenVersions',{newestFirst:true}).filter(v=>v.id.startsWith(current.id+':'));
    res.json([current,...history.map(v=>({...v,id:current.id}))]);
  });
  api.delete('/screens/:id',(req,res)=>{
    const prior=getScreen(store,req.params.id);
    if(String(prior.version)!==req.query.version)throw new AppError('条件版本已发生变化',409);
    store.transaction(()=>{
      for(const c of ['screens','screenSubscriptions','screenState'])store.remove(c,prior.id);
      store.db.prepare("DELETE FROM records WHERE collection='screenChanges' AND json_extract(value,'$.screen')=?").run(prior.id);
      for(const v of store.list<SavedScreen>('screenVersions'))if(v.id.startsWith(prior.id+':'))store.remove('screenVersions',v.id);
    });
    res.json({ok:true});
  });
  api.post('/screens/:id/runs',async(req,res)=>{await preview(req,res,getScreen(store,req.params.id).spec);});
  api.get('/screens/:id/subscription',(req,res)=>{
    const s=getScreen(store,req.params.id);
    res.json(viewSubscription(store,s.id));
  });
  api.put('/screens/:id/subscription',(req,res)=>{
    const s=getScreen(store,req.params.id);
    const at=now();
    store.transaction(()=>{
      const sub=saveSubscription(store,s,req.body,at);
      if(sub.enabled)runSubscription(book,store,sub,at);
    });
    res.json(viewSubscription(store,s.id));
  });
  api.put('/screens/:id/changes/:record/review',(req,res)=>{
    const s=getScreen(store,req.params.id);
    object(req.body??{},[]);
    res.json(reviewChange(store,s.id,text(req.params.record,180),now()));
  });
  api.get('/screens/:id/changes',async(req,res)=>{
    const s=getScreen(store,req.params.id);
    const history=store.db.prepare("SELECT value FROM records WHERE collection='screenChanges' AND json_extract(value,'$.screen')=? ORDER BY updated_at DESC,rowid DESC LIMIT 31")
      .all(s.id).map(r=>JSON.parse(String(r.value)) as ScreenChange);
    await send(req,res,history);
  });
  return api;
}
