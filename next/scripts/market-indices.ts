import {join} from 'node:path';
import {gunzipSync,gzipSync} from 'node:zlib';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {benchmarkIds} from '../server/discovery/factors.ts';
import {DataError} from '../server/discovery/sources.ts';
import {mergeHistory} from '../server/discovery/update.ts';
import {indexBatch} from '../server/discovery/secondary.ts';
import type {Packet} from '../server/discovery/feed.ts';
const path=process.argv[2];
if(!path?.startsWith('/'))throw new Error('请指向独立缓存');
const file=(id:string)=>join(path,id+'.json.gz');
const load=(id:string)=>JSON.parse(gunzipSync(readFileSync(file(id))).toString());
const {day}=load('universe');
const pending=benchmarkIds.filter(id=>!existsSync(file(id)) || load(id).history?.value.rows.at(-1)?.day!==day);
let failures=0;
for(let i=0;i<pending.length;i+=2){
  if(i)await pause(3200);
  let rows;
  try {
    rows=await indexBatch(pending.slice(i,i+2),day,{},'2021-01-01');
    failures=0;
  }catch(error){
    if((error instanceof DataError && [403,429].includes(error.status))||++failures>=4)throw error;
    console.warn('defer',pending.slice(i,i+2).join(','));
    continue;
  }
  for(const [id,value] of rows){
    if(value.rows.at(-1)!.day!==day||value.rows.length<60){console.warn('incomplete',id);continue;}
    const old=existsSync(file(id))?load(id).history?.value:undefined;
    if(old && old.rows.at(-1).day>day)continue;
    const packet:Packet={id,history:{value:mergeHistory(old,value),received:new Date().toISOString()}};
    writeFileSync(file(id)+'.part',gzipSync(JSON.stringify(packet)),{mode:0o600});
    renameSync(file(id)+'.part',file(id));
    console.log(id,value.rows[0].day,value.rows.length,value.rows.at(-1)!.close);
  }
}
