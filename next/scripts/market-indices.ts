import {join} from 'node:path';
import {gunzipSync,gzipSync} from 'node:zlib';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {benchmarkIds} from '../server/discovery/factors.ts';
import {indexBatch} from '../server/discovery/secondary.ts';
import type {Packet} from '../server/discovery/feed.ts';
const path=process.argv[2];
if(!path?.startsWith('/'))throw new Error('请指向独立缓存');
const file=(id:string)=>join(path,id+'.json.gz');
const load=(id:string)=>JSON.parse(gunzipSync(readFileSync(file(id))).toString());
const {day}=load('universe');
const pending=benchmarkIds.filter(id=>!existsSync(file(id)) || load(id).history?.value.rows.at(-1)?.day!==day);
for(let i=0;i<pending.length;i+=2){
  if(i)await pause(3200);
  const rows=await indexBatch(pending.slice(i,i+2),day);
  for(const [id,value] of rows){
    if(value.rows.at(-1)!.day!==day||value.rows.length<60){console.warn('incomplete',id);continue;}
    const packet:Packet={id,history:{value,received:new Date().toISOString()}};
    writeFileSync(file(id)+'.part',gzipSync(JSON.stringify(packet)),{mode:0o600});
    renameSync(file(id)+'.part',file(id));
    console.log(id,value.rows[0].day,value.rows.length,value.rows.at(-1)!.close);
  }
}
