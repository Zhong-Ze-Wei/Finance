import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { MarketBook } from './discovery/book.ts';
import { marketWorker } from './discovery/background.ts';
import { Store } from './store.ts';
import { AIPING_BASE } from './ai.ts';
import { DEFAULT_SETTINGS, getSettings, saveSettings } from './domain.ts';
import { createApplication } from './app.ts';
import { seedDemo } from './engine.ts';
import { createManagedWorkspaces } from './managed-workspaces.ts';
import { createWorkspaceWorker } from './workspace-worker.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3100);
const token = process.env.API_TOKEN ?? '';
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port');
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && token.length < 24) throw new Error('Non-loopback deployment requires API_TOKEN of at least 24 characters');
if (token && token.length < 24) throw new Error('API_TOKEN must contain at least 24 characters');
const dataDir = resolve(process.env.DATA_DIR ?? resolve(root, 'data'));
mkdirSync(dataDir, {recursive: true, mode: 0o700});
const store = new Store(resolve(dataDir, 'observer.sqlite'));
if (!store.get('settings', 'app')) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  if (process.env.AI_BASE_URL) settings.ai.baseUrl = process.env.AI_BASE_URL;
  if (process.env.AI_API_KEY) settings.ai.apiKey = process.env.AI_API_KEY;
  if (process.env.AI_MODEL) { settings.ai.model = process.env.AI_MODEL; settings.ai.enabled = true; }
  if (process.env.AIPING_API_KEY?.trim()) settings.ai = {...settings.ai,enabled:true,protocol:'openai',baseUrl:AIPING_BASE,apiKey:'',model:['DeepSeek-V4.1-Flash-1017','GLM-5.3-Flash'].includes(process.env.AI_MODEL ?? '')?process.env.AI_MODEL!:'DeepSeek-V4.1-Flash-1017',officialOnly:true};
  saveSettings(store, settings);
  if (process.env.DEMO_MODE === 'true') seedDemo(store);
}
if (process.env.DEMO_MODE !== undefined && process.env.DEMO_MODE !== '') {
  if (!['true','false'].includes(process.env.DEMO_MODE)) { store.close(); throw new Error('DEMO_MODE must be true or false'); }
  if (getSettings(store).demoMode !== (process.env.DEMO_MODE === 'true')) {
    store.close();
    throw new Error('启动模式与现有数据库不一致：正式运行请使用独立真实 DATA_DIR；演示请使用 --demo 和独立演示库。原数据库未清空或切换。');
  }
}
const marketFile=resolve(dataDir,'market.sqlite');
const market = new MarketBook(marketFile);
const closing = marketWorker(marketFile,market,!getSettings(store).demoMode && process.env.FINANCE_MARKET_AUTO!=='false');
const services = createApplication({store, market, dataDir, token, alertApiToken: process.env.ALERT_API_TOKEN, loginPasswordHash: process.env.LOGIN_PASSWORD_HASH, publicBasePath: process.env.PUBLIC_BASE_PATH, allowPrivateWebhooks: process.env.ALLOW_PRIVATE_WEBHOOKS === 'true'});
const managedEnabled=process.env.FINANCE_ACCOUNTS==='true';
if(managedEnabled && (!token || getSettings(store).demoMode)){
  store.close();
  throw new Error('FINANCE_ACCOUNTS requires API_TOKEN and live data mode');
}
const managed=managedEnabled?createManagedWorkspaces(dataDir,services,process.env.PUBLIC_BASE_PATH):null;
const worker=createWorkspaceWorker(store,services);
function pulse(){
  worker.pulse();
  managed?.pulse();
  closing.pulse();
}
const server=(managed?.app??services.app).listen(port,host,()=>{
  const address=server.address();
  const actualPort=typeof address==='object'&&address?address.port:port;
  console.log(`Local: http://${host==='0.0.0.0'?'127.0.0.1':host}:${actualPort}`);
  console.log(`Mode: ${getSettings(store).demoMode?'demo (no outbound notifications)':'live'}; storage: SQLite; authentication: ${managed?'managed workspaces':token?'token':'loopback only'}`);
  pulse();
});
const interval=setInterval(pulse,5000);
interval.unref();
let stopping=false;
async function stop(){
  if(stopping)return;
  stopping=true;
  clearInterval(interval);
  const closed=new Promise<void>(resolve=>server.close(()=>resolve()));
  await Promise.race([
    Promise.allSettled([closed,worker.drain(),managed?.drain(),closing.stop()]),
    new Promise(resolve=>setTimeout(resolve,25000)),
  ]);
  worker.release();
  managed?.close();
  market.close();
  store.close();
  process.exit(0);
}
process.on('SIGINT',()=>void stop());
process.on('SIGTERM',()=>void stop());
