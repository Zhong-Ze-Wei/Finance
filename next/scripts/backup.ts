import { DatabaseSync, backup } from 'node:sqlite';
import { chmod, link, mkdir, open, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

async function snapshot(source: string, destination: string) {
  let partial: string | undefined;
  let sourceDb: DatabaseSync | undefined;
  try {
    await stat(source);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    partial = `${destination}.partial-${randomUUID()}`;
    const reservation = await open(partial, 'wx', 0o600); await reservation.close();
    sourceDb = new DatabaseSync(source, { readOnly: true });
    sourceDb.exec('PRAGMA busy_timeout=5000;');
    await backup(sourceDb,partial);
    sourceDb.close(); sourceDb=undefined;
    const verify=new DatabaseSync(partial);
    try {
      // Make the exported copy self-contained for restores.
      verify.exec('PRAGMA journal_mode=DELETE;');
      const result=verify.prepare('PRAGMA quick_check').get();
      if(!result || Object.values(result)[0]!=='ok')throw new Error('备份一致性检查失败');
    }finally{verify.close();}
    await chmod(partial,0o600);
    await link(partial,destination);
  }finally{
    sourceDb?.close();
    if(partial)await rm(partial,{force:true});
  }
}

async function exists(filename:string) {
  try{return (await stat(filename)).isFile();}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
}

const [argument,target,...extra]=process.argv.slice(2);
const all=argument==='--workspace-snapshot';
if(!argument || (all?!target:target!==undefined) || extra.length){
  console.error('用法：node scripts/backup.ts /absolute/path/backup.sqlite 或 node scripts/backup.ts --workspace-snapshot /absolute/path/staging');
  process.exitCode=1;
}else{
  const data=resolve(process.env.DATA_DIR || fileURLToPath(new URL('../data/',import.meta.url)));
  const destination=resolve(all?target:argument);
  const inside=relative(data,destination);
  try{
    if(!isAbsolute(inside) && inside!=='..' && !inside.startsWith(`..${sep}`))throw new Error('请将备份保存到运行数据目录之外');
    if(!all){
      await snapshot(resolve(data,'observer.sqlite'),destination);
      console.log(JSON.stringify({ok:true,path:destination,consistentSnapshot:true}));
    }else{
      await snapshot(resolve(data,'observer.sqlite'),resolve(destination,'observer.sqlite'));
      const accounts=resolve(data,'accounts.sqlite');
      let workspaces=0;
      if(await exists(accounts)){
        const registry=resolve(destination,'accounts.sqlite');
        await snapshot(accounts,registry);
        const copy=new DatabaseSync(registry,{readOnly:true});
        const ids=(()=>{try{return copy.prepare('SELECT id FROM users ORDER BY id').all().map(row=>String(row.id));}finally{copy.close();}})();
        for(const id of ids){
          if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('备份包含无效工作区标识');
          const source=resolve(data,'workspaces',id,'observer.sqlite');
          if(await exists(source)){
            await snapshot(source,resolve(destination,'workspaces',id,'observer.sqlite'));
            workspaces++;
          }
        }
      }
      // Public closes and the original publication order are needed to
      // replay saved filters. Take one shared copy after the private stores.
      const marketFile=resolve(data,'market.sqlite');
      const market=await exists(marketFile);
      if(market)await snapshot(marketFile,resolve(destination,'market.sqlite'));
      console.log(JSON.stringify({ok:true,path:destination,consistentSnapshot:true,workspaces,market}));
    }
  }catch(error){
    console.error(`备份失败：${(error as NodeJS.ErrnoException).code==='EEXIST'?'目标文件已存在，未覆盖':error instanceof Error?error.message:String(error)}`);
    process.exitCode=1;
  }
}
