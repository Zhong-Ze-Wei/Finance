import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Dashboard } from '../shared/contracts.ts';

// Always creates its own demo database/process. There is deliberately no BASE_URL
// option that might accidentally advance or mutate a user's production instance.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(join(tmpdir(), 'holdings-observer-smoke-'));
const dataDirectory = join(temporary, 'data');
const token = randomBytes(32).toString('hex');
let child: ChildProcess | undefined;
let logs = '';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function exited(process: ChildProcess): Promise<void> {
  if (process.exitCode !== null || process.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => process.once('exit', () => resolve()));
}
async function stop() {
  if (!child) return;
  const running = child; child = undefined;
  running.kill('SIGTERM');
  await Promise.race([exited(running), pause(3000)]);
  if (running.exitCode === null && running.signalCode === null) { running.kill('SIGKILL'); await exited(running); }
}
async function start(directory: string): Promise<string> {
  logs = '';
  child = spawn(process.execPath, ['server/index.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: directory, API_TOKEN: token, DEMO_MODE: 'true', AI_BASE_URL: '', AI_API_KEY: '', AI_MODEL: '', AIPING_API_KEY:'', TAVILY_API_KEY:'', LOGIN_PASSWORD_HASH:'' },
  });
  let spawnError: Error | undefined;
  child.once('error', error => { spawnError = error; });
  child.stdout?.on('data', chunk => { logs = (logs + String(chunk)).slice(-20_000); });
  child.stderr?.on('data', chunk => { logs = (logs + String(chunk)).slice(-20_000); });
  for (let i = 0; i < 200; i++) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error(`应用启动失败 (${child.exitCode})：${logs.slice(-3000)}`);
    const match = logs.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
    if (match && Number(match[1]) > 0) {
      const base = `http://127.0.0.1:${match[1]}`;
      try { const response = await fetch(`${base}/api/v1/health`, { signal: AbortSignal.timeout(1000) }); if (response.ok) return base; } catch { /* process is still starting */ }
    }
    await pause(100);
  }
  throw new Error(`应用未在 20 秒内输出可访问的实际端口：${logs.slice(-3000)}`);
}
async function request(base: string, path: string, body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  assert.ok(response.ok, `${path} 返回 ${response.status}: ${(await response.clone().text()).slice(0, 500)}`);
  return response.json();
}
async function backupDatabase(destination: string) {
  const process = spawn(globalThis.process.execPath, ['scripts/backup.ts', destination], { cwd: root, env: { ...globalThis.process.env, DATA_DIR: dataDirectory }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; process.stdout?.on('data', data => { output += data; }); process.stderr?.on('data', data => { output += data; });
  await exited(process); assert.equal(process.exitCode, 0, `备份失败：${output}`);
}

try {
  let base = await start(dataDirectory);
  const initial = await request(base, '/dashboard') as Dashboard;
  assert.equal(initial.settings.demoMode, true);
  assert.ok(initial.positions.length >= 2, '演示应包含 ETF 与数字资产持仓');
  assert.ok(initial.positions.every(position => position.quote?.quality === 'demo'), '演示必须明确标记模拟行情');
  await request(base, '/demo/advance', {});
  let current: Dashboard | undefined;
  for (let i = 0; i < 30; i++) {
    current = await request(base, '/dashboard') as Dashboard;
    if (current.events.some(event => event.kind === 'rule') && current.deliveries.some(delivery => delivery.status === 'preview')) break;
    await pause(200);
  }
  assert.ok(current?.events.some(event => event.kind === 'rule'), '价格变化应产生规则事件');
  assert.ok(current?.deliveries.some(delivery => delivery.status === 'preview'), '演示应生成邮件预览');
  assert.ok(current?.deliveries.every(delivery => delivery.status !== 'accepted'), '演示不得发送真实消息');
  const ids = current!.events.map(event => event.id).sort();
  const backupFile = join(temporary, 'snapshot.sqlite');
  await backupDatabase(backupFile);
  await stop();
  base = await start(dataDirectory);
  const restarted = await request(base, '/dashboard') as Dashboard;
  assert.deepEqual(restarted.events.map(event => event.id).sort(), ids, '重启应保留事件且不重复生成');
  await stop();
  const restoredDirectory = join(temporary, 'restored');
  await mkdir(restoredDirectory); await copyFile(backupFile, join(restoredDirectory, 'observer.sqlite'));
  base = await start(restoredDirectory);
  const restored = await request(base, '/dashboard') as Dashboard;
  assert.deepEqual(restored.events.map(event => event.id).sort(), ids, '备份恢复应保留事件');
  assert.equal(restored.positions.length, initial.positions.length);
  console.log('Smoke passed: isolated demo → price rule → local email preview → restart persistence → SQLite snapshot restore.');
  console.log('No live AI requests or external messages are required by this test.');
} finally {
  await stop();
  await rm(temporary, { recursive: true, force: true });
}
