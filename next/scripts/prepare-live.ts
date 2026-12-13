import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Store } from '../server/store.ts';
import { DEFAULT_SETTINGS, getSettings, saveSettings } from '../server/domain.ts';
import { importLegacy } from '../server/migration.ts';
import { getBoard, saveBoard } from '../server/board.ts';
import { readLocalLegacy } from './legacy-source.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const apply = process.argv.includes('--apply');
if (process.argv.slice(2).some(arg => arg !== '--apply')) throw new Error('用法：node scripts/prepare-live.ts [--apply]；默认只预检');
const store = new Store(apply ? resolve(root, 'data/live/observer.sqlite') : ':memory:');
try {
  if (store.get('meta', 'liveSetup')) {
    console.log(JSON.stringify({alreadyPrepared:true,items:store.list('positions').length,demo:getSettings(store).demoMode}));
  } else {
    const snapshot = readLocalLegacy();
    if (store.list('positions').length || getSettings(store).demoMode) throw new Error('正式目标库已有数据；初始化不会覆盖，请使用导入页面核对');
    const preview = importLegacy(store, { cards:snapshot.cards });
    if (preview.errors.length) {
      console.log(JSON.stringify({ready:false,errorCount:preview.errors.length,errors:preview.errors.map(x=>({index:x.index,code:x.code}))}));
      process.exitCode = 1;
    } else {
      if (apply) {
        store.transaction(() => {
          const imported = importLegacy(store, {cards:snapshot.cards,dryRun:false});
          if (!imported.committed) throw new Error('迁移事务失败，正式库未替换');
          const settings = structuredClone(DEFAULT_SETTINGS);
          if (snapshot.gateway) settings.ai = {...settings.ai,...snapshot.gateway,enabled:true};
          settings.news.enabled = true; settings.news.autoAnalyze = false;
          settings.news.maxItems = 8; settings.news.intervalMinutes = 60;
          saveSettings(store,settings);
          const receipts = store.list<{positionId:string;source:{order?:number;visible?:boolean}}>('legacyImports');
          receipts.sort((a,b)=>(a.source.order??0)-(b.source.order??0));
          saveBoard(store,{version:getBoard(store).version,order:receipts.map(r=>r.positionId),hiddenIds:receipts.filter(r=>r.source.visible===false).map(r=>r.positionId)});
          store.put('meta',{id:'liveSetup',preparedAt:new Date().toISOString(),source:'local legacy account',items:imported.imported,holdingCount:imported.positions.filter(p=>p.holdingEnabled!==false).length,mailConfigured:false});
        });
        const envPath = resolve(root,'.env');
        const env = existsSync(envPath) ? parseEnv(readFileSync(envPath,'utf8')) : {};
        env.HOST = '127.0.0.1'; env.DATA_DIR = './data/live'; env.DEMO_MODE = 'false';
        if (snapshot.proxy) {
          env.NODE_USE_ENV_PROXY = '1'; env.HTTP_PROXY = snapshot.proxy; env.HTTPS_PROXY = snapshot.proxy;
          env.NO_PROXY = '127.0.0.1,localhost,::1,.sina.com.cn,.sinajs.cn,.sina.cn';
        }
        // Retain existing environment options. Credentials stay in the private
        // server database and are never emitted into frontend build variables.
        writeFileSync(envPath,Object.entries(env).map(([k,v])=>`${k}=${JSON.stringify(v)}`).join('\n')+'\n',{mode:0o600});
        chmodSync(envPath,0o600);
      }
      console.log(JSON.stringify({ready:true,applied:apply,items:preview.positions.length,watchOnly:preview.positions.filter(p=>p.holdingEnabled===false).length,hidden:snapshot.cards.filter(c=>c.visible===false).length,aiConfigured:!!snapshot.gateway,news:'real collection enabled; automatic AI disabled',mail:'not configured; no preview channel or outbound delivery',oldDatabase:'read only'}));
    }
  }
} finally { store.close(); }
