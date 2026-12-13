import { resolve } from 'node:path';
import { existsSync,readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { MarketBook,buildSnapshot,type Directory } from '../server/discovery/book.ts';
import { type Packet,orderedIds } from '../server/discovery/feed.ts';
import { benchmarkIds } from '../server/discovery/factors.ts';
import { afterReviewTime } from '../server/discovery/update.ts';
import { goodDay,validDay } from '../server/discovery/sources.ts';

const source=process.argv[2],target=process.argv[3];
if(!target || !source || !target.endsWith('market.sqlite')) throw new Error('输入缓存目录和独立的 market.sqlite 路径');
const file=(id:string)=>resolve(source,id+'.json.gz');
function read<T>(key:string):T {
  return JSON.parse(gunzipSync(readFileSync(file(key)),{maxOutputLength:8_000_000}).toString());
}
const d=read<Directory>('universe');
if(!validDay(d.day) || !d.funds.length || !d.received || new Set(d.funds.map(f=>f.code)).size!==d.funds.length) throw new Error('无效目录');
const book=new MarketBook(target);
try {
  if ((book.info()?.day ?? '')>d.day) throw new Error('不能倒退本地目录');
  const ids=new Set([...orderedIds(d.funds.map(f=>f.code)),...benchmarkIds]);
  let readCount=0;
  for(const id of ids) {
    const fallback='fallback/'+id;
    if(!existsSync(file(id)) && !existsSync(file(fallback))) continue;
    const p:Packet=existsSync(file(id))?read<Packet>(id):{id};
    if((!p.history || !p.adjusted) && existsSync(file(fallback))) {
      const q=read<Packet>(fallback);
      if(q.id!==id) throw new Error('备用标的错位');
      p.history ||= q.history;p.adjusted ||= q.adjusted;
    }
    if(p.id!==id) throw new Error('行情标识不符');
    for (const section of [p.history,p.adjusted]) {
      if(!section) continue;
      if(!section.value.rows.every((r,i,a)=>goodDay(r) && r.day<=d.day && (!i || r.day>a[i-1].day))) throw new Error('异常行情 '+id);
    }
    book.save(p);
    readCount++;
  }
  book.saveDirectory(d);
  const info=buildSnapshot(book,d,new Date());
  if(info.complete){
    book.set('verified',info.day);
    if(afterReviewTime(Date.parse(d.received),info.day))book.set('reviewed',info.day);
  }
  book.status({phase:info.complete?'ready':'partial',updatedAt:new Date().toISOString(),note:'从独立本机缓存核验',completed:readCount,expected:ids.size});
  console.log({...info,baseDays:undefined,readCount});
}finally{book.close();}
