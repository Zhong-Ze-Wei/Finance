import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { dayMs,mainlandTime } from '../../shared/mainland-session.ts';
import { secondaryBatch } from './secondary.ts';
import { loadCalendar } from './calendar.ts';
import { benchmarkIds } from './factors.ts';
import { type MarketBook,buildSnapshot,type Directory } from './book.ts';
import { type Field,syncFields,orderedIds,fetchField } from './feed.ts';
import { type MarketLoadOptions,loadUniverse,loadHistory,loadCloses,DataError } from './sources.ts';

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
        const start=q.history.value.rows[0].day;
        const older=existing.history?.value.rows.filter(r=>r.day<start) ?? [];
        q.history.value.rows=[...older,...q.history.value.rows];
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
export async function refreshBook(book:MarketBook,o:MarketLoadOptions={}) {
  const run=randomUUID(),start=new Date(),startedAt=start.toISOString();
  let success=0,expected=0,failed=0,bulk=0;
  const status=(note:string)=>book.status({phase:'loading',startedAt,updatedAt:new Date().toISOString(),note,completed:success,expected});
  book.db.prepare('INSERT INTO runs(id,started,state) VALUES(?,?,?)').run(run,startedAt,'running');
  const finish=(state:'ready'|'partial'|'error',note:string)=>{
    const finished=new Date().toISOString();
    book.status({phase:state,note,startedAt,updatedAt:finished,completed:success,expected});
    book.db.prepare('UPDATE runs SET finished=?,state=?,summary=? WHERE id=?').run(finished,state,JSON.stringify({note,success,failed,expected,bulk,durationMs:Date.now()-+start}),run);
  };
  try {
    status('核对交易日与两市收盘');
    const today=mainlandTime(+start).date;
    if(book.get<string>('calendarChecked')!==today) {
      try {book.calendar([await loadCalendar(o)]);book.set('calendarChecked',today);}
      catch{ o.signal?.throwIfAborted(); }
    }
    const main=await loadHistory('sh000001',o);
    const day=main.rows.at(-1)!.day;
    const existing=book.info();
    if(existing && day<existing.day) throw new Error('行情源退回旧交易日');
    const received=new Date().toISOString();
    book.save({id:'sh000001',history:{value:main,received}});
    if(existing?.complete && existing.day===day && book.get<string>('verified')===day) {
      finish('ready','当前已是最新可核对收盘');return;
    }
    let d:Directory|undefined=book.directory(day);
    if(!d) {
      status('核对沪深 ETF 目录');
      d={...await loadUniverse(day,o),received:new Date().toISOString()};
      book.saveDirectory(d);
    }
    const ids=orderedIds(d.funds.map(f=>f.code));
    const controls=new Set([...ids.slice(0,6),...benchmarkIds]);
    const all=[...new Set([...controls,...ids])];
    const inventory=book.inventory();
    if (main.rows.length>1) bulk=await dailyCloses(book,ids.filter(id=>!controls.has(id)),day,main.rows.at(-2)!.day,o);
    const next=book.inventory();
    const reassess=(received?:string)=>!received || +start-Date.parse(received)>7*dayMs;
    const cycle=Math.floor(Date.parse(day)/dayMs);
    const pending=new Set<string>();
    for(const id of all) {
      const seen=next.get(id);
      if(!seen || seen.raw<day) pending.add(id+'history');
      if(controls.has(id)) continue;
      if(!seen || seen.adj<day || (inventory.get(id)?.adj!==day && (Number(id.slice(2))+cycle)%11===0)) pending.add(id+'adjusted');
      if(reassess(seen?.profile)) pending.add(id+'profile');
      // Re-check reported actions on gaps in yesterday's reference and once per week.
      if(reassess(seen?.actions) || (seen?.raw!==day && inventory.get(id)?.raw!==day)) pending.add(id+'actions');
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
    status('用备用行情补齐缺口');
    const recovered=await fillGaps(book,ids.filter(id=>!controls.has(id)),day,o);
    status('核对指标与覆盖率');
    const info=buildSnapshot(book,d);
    if(info.complete && !result.paused && (!failed || recovered>=failed)) book.set('verified',day);
    finish(info.complete?'ready':'partial',result.paused?'部分行情源暂停，保留上次完整结果':info.problems.join(' · ') || '已核对收盘行情');
  } catch(error) {
    const reason=error instanceof DataError?error.message:
      error instanceof Error && /^[\u4e00-\u9fa5]/.test(error.message)?error.message.slice(0,70):'行情源暂未响应，等待下次核对';
    finish('error',reason);
    if(!o.signal?.aborted) throw error;
  }
}
