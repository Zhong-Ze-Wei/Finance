// Offline sizing only. Repeat one public snapshot in memory to exercise a
// full multi-session filter. No generated snapshots ever enter a serving DB.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {statSync} from 'node:fs';
import {MarketBook} from '../server/discovery/book.ts';
import {screen} from '../server/discovery/screener.ts';
import {readSpec} from '../server/discovery/spec.ts';
import {templates} from '../shared/screen.ts';
import {factorIds,type Snapshot} from '../shared/discovery.ts';

const file=process.argv[2];
assert.ok(file?.endsWith('/market.sqlite'),'请传入已经关闭的公共行情缓存绝对路径');
const db=new DatabaseSync(file,{readOnly:true});
const last=db.prepare('SELECT info,data FROM snapshots ORDER BY day DESC,revision DESC LIMIT 1').get();
assert.ok(last);
const info:Snapshot['info']=JSON.parse(String(last.info));
assert.ok(info.complete&&info.baseDays.length>=20);
const rows:Snapshot['rows']=JSON.parse(gunzipSync(last.data as Uint8Array,{maxOutputLength:32_000_000}).toString());
db.close();
const {id,revision,publishedAt,...input}=info;
const bench=new MarketBook();
const runs=30;
const ms=(t:number)=>Math.round((performance.now()-t)*10)/10;
function measure(name:string,fn:()=>number) {
  const all=[];
  let t=performance.now();
  const groups=fn(),first=ms(t);
  for(let i=0;i<runs;i++){
    t=performance.now();
    assert.equal(fn(),groups);
    all.push(ms(t));
  }
  all.sort((a,b)=>a-b);
  return {name,groups,firstMs:first,p50Ms:all[14],p95Ms:all[28]};
}
try{
  for(const day of info.baseDays.slice(-20))bench.publish({...input,day},rows,new Date(day+'T12:00:00Z'));
  const latest=bench.info()!;
  const basic=readSpec(templates[0].spec);
  const days=readSpec({...basic,where:{during:{days:20,atLeast:10,where:{field:'med20',op:'gt',value:100}}}});
  const custom=readSpec({...basic,formulas:[{key:'f_depth',name:'回撤波动比',formula:'abs(dd252) / vol60'}],
    where:{during:{days:20,atLeast:12,where:{field:'f_depth',op:'gte',value:.6}}}});
  const samples=[basic,days,custom].map((s,i)=>measure(['single','20 sessions','20 with formula'][i],
    ()=>screen(bench,bench.snapshot(latest.id)!,s).groups.length));
  console.log(JSON.stringify({fixture:'one market day repeated in memory for sizing only',universe:info.universe,
    factors:factorIds.length,sourceMiB:Math.round(statSync(file).size/2**20),runs,samples,peakMiB:Math.ceil(process.resourceUsage().maxRSS/1024)}));
}finally{bench.close();}
