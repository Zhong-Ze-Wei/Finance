// Reproducible field audit and resumable, local-only seed for an individual workspace.
import { existsSync,mkdirSync,readFileSync,renameSync,writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync,gunzipSync } from 'node:zlib';
import { loadHistory,loadUniverse,validDay,type History } from '../server/discovery/sources.ts';
import { orderedIds,syncFields,type Packet,type Field } from '../server/discovery/feed.ts';

const path = process.argv[2];
if (!path || !path.startsWith('/')) throw new Error('指定本机绝对缓存目录，禁止提交原始数据');
const root = resolve(path);
const full = process.argv.includes('--universe');
const offline = process.argv.includes('--offline');
mkdirSync(root,{recursive:true,mode:0o700});
const file = (id:string) => resolve(root,id+'.json.gz');
const read = <T,>(id:string) => JSON.parse(gunzipSync(readFileSync(file(id)),{maxOutputLength:6_000_000}).toString()) as T;
function put(id:string,value:unknown) {
  writeFileSync(file(id)+'.part',gzipSync(JSON.stringify(value),{level:3}),{mode:0o600});
  renameSync(file(id)+'.part',file(id));
}
function packet(id:string):Packet { return existsSync(file(id)) ? read<Packet>(id) : {id}; }
if (!existsSync(file('universe')) && !offline) {
  const first = await loadHistory('sh000001');
  const day = first.rows.at(-1)!.day;
  const received = new Date().toISOString();
  put('sh000001',{id:'sh000001',history:{value:first,received}});
  put('universe',{...await loadUniverse(day),received:new Date().toISOString()});
}
const directory = read<Awaited<ReturnType<typeof loadUniverse>>>('universe');
if (!validDay(directory.day)) throw new Error('交易日缺失');
const ids = orderedIds(directory.funds.map(f=>f.code),!full);
console.log('market',directory.day,'SSE',directory.sh,'SZSE',directory.sz,'eligible',directory.funds.length,'requested',ids.length);
if (!offline) {
  const complete = new Set<string>();
  for (const id of ids) {
    const p = packet(id);
    for (const k of ['history','adjusted','actions','profile'] as Field[]) if (p[k]) complete.add(id+k);
  }
  let n=0;
  const count = await syncFields(ids,(id,f)=>!complete.has(id+f),(id,field,row)=>{
    put(id,{...packet(id),[field]:row});
    if (++n%100===0) console.log('cached',n);
  },{fail:(id,f,s)=>console.warn(id,f,s)});
  console.log(count);
  if (count.paused) process.exitCode = 2;
}
const report = ids.map(id=>{
  const d=packet(id);
  const history: History | undefined = d.history?.value;
  const actions=d.actions?.value;
  const meta=d.profile?.value;
  return {id,first:history?.rows[0]?.day,last:history?.rows.at(-1)?.day,days:history?.rows.length,adj:d.adjusted?.value.rows.length,
    rejected:history?.rejected,benchmark:meta?.benchmark,fee:meta?.fee,actions:actions && !actions.incomplete,
    dividends:actions?.dividends.length,splits:actions?.splits.length};
});
console.log('covered',Object.fromEntries(['last','benchmark','fee','actions','adj'].map(k=>[k,report.filter(row=>row[k as keyof typeof row]!=null && row[k as keyof typeof row]!==false).length])));
if (!full) for (const s of report) console.log(Object.values(s).join(' | '));
