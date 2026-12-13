import type { Bar } from '../../shared/contracts.ts';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync,mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync,gunzipSync } from 'node:zlib';
import { factorIds,type MarketInfo,type Snapshot,type RefreshStatus,type DiscoveryRow } from '../../shared/discovery.ts';
import { mainlandCalendarRange } from '../../shared/mainland-session.ts';
import { type Packet,type Field } from './feed.ts';
import { applyYears,historicalYears,calendarConflicts,type CalendarYear } from './calendar.ts';
import { aligned,product,benchmarkIds } from './factors.ts';
import { type Daily,type Listing,eligible,symbolFor } from './sources.ts';
export type Directory={day:string;provisionalFrom?:string;received:string;funds:Listing[];sh:number;sz:number};
const pack=(data:unknown)=>gzipSync(JSON.stringify(data),{level:2});
const unpack=<T,>(data:unknown)=>JSON.parse(gunzipSync(data as Uint8Array,{maxOutputLength:32_000_000}).toString()) as T;
export type Inventory = {id:string;raw:string;adj:string;profile:string;actions:string};
const column=new Map<string,number>(factorIds.map((key,i)=>[key,i]));
// A 20-session filter must not materialize twenty full catalogs with chart
// trails and text in every workspace. Keep a single numeric matrix per day
// in the shared, public market book. Missing data stays NaN internally.
export class FactorFrame {
  private starts=new Map<string,number>();
  private data:Float64Array;
  constructor(rows:DiscoveryRow[]) {
    this.data=new Float64Array(rows.length*factorIds.length).fill(NaN);
    rows.forEach((row,i)=>{
      if(!row.available)return;
      const offset=i*factorIds.length;
      this.starts.set(row.code,offset);
      for(let k=0;k<factorIds.length;k++){
        const value=row.values[factorIds[k]];
        if(value!==undefined)this.data[offset+k]=value;
      }
    });
  }
  value(code:string,key:string) {
    const start=this.starts.get(code),k=column.get(key);
    if(start===undefined||k===undefined)return;
    const v=this.data[start+k];
    return Number.isFinite(v)?v:undefined;
  }
  has(code:string) {return this.starts.has(code);}
}
export class MarketBook {
  db:DatabaseSync;
  private cached?:Snapshot;
  private frames=new Map<string,FactorFrame>();
  private readPacket:ReturnType<DatabaseSync['prepare']>;
  private writePacket:ReturnType<DatabaseSync['prepare']>;
  constructor(file=':memory:') {
    if(file!==':memory:') mkdirSync(dirname(file),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-4096;'+
    'CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY, v TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS packets(id TEXT PRIMARY KEY, raw TEXT NOT NULL, adj TEXT NOT NULL, profile TEXT NOT NULL, actions TEXT NOT NULL, data BLOB NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS directory(day TEXT PRIMARY KEY, data BLOB NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY, day TEXT NOT NULL, revision INTEGER NOT NULL, published TEXT NOT NULL, info TEXT NOT NULL, data BLOB NOT NULL, UNIQUE(day,revision));'+
    'CREATE TABLE IF NOT EXISTS archive(id TEXT PRIMARY KEY, data BLOB NOT NULL, complete INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS snap_order ON snapshots(day DESC,revision DESC);'+
    'CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, started TEXT NOT NULL, finished TEXT, state TEXT, summary TEXT);');
    this.readPacket=this.db.prepare('SELECT data FROM packets WHERE id=?');
    this.writePacket=this.db.prepare('INSERT OR REPLACE INTO packets VALUES(?,?,?,?,?,?)');
    if(file!==':memory:') chmodSync(file,0o600);
    applyYears(this.get<CalendarYear[]>('calendar') ?? []);
  }
  close(){ this.db.close(); }
  get<T>(key:string) {
    const row=this.db.prepare('SELECT v FROM state WHERE k=?').get(key);
    return row ? JSON.parse(String(row.v)) as T : undefined;
  }
  set(key:string,value:unknown) {
    this.db.prepare('INSERT INTO state VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(key,JSON.stringify(value));
  }
  archive(id:string) {
    const row=this.db.prepare('SELECT data,complete FROM archive WHERE id=?').get(id);
    return {complete:!!row?.complete,bars:row?unpack<Bar[]>(row.data):[]};
  }
  saveArchive(id:string,bars:Bar[],complete:boolean) {
    if(!bars.length)return;
    const prior=this.archive(id);
    const combined=[...new Map([...prior.bars,...bars].map(b=>[b.time,b])).values()].sort((a,b)=>a.time.localeCompare(b.time));
    this.db.prepare('INSERT OR REPLACE INTO archive VALUES (?,?,?)').run(id,pack(combined),Number(prior.complete||complete));
  }
  status(value?:RefreshStatus) {
    if (value) this.set('status',value);
    return this.get<RefreshStatus>('status') ?? {phase:'idle' as const,updatedAt:''};
  }
  calendar(input:CalendarYear[]) {
    const years=new Map((this.get<CalendarYear[]>('calendar') ?? []).map(y=>[y.year,y]));
    for (const y of input) years.set(y.year,y);
    const list=[...years.values()];
    this.set('calendar',list);
    applyYears(list);
  }
  saveDirectory(d:Directory) {
    this.db.prepare('INSERT OR REPLACE INTO directory VALUES(?,?)').run(d.day,pack(d));
  }
  directory(day?:string) {
    const row=day ? this.db.prepare('SELECT data FROM directory WHERE day=?').get(day)
      :this.db.prepare('SELECT data FROM directory ORDER BY day DESC LIMIT 1').get();
    return row?unpack<Directory>(row.data):undefined;
  }
  packet(id:string) {
    const row=this.readPacket.get(id);
    return row?unpack<Packet>(row.data):{id} as Packet;
  }
  save(p:Packet) {
    if(!/^(?:sh|sz)\d{6}$/.test(p.id)) throw new Error('无效行情标识');
    const end=(k:Field)=> (k==='history'||k==='adjusted'?p[k]?.value.rows.at(-1)?.day:p[k]?.received) || '';
    this.writePacket.run(p.id,end('history'),end('adjusted'),end('profile'),end('actions'),pack(p));
  }
  inventory() {
    const rows=this.db.prepare('SELECT id, raw, adj, profile, actions FROM packets').all() as unknown as Inventory[];
    return new Map(rows.map(x=>[x.id,x]));
  }
  info(id?:string):MarketInfo|undefined {
    const r=id ? this.db.prepare('SELECT info FROM snapshots WHERE id=?').get(id)
      :this.db.prepare('SELECT info FROM snapshots ORDER BY day DESC, revision DESC LIMIT 1').get();
    return r?JSON.parse(String(r.info)):undefined;
  }
  // A partial snapshot must never become its own baseline on the next
  // attempt. Count each exchange as well, so growth on one cannot conceal
  // a broken directory on the other. Do not consult a later market day.
  directoryShrank(day:string,sse:number,szse:number) {
    const row=this.db.prepare("SELECT info FROM snapshots WHERE day<=? AND json_extract(info,'$.complete')=1 ORDER BY day DESC,revision DESC LIMIT 1").get(day);
    if(!row)return false;
    const certified=JSON.parse(String(row.info)) as MarketInfo;
    return sse+szse<.95*certified.universe || sse<.95*certified.venues.SSE.total || szse<.95*certified.venues.SZSE.total;
  }
  recent(limit=30) {
    return this.db.prepare('SELECT info FROM snapshots ORDER BY day DESC,revision DESC LIMIT ?').all(limit)
      .map(r=>JSON.parse(String(r.info)) as MarketInfo);
  }
  snapshot(id?:string) {
    const info=this.info(id);
    if (!info) return undefined;
    if (this.cached?.info.id===info.id) return this.cached;
    const row=this.db.prepare('SELECT data FROM snapshots WHERE id=?').get(info.id);
    if (!row) return undefined;
    const result={info,rows:unpack<DiscoveryRow[]>(row.data)};
    this.cached=result;
    return result;
  }
  priorFrame(day:string,seen:MarketInfo) {
    if(day>=seen.day)return;
    // Select by market date AND publication order. A later correction must
    // not leak into a historical preview, even with equal timestamps.
    const match=this.db.prepare(
      "SELECT id FROM snapshots WHERE day=? AND published<=? AND rowid < (SELECT rowid FROM snapshots WHERE id=?) "+
      "AND json_extract(info,'$.complete')=1 ORDER BY revision DESC LIMIT 1"
    ).get(day,seen.publishedAt,seen.id);
    if(!match)return;
    const id=String(match.id);
    let frame=this.frames.get(id);
    if(frame)this.frames.delete(id);
    else {
      const row=this.db.prepare('SELECT data FROM snapshots WHERE id=?').get(id);
      if(!row)return;
      frame=new FactorFrame(unpack<DiscoveryRow[]>(row.data));
      if(this.frames.size>=20)this.frames.delete(this.frames.keys().next().value!);
    }
    this.frames.set(id,frame);
    return frame;
  }
  publish(input:Omit<MarketInfo,'id'|'revision'|'publishedAt'>,rows:DiscoveryRow[],at:Date) {
    const data=pack(rows);
    const digest=createHash('sha256').update(JSON.stringify(input)).update(data).digest('hex').slice(0,20);
    const previous=this.db.prepare('SELECT revision,info FROM snapshots WHERE day=? ORDER BY revision DESC LIMIT 1').get(input.day);
    if (previous) {
      const prior=JSON.parse(String(previous.info)) as MarketInfo;
      if (prior.id.endsWith(digest) || (prior.complete && !input.complete)) return prior;
    }
    const revision=Number(previous?.revision || 0)+1;
    const info:MarketInfo={...input,id:input.day+'-'+revision+'-'+digest,revision,publishedAt:at.toISOString()};
    this.db.prepare('INSERT INTO snapshots VALUES(?,?,?,?,?,?)').run(info.id,info.day,revision,info.publishedAt,JSON.stringify(info),data);
    this.cached=undefined;
    return info;
  }
  runSummary() {
    return this.db.prepare('SELECT started,finished,state,summary FROM runs ORDER BY started DESC LIMIT 20').all()
      .map(r=>({...r,summary:r.summary ? JSON.parse(String(r.summary)) : null}));
  }
}

export function buildSnapshot(book:MarketBook,d:Directory,now?:Date) {
  const {day}=d;
  const base=book.packet('sh000001').history?.value.rows.filter(r=>r.day<=day);
  const sz=book.packet('sz399001').history?.value.rows.filter(r=>r.day<=day);
  if(!base || !sz || base.at(-1)?.day!==day || sz.at(-1)?.day!==day) throw new Error('两个交易所的收盘日期尚未对齐');
  book.calendar(historicalYears(base,sz));
  const calendar=base.map(x=>x.day);
  const problems:string[]=[];
  if(d.provisionalFrom)problems.push('等待两市最新目录与份额，暂用 '+d.provisionalFrom+' 名单');
  const from=calendar.at(-2520) || calendar[0];
  if(day>mainlandCalendarRange.to || from<mainlandCalendarRange.from ||
    calendarConflicts(base,from,day).length || calendarConflicts(sz,from,day).length) problems.push('交易日历未完全核对');
  const benchmarks=new Map<string,Daily[]>();
  for(const id of benchmarkIds) {
    const list=book.packet(id).history?.value.rows.filter(r=>r.day<=day);
    // The longest benchmark input is 252 closes. Release full OHLC histories
    // before traversing the directory on memory-constrained hosts.
    if(list?.length) benchmarks.set(id,aligned(list,calendar).slice(-252));
  }
  const shares=calendar.length>=6 ? book.directory(calendar.at(-6))?.funds : undefined;
  const priorShares=new Map((shares??[]).filter(x=>x.shares).map(x=>[x.code,x.shares!]));
  const rows:DiscoveryRow[]=[];
  const venues={SSE:{total:0,priced:0,listed:d.sh},SZSE:{total:0,priced:0,listed:d.sz}};
  let mapped=0,adjusted=0,relative=0,actions=0;
  for(const f of d.funds) {
    const p=book.packet(symbolFor(f.code));
    const meta=p.profile?.value;
    if(meta && !eligible(meta.name,meta.fundType || '指数型-股票',meta.benchmark)) continue;
    if(now && [d.received,p.profile?.received,p.actions?.received,p.history?.received,p.adjusted?.received].some(t=>t && Date.parse(t)>+now)) throw new Error('快照不能引用尚未取得的数据');
    const item=product(f,p,{calendar,day,benchmarks,priorShares});
    venues[f.venue].total++;
    if(item.available) venues[f.venue].priced++;
    if(item.comparable) adjusted++;
    if(item.benchmark) mapped++;
    if(item.values.tracking60!==undefined) relative++;
    if(p.actions && !p.actions.value.incomplete) actions++;
    rows.push(item);
  }
  rows.sort((a,b)=>a.code.localeCompare(b.code));
  const universe=rows.length;
  if (!universe) throw new Error('沪深股票 ETF 目录为空');
  const coverage=(venues.SSE.priced+venues.SZSE.priced)/universe;
  for(const [venue,x] of Object.entries(venues)) if(!x.total || x.priced/x.total<.995) problems.push(venue+' 价格覆盖不足 99.5%');
  if(adjusted/universe<.995) problems.push('可比价格覆盖不足 99.5%');
  if(mapped/universe<.98) problems.push('跟踪指数名称覆盖不足 98%');
  if(book.directoryShrank(day,venues.SSE.total,venues.SZSE.total)) problems.push('目录数量异常减少');
  return book.publish({day,universe,coverage,venues,adjusted,mapped,relative,actions,baseDays:calendar.slice(-21),complete:!problems.length,
    problems,calendarFrom:mainlandCalendarRange.from,calendarTo:mainlandCalendarRange.to},rows,now ?? new Date());
}
