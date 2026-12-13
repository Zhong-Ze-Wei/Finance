import { createHash } from 'node:crypto';
import type { Channel,Delivery,EventRecord } from '../../shared/contracts.ts';
import type { SavedScreen } from '../../shared/screen.ts';
import { rowKey } from '../../shared/screen.ts';
import { changeLabels,deliveryModes,type ChangeType,type Difference,type ScreenChange,type Subscription,type SubscriptionView,type ScreenStatus } from '../../shared/subscriptions.ts';
import { dayMs,mainlandTime } from '../../shared/mainland-session.ts';
import { AppError,getSettings } from '../domain.ts';
import { enqueueEvent } from '../notifications.ts';
import type { Store } from '../store.ts';
import { integer,invalid,object } from './spec.ts';
import { screen,type Run } from './screener.ts';
import type { MarketBook } from './book.ts';

type Member={key:string;code:string;name:string;count:number;unknown?:boolean};
type Baseline={day:string;members:Member[];unknown:string[]};
type State={
  id:string;specVersion:number;subscription:number;day:string;snapshot:string;members:Member[];
  unknown:string[];uncertainCodes?:string[];prior?:Baseline;latest:ScreenChange;pending:ScreenChange[];due?:string;note?:string;
};
function activeChannels(store:Store,row:Subscription) {
  if(row.mode==='record')return true;
  return !!row.channelIds.length && row.channelIds.every(id=>{
    const c=store.get<Channel>('channels',id);
    return c?.enabled && c.version===row.versions[id] && !(c.kind==='email' && c.config.preview!==false);
  });
}
export function viewSubscription(store:Store,id:string):SubscriptionView {
  const subscription=store.get<Subscription>('screenSubscriptions',id);
  const state=store.get<State>('screenState',id);
  const blocked=!!subscription?.enabled && !activeChannels(store,subscription);
  const latest=state?.latest && (store.get<ScreenChange>('screenChanges',state.latest.id)??state.latest);
  return {subscription,latest,blocked,due:state?.due,note:blocked?'渠道已变更或停用，请重新确认收件人。':state?.note};
}
// An opt-in summary for the saved list, without returning any member list,
// recipient or notification configuration.
export function screenStatus(store:Store,id:string):ScreenStatus|undefined {
  const sub=store.get<Subscription>('screenSubscriptions',id);
  if(!sub)return;
  const blocked=sub.enabled && !activeChannels(store,sub);
  const row=store.db.prepare("SELECT json_extract(value,'$.latest.id') record,json_extract(value,'$.snapshot') snapshot,json_extract(value,'$.latest.day') day, json_extract(value,'$.latest.mode') phase, "+
    "json_extract(value,'$.latest.matched') matched,json_extract(value,'$.latest.held') held,json_array_length(value,'$.latest.changes') changed "+
    "FROM records WHERE collection='screenState' AND id=?").get(id);
  const reviewed=!!(row?.changed && store.db.prepare("SELECT 1 FROM records WHERE collection='screenChanges' AND id=? AND json_extract(value,'$.reviewedAt') IS NOT NULL").get(String(row.record)));
  return {mode:sub.mode,active:sub.enabled,blocked,...(row&&{day:String(row.day),snapshot:String(row.snapshot),reviewed,phase:row.phase as ScreenChange['mode'],
    matched:Number(row.matched),held:Number(row.held),changed:Number(row.changed)})};
}
// An explicit acknowledgement belongs to one revision only. Leave the
// publication order intact so reviewing an old entry cannot replace a newer
// correction in reports or move it to the front of history.
export function reviewChange(store:Store,screen:string,record:string,at:Date) {
  return store.transaction(()=>{
    const saved=store.get<ScreenChange>('screenChanges',record);
    if(!saved || saved.screen!==screen)throw new AppError('找不到该筛选的变化记录',404);
    if(saved.mode==='baseline'||!saved.changes.length)throw new AppError('这条记录没有需要复核的变化',409);
    if(saved.reviewedAt)return {reviewedAt:saved.reviewedAt};
    const reviewedAt=at.toISOString();
    if(reviewedAt<saved.at)throw new AppError('记录时间尚未到达，请稍后重试',409);
    store.db.prepare("UPDATE records SET value=json_set(value,'$.reviewedAt',?) WHERE collection='screenChanges' AND id=?").run(reviewedAt,record);
    return {reviewedAt};
  });
}
export function saveSubscription(store:Store,s:SavedScreen,input:unknown,now:Date) {
  const data=object(input,['version','screenVersion','enabled','mode','channelIds','changes','afterDays','hour','quiet','versions']);
  const old=store.get<Subscription>('screenSubscriptions',s.id);
  if(data.screenVersion!==s.version || (old?.version??0)!==data.version)throw new AppError('筛选或通知配置已变更，请重新打开。',409);
  if(typeof data.enabled!=='boolean'||typeof data.quiet!=='boolean'||typeof data.mode!=='string'||!Object.hasOwn(deliveryModes,data.mode))invalid('请选择提醒方式');
  const mode=data.mode as Subscription['mode'];
  if(!Array.isArray(data.changes) || !data.changes.length || data.changes.length>6 ||
    data.changes.some(k=>typeof k!=='string'||!Object.hasOwn(changeLabels,k)))invalid('请至少选择一种有效的变化');
  if(!Array.isArray(data.channelIds) || data.channelIds.length>8 || data.channelIds.some(k=>typeof k!=='string'||k.length>100))invalid('渠道选择无效');
  const channelIds:string[]=data.enabled && mode!=='record'?[...new Set<string>(data.channelIds)]:[];
  if(data.enabled && mode!=='record' && !channelIds.length)invalid('请选择可用的通知渠道，或改为只记录');
  const versions:Record<string,number>={};
  for(const id of channelIds) {
    const c=store.get<Channel>('channels',id);
    if(!c?.enabled || (c.kind==='email' && c.config.preview!==false))invalid('所选渠道尚未启用正式发送');
    const displayed=object(data.versions,channelIds)[id];
    if(displayed!==c.version)throw new AppError('收件配置已经改变，请重新核对。',409);
    versions[id]=c.version;
  }
  const sub:Subscription={id:s.id,screenVersion:s.version,enabled:data.enabled,mode,changes:data.changes as ChangeType[],channelIds,versions,
    version:(old?.version??0)+1,updatedAt:now.toISOString(),afterDays:integer(data.afterDays,2,60),hour:integer(data.hour,0,23),quiet:data.quiet};
  store.transaction(()=>{
    store.put('screenSubscriptions',sub);
    store.remove('screenState',s.id);
  });
  return sub;
}

export function compareRun(run:Run,prev:Baseline|undefined,sub:Subscription,at:Date,universe:Map<string,string>) {
  const prior=new Map((prev?.members??[]).map(m=>[m.key,m]));
  const previousUnknown=new Set(prev?.unknown);
  const members:Member[]=[],changes:Difference[]=[];
  let stayed=0,held=0;
  const {id:snapshot,day}=run.info;
  const mode:ScreenChange['mode']=!prev?'baseline':prev.day===day?'correction':'compared';
  const uncertain=new Set(run.unknown);
  for(const g of run.groups) {
    const r=g.representative;
    const name=run.spec.group && r.benchmark?r.benchmark:r.name;
    const old=prior.get(g.key);
    prior.delete(g.key);
    const member:Member={key:g.key,code:r.code,name,count:1};
    const change={code:r.code,name};
    if(!old) {
      if(prev)changes.push({...change,kind:previousUnknown.has(g.key)?'restored':'entered'});
    }else if(old.code!==r.code && (run.uncertainCodes.has(old.code)||!universe.has(old.code))) {
      if(!universe.has(old.code)) {
        changes.push({...change,kind:'replaced',previous:old.code});
      }else{
        members.push({...old,unknown:true});held++;continue;
      }
    }else{
      const nextDay=prev?.day===run.info.baseDays.at(-2);
      member.count=mode==='correction'?old.count:nextDay && !old.unknown?old.count+1:1;
      stayed++;
      if(old.code!==r.code)changes.push({...change,kind:'replaced',previous:old.code});
      else if(old.unknown)changes.push({...change,kind:'restored'});
      else if(member.count===sub.afterDays && mode!=='correction')changes.push({...change,kind:'retained',days:member.count});
    }
    members.push(member);
  }
  for (const m of prior.values()) {
    if(uncertain.has(m.key) || run.uncertainCodes.has(m.code)) {
      members.push({...m,unknown:true});held++;continue;
    }
    changes.push({kind:universe.has(m.code)?'left':'unlisted',code:m.code,name:m.name});
  }
  const latest:ScreenChange={id:sub.id+':'+sub.screenVersion+':'+sub.version+':'+snapshot,screen:sub.id,day,snapshot,mode,changes,
    matched:run.groups.length,unknown:run.uncertainCodes.size,stayed,held,at:at.toISOString()};
  return {members,unknown:[...uncertain],latest};
}
export function deliveryDue(now:Date,sub:Subscription,day:string) {
  const local=mainlandTime(+now);
  let t=+now;
  if(sub.mode==='daily'||sub.mode==='weekly') {
    const session=Date.parse(day);
    const skip=sub.mode==='weekly'?(5-new Date(session).getUTCDay()+7)%7:0;
    t=Math.max(+now,session+(skip+(sub.hour<16?1:0))*dayMs+(sub.hour-8)*3600000);
  }
  const clock=mainlandTime(t);
  if(sub.quiet && sub.mode!=='record' && (clock.minute<480 || clock.minute>=1320)) {
    t=clock.day+(clock.minute>=1320?dayMs:0); // 08:00 Asia/Shanghai is UTC midnight.
  }
  if(!Number.isFinite(t) || t<local.day-8*3600000)throw new AppError('交易日无效');
  return new Date(t).toISOString();
}
function flush(store:Store,s:SavedScreen,sub:Subscription,state:State,at:Date) {
  if(!state.pending.length || !state.due || state.due>at.toISOString() || !activeChannels(store,sub))return;
  const changes=state.pending.flatMap(p=>p.changes.filter(c=>sub.changes.includes(c.kind)).map(change=>({change,day:p.day})));
  const last=state.pending.at(-1)!;
  if(!changes.length && (sub.mode==='change'||sub.mode==='record')) {
    state.pending=[];delete state.due;return;
  }
  const lines=changes.slice(0,30).map(({day,change:c})=>day.slice(5)+' '+changeLabels[c.kind]+' · '+c.name+' '+(c.previous?c.previous+' → ':'')+c.code+(c.days?' · '+c.days+' 天':''));
  const period=sub.mode==='weekly'?new Date(Date.parse(last.day)+(5-new Date(last.day).getUTCDay()+7)%7*dayMs).toISOString().slice(0,10):last.day;
  const key=[s.id,s.version,sub.version,period,sub.mode].join('|');
  const event:EventRecord={
    id:'screen-'+createHash('sha256').update(key).digest('hex').slice(0,40),kind:'report',
    title:'ETF 筛选 · '+s.name+' · '+(changes.length?changes.length+' 项变化':'收盘摘要'),
    occurredAt:at.toISOString(),channelIds:sub.channelIds,
    body:[s.name+' · '+last.day+' 收盘','当前入选 '+last.matched+' 项，持续 '+last.stayed+' 项，缺报保留 '+last.held+' 项。',
      ...lines,...(changes.length>30?['其余 '+(changes.length-30)+' 项请在「发现 → 我的筛选」查看。']:[]),
      ...(!changes.length?['未发生选定类型的变化。']:[])].join('\n'),
    evidence:{screenId:s.id,screenVersion:s.version,subscriptionVersion:sub.version,marketDay:last.day,marketSnapshot:last.snapshot,changeCount:changes.length},
  };
  enqueueEvent(store,event);
  for(const id of sub.channelIds) {
    const d=store.get<Delivery>('deliveries',event.id+':'+id);
    if(d?.status==='pending' && d.attempts===0)store.put('deliveries',{...d,retryChannelVersion:sub.versions[id]});
  }
  state.pending=[];delete state.due;
}
export function runSubscription(book:MarketBook,store:Store,sub:Subscription,at:Date) {
  const saved=store.get<SavedScreen>('screens',sub.id);
  if(!sub.enabled || !saved || sub.screenVersion!==saved.version || getSettings(store).demoMode)return;
  const prev=store.get<State>('screenState',sub.id);
  const info=book.info();
  const due=prev?.due && prev.due<=at.toISOString();
  if(!info || (prev?.snapshot===info.id && !due))return;
  if(!activeChannels(store,sub))return;
  let state=prev;
  if(info.complete && info.day>=(prev?.day ?? '') && info.id!==prev?.snapshot) {
    const snap=book.snapshot();
    if(!snap || snap.info.id!==info.id)return;
    const run=screen(book,snap,saved.spec);
    // Compute Top N on rows with the required observations, as preview does.
    // A newly unavailable, formerly comparable product may change everyone's
    // rank. Keep the prior membership until its data returns.
    const priorUnknown=new Set(prev?.uncertainCodes);
    const unstable=!!saved.spec.top && !!prev && Array.from(run.uncertainCodes).some(code=>!priorUnknown.has(code));
    if(!unstable) {
      const correction=prev?.day===info.day;
      const prior=correction?prev.prior:prev && {day:prev.day,members:prev.members,unknown:prev.unknown};
      const {members,latest,unknown}=compareRun(run,prior,sub,at,new Map(snap.rows.map(r=>[r.code,rowKey(r,saved.spec.group)])));
      if(correction)latest.mode='correction';
      const pending=prev?.pending.filter(p=>p.day!==latest.day) ?? [];
      state={id:sub.id,specVersion:saved.version,subscription:sub.version,day:info.day,snapshot:info.id,members,latest,unknown,pending,prior,uncertainCodes:[...run.uncertainCodes],
        due:pending.length?prev?.due:undefined};
      if(prior && (sub.mode==='daily'||sub.mode==='weekly'||latest.changes.some(c=>sub.changes.includes(c.kind)))) {
        state.pending.push(latest);
        state.due??=deliveryDue(at,sub,info.day);
      }
    }else if(prev)state={...prev,note:'排名所需的字段尚未齐备，本次保留原名单。'};
  }
  if(!state)return;
  store.transaction(()=>{
    const check=store.get<Subscription>('screenSubscriptions',sub.id);
    if(!check?.enabled || check.version!==sub.version || check.screenVersion!==sub.screenVersion)return;
    if(state.latest.id!==prev?.latest.id) {
      store.put('screenChanges',state.latest);
      store.db.prepare("DELETE FROM records WHERE collection='screenChanges' AND id IN (SELECT id FROM records WHERE collection='screenChanges' AND json_extract(value,'$.screen')=? ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 366)").run(sub.id);
    }
    flush(store,saved,sub,state,at);
    store.put('screenState',state);
  });
}
export function screenTick(book:MarketBook,store:Store,at:Date) {
  let failed=0;
  for(const sub of store.list<Subscription>('screenSubscriptions')) if(sub.enabled){
    try {runSubscription(book,store,sub,at);}catch{failed++;}
  }
  if(failed)throw new Error('无法更新部分订阅');
}
