import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Store } from './store.ts';
import { getSettings, saveSettings } from './domain.ts';

test('explicit live/demo mode cannot start against the opposite existing database', () => {
  for (const existingDemo of [true,false]) {
    const dataDir=mkdtempSync(join(tmpdir(),'observer-mode-'));
    const store=new Store(join(dataDir,'observer.sqlite'));
    const settings=getSettings(store); settings.demoMode=existingDemo; saveSettings(store,settings); store.close();
    try {
      const run=spawnSync(process.execPath,['server/index.ts'],{cwd:fileURLToPath(new URL('../',import.meta.url)),env:{...process.env,HOST:'127.0.0.1',PORT:'0',DATA_DIR:dataDir,DEMO_MODE:String(!existingDemo),API_TOKEN:''},encoding:'utf8',timeout:5000});
      assert.equal(run.status,1); assert.match(run.stderr,/启动模式与现有数据库不一致/);
      const check=new Store(join(dataDir,'observer.sqlite')); try{assert.equal(getSettings(check).demoMode,existingDemo);}finally{check.close();}
    } finally {rmSync(dataDir,{recursive:true,force:true});}
  }
});
