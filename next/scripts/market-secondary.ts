import { join } from 'node:path';
import { mkdirSync,readFileSync,existsSync,writeFileSync,renameSync } from 'node:fs';
import { gzipSync,gunzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Packet } from '../server/discovery/feed.ts';
import { type Directory } from '../server/discovery/book.ts';
import { DataError,symbolFor } from '../server/discovery/sources.ts';
import { secondaryBatch } from '../server/discovery/secondary.ts';
const path=process.argv[2];
if(!path?.startsWith('/')) throw new Error('请提供缓存目录');
const root=join(path,'fallback');
mkdirSync(root,{recursive:true,mode:0o700});
const read=(file:string)=>JSON.parse(gunzipSync(readFileSync(file)).toString());
const d:Directory=read(join(path,'universe.json.gz'));
const missing=d.funds.map(f=>symbolFor(f.code)).filter(id=>{
  const file=join(path,id+'.json.gz');
  if(existsSync(join(root,id+'.json.gz')))return false;
  const p:Packet|undefined=existsSync(file)?read(file):undefined;
  return !p?.history || !p.adjusted;
});
console.log('missing',missing.length);
let fails=0,count=0;
for(let i=0;i<missing.length;i+=2) {
  const ids=missing.slice(i,i+2);
  try {
    const result=await secondaryBatch(ids,d.day);
    for (const [id,p] of result){
      const file=join(root,id+'.json.gz');
      writeFileSync(file+'.part',gzipSync(JSON.stringify(p),{level:3}),{mode:0o600});
      renameSync(file+'.part',file);
      count++;
    }
    if(i%50===0) console.log('covered',count,'of',i+ids.length);
    fails=0;
  }catch(e) {
    const http=e instanceof DataError?e.status:0;
    console.log('retry later',ids.join(','),http);
    if(http===403 || http===429 || ++fails>=4) {process.exitCode=2;break;}
  }
  await sleep(2800);
}
console.log('received',count);
