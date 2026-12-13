/** Standalone, loopback-only preview using an isolated store and a frozen
 * public market seed. Never use a live application directory for a preview. */
import assert from 'node:assert/strict';
import {copyFileSync,constants,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import express from 'express';
import {Store} from '../server/store.ts';
import {MarketBook} from '../server/discovery/book.ts';
import {createApplication} from '../server/app.ts';
import {createWorkspaceWorker} from '../server/workspace-worker.ts';
import {createPosition,getSettings,saveSettings} from '../server/domain.ts';
import {watchInstrument} from '../shared/screen.ts';
import {toBar} from '../server/discovery/sources.ts';

const [seed,dist,folder,portText='3100']=process.argv.slice(2);
const port=Number(portText);
assert.ok(seed?.endsWith('/market.sqlite')&&dist&&folder&&Number.isInteger(port)&&port>=1024&&port<=65535,
  '用法 node scripts/preview-discovery.ts <公开行情目录/market.sqlite> <构建的 dist> <独立预览目录> [端口]');
assert.ok(readFileSync(resolve(dist,'index.html'),'utf8').includes('/finance/assets/'),'需要 /finance/ 构建');
const root=resolve(folder);
const flag=join(root,'.discovery-preview');
const marketFile=join(root,'market.sqlite');
if(!existsSync(root)){
  mkdirSync(root,{mode:0o700});
  copyFileSync(seed,marketFile,constants.COPYFILE_EXCL);
  writeFileSync(flag,'preview-v1',{flag:'wx',mode:0o600});
}
assert.equal(readFileSync(flag,'utf8'),'preview-v1','预览拒绝使用现有工作区');
const market=new MarketBook(marketFile);
const snapshot=market.snapshot();
assert.ok(snapshot?.info.complete,'请提供已通过核对的市场快照');
const store=new Store(join(root,'observer.sqlite'));
if(!store.get('settings','app')){
  const cfg=getSettings(store);
  cfg.reportEnabled=false;cfg.news.enabled=false;cfg.ai.enabled=false;
  saveSettings(store,cfg);
  for(const code of ['510300','512480']){
    const row=snapshot.rows.find(r=>r.code===code);
    if(!row?.available)continue;
    const instrument=watchInstrument(row);
    store.put('instruments',instrument);
    store.put('positions',createPosition({holdingEnabled:false},instrument.id));
  }
}
const unavailable=async():Promise<never>=>{throw new Error('本机快照预览未连接外部服务');};
const service=createApplication({
  store,market,previewDay:snapshot.info.day,serverAiKey:'',token:'',publicBasePath:'/finance',staticDir:resolve(dist),
  fetchImpl:unavailable,canDeliver:()=>false,
  engineOptions:{
    quoteFetcher:async i=>{
      const r=snapshot.rows.find(v=>v.code===i.priceId.slice(2));
      if(!r?.available || !r.values.price)return unavailable();
      return {price:String(r.values.price),instrumentId:i.id,currency:i.currency,source:'本机收盘预览',quality:'stale',
        changePercent:r.values.ret1===undefined?undefined:String(r.values.ret1),asOf:snapshot.info.day+'T07:00:00.000Z',
        receivedAt:snapshot.info.publishedAt};
    },
    barFetcher:async(i,o)=>{
      if(o?.interval&&o.interval!=='1d')return unavailable();
      const q=market.packet(i.priceId);
      const data=q.history?.value.rows.filter(v=>v.day>=(q.profile?.value.established??''));
      if(!data?.length)return unavailable();
      return data.slice(-300).map(toBar);
    }
  }
});
const app=express();
app.disable('x-powered-by');
app.get('/',(_,res)=>res.redirect('/finance/#discover'));
app.use('/finance/api/v1',(req,res,next)=>{
  if(/^\/(?:channels|settings|news\/refresh|notifications|ai\/|reports\/send|alerts\/)/.test(req.path)&&!['GET','HEAD'].includes(req.method))
    return res.status(409).json({error:'本机快照预览不保存外部凭据，也不发送通知。'});
  next();
});
app.use('/finance',service.app);
const worker=createWorkspaceWorker(store,service);
const server=app.listen(port,'127.0.0.1',()=>{
  console.log('本机行情预览 '+snapshot.info.day+' · http://127.0.0.1:'+port+'/finance/#discover');
  worker.pulse();
});
const timer=setInterval(worker.pulse,5000);timer.unref();
let stopping=false;
async function stop(){
  if(stopping)return;
  stopping=true;clearInterval(timer);
  await Promise.all([worker.drain(),new Promise(resolve=>server.close(resolve))]);
  worker.release();store.close();market.close();
}
process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
