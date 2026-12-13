import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { dayMs,mainlandLastClosedDate,mainlandTime } from '../../shared/mainland-session.ts';
import { indexBatch,secondaryBatch } from './secondary.ts';
import { loadCalendar } from './calendar.ts';
import { benchmarkIds } from './factors.ts';
import { type MarketBook,buildSnapshot,type Directory } from './book.ts';
import { type Field,syncFields,orderedIds,fetchField } from './feed.ts';
import { type History,closedCutoff,type MarketLoadOptions,loadUniverse,loadHistory,loadCloses,DataError } from './sources.ts';

export function mergeHistory(existing:History|undefined,replacement:History,adjusted=false):History {
  if(!existing?.rows.length || existing.rows[0].day>=replacement.rows[0].day)return replacement;
  const start=replacement.rows[0].day;
  const old=existing.rows.filter(r=>r.day<start);
  if(!old.length)return replacement;
  if(adjusted) {
    // Rebase only when the overlapping source has a consistent scale.
    const map=new Map(existing.rows.map(r=>[r.day,r]));
    const ratios=replacement.rows.slice(0,6).map(r=>r.close/(map.get(r.day)?.close??0));
    const ratio=ratios[0];
    if(!Number.isFinite(ratio)||ratio<.02||ratio>50 || ratios.length<4 ||
      ratios.some(v=>!Number.isFinite(v)||Math.abs(v/ratio-1)>.002))return replacement;
    const rebase=(v:number)=>+(v*ratio).toFixed(7);
    for(const [i,r] of old.entries())old[i]={...r,open:rebase(r.open),close:rebase(r.close),low:rebase(r.low),high:rebase(r.high)};
  }
  return {...replacement,rows:[...old,...replacement.rows],total:old.length+replacement.total};
}
async function updateIndices(book:MarketBook,day:string,options:MarketLoadOptions) {
  const inv=book.inventory();
  const due=benchmarkIds.filter(id=>inv.get(id)?.raw!==day);
  for(let i=0;i<due.length;i+=2) {
    const ids=due.slice(i,i+2);
    const annual=ids.some(id=>!inv.has(id)||(inv.get(id)?.raw??'')<new Date(Date.parse(day)-55*dayMs).toISOString().slice(0,10));
    const from=annual?'2021-01-01':new Date(Date.parse(day)-60*dayMs).toISOString().slice(0,10);
    if(i)await sleep(2400,undefined,{signal:options.signal});
    try {
      const batch=await indexBatch(ids,day,options,from);
      for(const [id,value] of batch){
        if(value.rows.at(-1)?.day!==day)continue;
        const prior=book.packet(id).history?.value;
        if(!annual && prior && !value.rows.some(r=>r.day===prior.rows.at(-1)?.day))continue;
        book.save({id,history:{received:new Date().toISOString(),value:mergeHistory(prior,value)}});
      }
    }catch(e) {
      options.signal?.throwIfAborted();
      if(e instanceof DataError || !i)break;
    }
  }
}

export const slots = [70,520,545,960,1020,1110,1245,1350];
export function slotAt(time:number) {
  const {date,minute}=mainlandTime(time);
  const slot=slots.filter(m=>m<=minute).at(-1);
  return slot===undefined?null:date+'@'+slot;
}
// Re-read the overlap after every close. Any retrospective adjustment
// invalidates the earlier price basis, so refresh the entire instrument.
async function updateHistory(book:MarketBook,id:string,field:Field,o:MarketLoadOptions) {
  if(field!=='history' && field!=='adjusted') return fetchField(id,field,o);
  const prior=book.packet(id)[field]?.value.rows;
  if(!prior || prior.length<21) return fetchField(id,field,o);
  const since=prior.at(-10)!.day;
  const addition=await loadHistory(id,o,since,field==='adjusted');
  if (addition.rows[0]?.day<since) return {received:new Date().toISOString(),value:addition};
  const byDate=new Map(addition.rows.map(r=>[r.day,r]));
  if(prior.slice(-10).some(r=>byDate.get(r.day)?.close!==r.close)) {
    await sleep(1200,undefined,{signal:o.signal});
    return fetchField(id,field,o);
  }
  return {received:new Date().toISOString(),value:{...addition,rows:[...prior.slice(0,-10),...addition.rows]}};
}
async function dailyCloses(book:MarketBook,ids:string[],day:string,previous:string,options:MarketLoadOptions) {
  const map=book.inventory();
  const due=ids.filter(id=>map.get(id)?.raw===previous && map.get(id)?.adj===previous);
  let count=0;
  for(let i=0;i<due.length;i+=50) {
    if(i) await sleep(1300,undefined,{signal:options.signal});
    let batch;
    try { batch=await loadCloses(due.slice(i,i+50),day,options); }
    catch(e) {options.signal?.throwIfAborted();if(e instanceof DataError || i===0) break;continue;}
    for(const [id,{row,previous:ref}] of batch) {
      const p=book.packet(id);
      const prior=p.history;
      if(!prior || Math.abs(prior.value.rows.at(-1)!.close-ref)>.00051 || Math.abs(row.close/ref-1)>.215) continue;
      prior.value.rows.push(row);prior.received=new Date().toISOString();prior.value.total++;
      // No ex-date change to the previous reference. Append the actual candle
      // on both bases, and independently reconcile a rotating sample nightly.
      if (p.adjusted && Math.abs(p.adjusted.value.rows.at(-1)!.close-ref)<=.00051) {
        p.adjusted.value.rows.push(row);
        p.adjusted.value.total++;
        p.adjusted.received=prior.received;
      }
      book.save(p);
      count++;
    }
  }
  return count;
}
async function fillGaps(book:MarketBook,ids:string[],day:string,options:MarketLoadOptions) {
  const map=book.inventory();
  const gaps=ids.filter(id=>map.get(id)?.raw!==day || map.get(id)?.adj!==day);
  let errors=0,recovered=0;
  for(let i=0;i<gaps.length;i+=2) {
    if(i) await sleep(3000,undefined,{signal:options.signal});
    try {
      const data=await secondaryBatch(gaps.slice(i,i+2),day,options);
      for(const [id,q] of data) {
        const existing=book.packet(id);
        if(q.history?.value.rows.at(-1)?.day!==day)continue;
        q.history.value=mergeHistory(existing.history?.value,q.history.value);
        if(q.adjusted)q.adjusted.value=mergeHistory(existing.adjusted?.value,q.adjusted.value,true);
        book.save({...existing,...q});
        recovered++;
      }
      errors=0;
    }catch(e) {
      options.signal?.throwIfAborted();
      if((e instanceof DataError && [403,429].includes(e.status)) || ++errors>=4) break;
    }
  }
  return recovered;
}
// If one exchange has not posted its closing membership, a price-only view
// can use exactly the last session. Never persist that list as today's
// directory, reuse yesterday's share count or send a subscription from it.
export function provisionalDirectory(book:MarketBook,day:string,previous?:string):Directory|undefined {
  if(!previous||previous>=day)return;
  const d=book.directory(previous);
  if(!d || d.provisionalFrom || d.day!==previous)return;
  return {...d,day,provisionalFrom:d.day,funds:d.funds.map(({shares:_,shareDay:__,...f})=>f)};
}
export function afterReviewTime(timestamp:number,day:string) {
  const local=mainlandTime(timestamp);
  return local.date>day || (local.date===day && local.minute>=20*60+45);
}
export async function refreshBook(book:MarketBook,o:MarketLoadOptions={}) {
  const run=randomUUID(),start=o.now??new Date(),startedAt=start.toISOString();
  let success=0,expected=0,failed=0,bulk=0,recovered=0;
  const status=(note:string)=>book.status({phase:'loading',startedAt,updatedAt:new Date().toISOString(),note,completed:success,expected});
  book.db.prepare('INSERT INTO runs(id,started,state) VALUES(?,?,?)').run(run,startedAt,'running');
  const finish=(state:'ready'|'partial'|'error',note:string)=>{
    const finished=new Date().toISOString();
    book.status({phase:state,note,startedAt,updatedAt:finished,completed:success,expected});
    book.db.prepare('UPDATE runs SET finished=?,state=?,summary=? WHERE id=?').run(finished,state,JSON.stringify({note,success,failed,expected,bulk,recovered,durationMs:Date.now()-+start}),run);
  };
  try {
    status('核对交易日与两市收盘');
    const today=mainlandTime(+start).date;
    if(book.get<string>('calendarChecked')!==today) {
      try {book.calendar([await loadCalendar(o)]);book.set('calendarChecked',today);}
      catch{ o.signal?.throwIfAborted(); }
    }
    const existing=book.info();
    const expectedSession=mainlandLastClosedDate(+start);
    const review=!!existing?.complete && expectedSession===existing.day && afterReviewTime(+start,existing.day)
      && book.get<string>('reviewed')!==existing.day;
    if(!review && existing?.complete && expectedSession===existing.day && book.get<string>('verified')===existing.day &&
      !existing.problems.length) {finish('ready','最新收盘已完成核对');return;}
    let main:History,secondary=false;
    try {
      main=await loadHistory('sh000001',o);
    }catch{
      o.signal?.throwIfAborted();
      secondary=true;
      const cutoff=closedCutoff(start);
      const anchor=existing?.day??'2021-01-01';
      const from=existing?new Date(Date.parse(anchor)-30*dayMs).toISOString().slice(0,10):anchor;
      const pair=await indexBatch(['sh000001','sz399001'],cutoff,o,from);
      const sh=pair.get('sh000001'),sz=pair.get('sz399001');
      if(!sh||!sz||sh.rows.at(-1)?.day!==sz.rows.at(-1)?.day)throw new Error('沪深备用基准收盘尚未对齐');
      if(existing && sh.rows.at(-1)!.day<existing.day)throw new Error('备用基准比现有收盘更早');
      const extend=(id:string,next:History)=>{
        const prev=book.packet(id).history?.value;
        if(existing && prev){
          const last=prev.rows.at(-1)!;
          const matching=next.rows.find(b=>b.day===last.day);
          if(!matching || Math.abs(matching.close-last.close)>.011)throw new Error('基准衔接价不一致，暂不发布');
          const tail=next.rows.filter(r=>r.day>last.day);
          return {...prev,rows:[...prev.rows,...tail],total:prev.total+tail.length};
        }
        return mergeHistory(prev,next);
      };
      main=extend('sh000001',sh);
      book.save({id:'sz399001',history:{value:extend('sz399001',sz),received:new Date().toISOString()}});
    }
    const day=main.rows.at(-1)!.day;
    if(expectedSession && day<expectedSession)throw new Error('最新交易日指数收盘尚未到齐');
    if(existing && day<existing.day) throw new Error('行情源退回旧交易日');
    const received=new Date().toISOString();
    book.save({id:'sh000001',history:{value:main,received}});
    if(!review && existing?.complete && existing.day===day && book.get<string>('verified')===day) {
      finish('ready','当前已是最新可核对收盘');return;
    }
    const recheckList=existing?.day===day && existing.problems.includes('目录数量异常减少');
    let d:Directory|undefined=review||recheckList?undefined:book.directory(day);
    if(!d) {
      status('核对沪深 ETF 目录');
      try {
        d={...await loadUniverse(day,o),received:new Date().toISOString()};
        const sseCount=d.funds.filter(f=>f.venue==='SSE').length;
        if(book.directoryShrank(day,sseCount,d.funds.length-sseCount))throw new Error('目录数量异常减少，等待重新核对');
        book.saveDirectory(d);
      }catch(error){
        o.signal?.throwIfAborted();
        if(review)throw error;
        d=provisionalDirectory(book,day,main.rows.at(-2)?.day);
        if(!d)throw error;
        // When a provisional price view already exists, retry only the
        // missing directory on the next pulse, not every provider.
        if(existing?.day===day && existing.problems.length===1 && existing.problems[0].startsWith('等待两市最新目录')){
          finish('partial',existing.problems[0]);return;
        }
      }
    }
    const ids=orderedIds(d.funds.map(f=>f.code));
    const controls=new Set([...ids.slice(0,6),...benchmarkIds]);
    const all=[...new Set([...controls,...ids])];
    if(secondary)await updateIndices(book,day,o);
    const inventory=book.inventory();
    if (main.rows.length>1) bulk=await dailyCloses(book,ids.filter(id=>!controls.has(id)),day,main.rows.at(-2)!.day,o);
    const next=book.inventory();
    const cycle=Math.floor(Date.parse(day)/dayMs);
    // Spread weekly refresh work across sessions instead of putting every
    // profile and action request in a single hour on the same day.
    const reassess=(id:string,received?:string)=>{
      if(!received)return true;
      const age=(+start-Date.parse(received))/dayMs;
      return age>=8 || (age>=3 && (Number(id.slice(2))+cycle)%5===0);
    };
    const pending=new Set<string>();
    for(const id of all) {
      const seen=next.get(id);
      if(!secondary&&(!seen || seen.raw<day)) pending.add(id+'history');
      if(controls.has(id)) continue;
      if(!secondary && (!seen || seen.adj<day || (inventory.get(id)?.adj!==day && (Number(id.slice(2))+cycle)%11===0))) pending.add(id+'adjusted');
      if(!d.provisionalFrom && reassess(id,seen?.profile)) pending.add(id+'profile');
      // Re-check reported actions on gaps in yesterday's reference and once per week.
      if((!d.provisionalFrom && reassess(id,seen?.actions)) || (seen?.raw!==day && inventory.get(id)?.raw!==day && seen?.actions?.slice(0,10)!==startedAt.slice(0,10))) pending.add(id+'actions');
    }
    expected=pending.size;
    status('补齐历史、可比价格和基金档案');
    let checkpoint=Date.now();
    const result=await syncFields(all,(id,f)=>pending.has(id+f),(id,field,row)=>{
      const p=book.packet(id);
      const old=field==='history'||field==='adjusted'?p[field]?.value.rows.at(-1)?.day:undefined;
      if(old && 'rows' in row.value && row.value.rows.at(-1)!.day!<old) {failed++;return;}
      book.save({...p,[field]:row});
      success++;
      if(success%20===0) status('正在整理收盘数据');
      if(!existing && Date.now()-checkpoint>90_000) {
        checkpoint=Date.now();
        if(book.inventory().get('sz399001')?.raw===day) buildSnapshot(book,d!);
      }
    },{...o,load:(id,f,options)=>updateHistory(book,id,f,options ?? {}),fail:()=>failed++});
    if(!secondary) {
      const final=book.inventory();
      if(benchmarkIds.some(id=>final.get(id)?.raw!==day))await updateIndices(book,day,o);
    }
    status('用备用行情补齐缺口');
    recovered=await fillGaps(book,ids.filter(id=>!controls.has(id)),day,o);
    status('核对指标与覆盖率');
    const info=buildSnapshot(book,d);
    if(info.complete && !d.provisionalFrom){
      // Optional benchmark gaps don't justify another full sweep on the
      // same close. Re-check listings once after the late publication slot.
      book.set('verified',day);
      if(afterReviewTime(+start,day))book.set('reviewed',day);
    }
    const note=info.problems.join(' · ') || (result.paused?'部分来源暂停，已核对可用字段':
      review?'已复核晚间目录、份额与行情缺口':secondary?'使用备用基准核对收盘':'已核对收盘行情');
    finish(info.complete?'ready':'partial',note);
  } catch(error) {
    const reason=error instanceof DataError?error.message:
      error instanceof Error && /^[\u4e00-\u9fa5]/.test(error.message)?error.message.slice(0,70):'行情源暂未响应，等待下次核对';
    finish('error',reason);
    if(!o.signal?.aborted) throw error;
  }
}
