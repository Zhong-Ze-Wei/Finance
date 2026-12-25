import { randomUUID } from 'node:crypto';
import type { Channel, Delivery, StoreLike } from '../shared/contracts.ts';
import { benchmark, levelHit, reference, type IndexPlan, type IndexTape, type LevelInput, type PlanInput } from '../shared/index-plans.ts';
import { AppError, decimal, getSettings } from './domain.ts';
import { indexQuotes, observationTime, sameSession } from './index-quotes.ts';
import { enqueueEvent } from './notifications.ts';

function readLevel(input:LevelInput) {
  if(!input || (input.direction!=='up' && input.direction!=='down') || !/^\d{1,8}(\.\d{1,2})?$/.test(String(input.point)))
    throw new AppError('请输入有效点位，最多保留两位小数。');
  const point=decimal(input.point,'指数点位',{positive:true});
  const amount=input.amount===undefined||input.amount===''?undefined:decimal(input.amount,'计划金额',{positive:true});
  if(amount && !/^\d{1,12}(\.\d{1,2})?$/.test(amount))throw new AppError('计划金额最多 12 位整数、2 位小数。');
  return {id:randomUUID(),point,direction:input.direction,...(amount && {amount})};
}
function usable(tape:IndexTape,basis:IndexPlan['basis'],time:number) {
  if(sameSession(tape,time))return reference(tape,basis,time);
}
export function indexAlerts(store:StoreLike,now:()=>Date,fetchImpl?:typeof fetch,active=()=>true) {
  const quote=indexQuotes(fetchImpl);
  const get=(id:string)=>store.get<IndexPlan>('indexPlans',id);
  const list=()=>store.list<IndexPlan>('indexPlans');
  function ready() {
    if(getSettings(store).demoMode||!active())throw new AppError('当前工作区无法启用指数提醒。',409);
  }
  function check(id:string,version:unknown) {
    const previous=get(id);
    if(!benchmark(id)||version!==(previous?.version??0))throw new AppError('计划已更新，请重新核对。',409,'VERSION_CONFLICT');
    return previous;
  }
  function plans() {
    return list().map(plan=>({...plan,levels:plan.levels.map(level=>{
      if(!level.hit || !plan.channelId)return level;
      const receipt=store.get<Delivery>('deliveries',level.hit.eventId+':'+plan.channelId);
      return {...level,hit:{...level.hit,delivery:receipt?.status}};
    })}));
  }
  async function board(codes:unknown) {
    if(!Array.isArray(codes)||codes.length>24 || !codes.every(code=>typeof code==='string' && benchmark(code)))
      throw new AppError('请核对指数代码。');
    const all=new Set<string>([...codes,...list().map(plan=>plan.id)]);
    const tapes=await Promise.all([...all].map(code=>quote(code,now)));
    return {plans:plans(),tapes};
  }
  async function save(code:string,input:PlanInput) {
    ready();
    const index=benchmark(code);
    if(!index || !input || !Array.isArray(input.levels) || input.levels.length<1 || input.levels.length>8 ||
       !(input.basis==='close' || input.basis==='market' && index.realtime))
      throw new AppError('请选择行情口径，每个指数可设 1 至 8 档。');
    const levels=input.levels.map(readLevel);
    if(new Set(levels.map(l=>l.point)).size!==levels.length)throw new AppError('同一点位只需保留一档。');
    check(code,input.version);
    const tape=await quote(code,now);
    return store.transaction(()=>{
      ready();
      const previous=check(code,input.version);
      const at=now();
      const reading=usable(tape,input.basis,+at);
      if(!reading)throw new AppError('行情待更新，暂不能启用。',409,'INDEX_STALE');
      if(levels.some(level=>levelHit(reading.price,level)))throw new AppError('有档位已经达到，请按当前点位修改方向或数值。',409,'ALREADY_HIT');
      if(input.channelId!==undefined) {
        const channel=typeof input.channelId==='string' && store.get<Channel>('channels',input.channelId);
        if(!channel || !channel.enabled || channel.kind!=='email' || channel.version!==input.channelVersion)
          throw new AppError('邮件渠道已变化，请重新选择。',409,'CHANNEL_CHANGED');
      }
      const armedAt=new Date(Math.max(+at,observationTime(code,reading.asOf))).toISOString();
      return store.put<IndexPlan>('indexPlans',{id:code,generation:randomUUID(),armedAt,
        basis:input.basis,version:Math.max(+at,(previous?.version??0)+1),enabled:true,
        ...(input.channelId && {channelId:input.channelId,channelVersion:input.channelVersion}),
        levels,updatedAt:at.toISOString()});
    });
  }
  function disable(code:string,version:unknown,remove=false) {
    return store.transaction(()=>{
      const plan=check(code,version);
      if(!plan)throw new AppError('没有这个指数的计划。',404);
      if(remove)store.remove('indexPlans',code);
      else store.put('indexPlans',{...plan,version:plan.version+1,enabled:false,updatedAt:now().toISOString()});
      return {ok:true};
    });
  }
  function evaluate(version:number,tape:IndexTape) {
    return store.transaction(()=>{
      const at=now();
      const plan=get(tape.id);
      if(!plan?.enabled || plan.version!==version || !active() || getSettings(store).demoMode)return;
      const reading=usable(tape,plan.basis,+at);
      if(!reading || observationTime(plan.id,reading.asOf)<=Date.parse(plan.armedAt))return;
      const hits=plan.levels.filter(l=>!l.hit && levelHit(reading.price,l));
      if(!hits.length)return;
      const index=benchmark(plan.id)!;
      const eventId='index:'+plan.generation+':'+plan.version;
      const title=index.name+' · '+(hits.length>1?hits.length+' 档到达':'到达 '+hits[0].point+' 点');
      const stamp=reading.asOf.length===10?reading.asOf+' 收盘':new Date(Date.parse(reading.asOf)+8*3600000).toISOString().slice(0,19).replace('T',' ')+' 北京时间';
      enqueueEvent(store,{id:eventId,kind:'index',title,
        body:[index.fullName+'（'+index.code+'）',stamp+' · '+reading.price+' 点',
          ...hits.map(level=>(level.direction==='down'?'跌至 ':'涨至 ')+level.point+' 点'+(level.amount?' · 计划 '+level.amount+' 元':'')),
          '仅作到点提醒，不会自动交易。场外基金请以实际确认净值为准。'].join('\n'),
        occurredAt:at.toISOString(),channelIds:plan.channelId?[plan.channelId]:[],
        evidence:{indexCode:index.code,generation:plan.generation,channelVersion:plan.channelVersion,reading,levels:hits}});
      for(const hit of hits)hit.hit={...reading,eventId};
      store.put('indexPlans',{...plan,version:plan.version+1,updatedAt:at.toISOString()});
    });
  }
  async function tick(running=()=>true) {
    if(!running() || !active() || getSettings(store).demoMode)return;
    const due=list().filter(plan=>plan.enabled && plan.levels.some(l=>!l.hit));
    const results=await Promise.allSettled(due.map(async p=>{
      const tape=await quote(p.id,now);
      if(running())evaluate(p.version,tape);
    }));
    if(results.some(r=>r.status==='rejected'))throw new Error('INDEX_EVALUATION_FAILED');
  }
  return {board,save,disable,plans,tick};
}
