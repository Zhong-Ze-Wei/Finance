import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const workspaceId = /^[a-f0-9-]{36}$/;

function workspaceFiles(directory) {
  const root = join(directory, 'workspaces');
  let ids;
  try { ids = readdirSync(root); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    ids = [];
  }
  return [join(directory, 'observer.sqlite'), ...ids.filter(id => workspaceId.test(id))
    .map(id => join(root, id, 'observer.sqlite'))];
}

function scanBalances(directory) {
  let databases = 0;
  let requiresPendingCost = false;
  let requiresTotalCost = false;
  for (const filename of workspaceFiles(directory)) {
    const file = statSync(filename, { throwIfNoEntry: false });
    if (!file) continue;
    if (!file.isFile()) throw new Error('Invalid workspaces database');
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const row = db.prepare(`SELECT 1 FROM records WHERE collection = 'positions'
        AND json_type(value, '$.averageCostKnown') = 'false' LIMIT 1`).get();
      requiresPendingCost ||= Boolean(row);
      requiresTotalCost ||= Boolean(db.prepare(`SELECT 1 FROM records WHERE
        (collection='positions' AND json_type(value, '$.manualTotalCost')='text')
        OR (collection='holdingLedgers' AND json_type(value, '$.opening.carryingCost')='text') LIMIT 1`).get());
      databases++;
    } finally {
      db.close();
    }
  }
  return { databases, requiresPendingCost, requiresTotalCost };
}

async function supportsPendingCosts(release) {
  // Probe the candidate's accounting and monitoring behavior without starting it.
  const domain = await import(pathToFileURL(join(release, 'server/domain.ts')).href);
  const instrument = { id: 'compatibility-balance', currency: 'USDT', name: '兼容性检查' };
  const asOf = '2026-01-01T00:00:00.000Z';
  const date = new Date(asOf);
  const quote = { instrumentId: instrument.id, currency: instrument.currency, price: '20', asOf, receivedAt: asOf, quality: 'fresh', source: 'probe' };
  const balance = domain.createPosition({ quantity: '2', averageCost: '0', averageCostKnown: false }, instrument.id, date);
  if (balance.averageCostKnown !== false) return false;
  const position = domain.positionView(balance, instrument, quote);
  if (position.marketValue !== '40' || position.costValue !== null || position.profit !== null || position.profitPercent !== null) return false;
  const rule = domain.validateRule({ positionId: position.id, metric: 'profit', operator: 'above', threshold: '1', initialTrigger: true });
  const result = domain.evaluateRule(rule, position, quote, undefined, date);
  return result.reason === 'cost_required' && result.event === null;
}

async function supportsTotalCosts(release) {
  const domain = await import(pathToFileURL(join(release,'server/domain.ts')).href);
  const {holdingLedgerTotals} = await import(pathToFileURL(join(release,'shared/holding.ts')).href);
  const instrument = {id:'compatibility-total-cost', currency:'CNY'};
  const position = domain.createPosition({quantity:'3',manualTotalCost:'10'},instrument.id);
  const view = domain.positionView(position,instrument,{price:'4',currency:'CNY'});
  if (position.manualTotalCost!=='10' || view.costValue!=='10' || view.profit!=='2') return false;
  const ledger = {id:position.id,opening:{quantity:'3',averageCost:position.averageCost,carryingCost:'10'},trades:[]};
  return holdingLedgerTotals(ledger,'long').holdingSummary?.carryingCost==='10';
}

export async function checkDataCompatibility(directory, release) {
  if (!directory || !release || !isAbsolute(directory) || !isAbsolute(release)) throw new Error('Expected absolute paths');
  if (!statSync(release).isDirectory()) throw new Error('Invalid release directory');
  const [supportsPendingCost,supportsTotalCost] = await Promise.all([
    supportsPendingCosts(release).catch(()=>false),supportsTotalCosts(release).catch(()=>false),
  ]);
  if (supportsPendingCost && supportsTotalCost) return { compatible: true, supportsPendingCost, supportsTotalCost };
  const scan = scanBalances(directory);
  const compatible = (supportsPendingCost || !scan.requiresPendingCost) && (supportsTotalCost || !scan.requiresTotalCost);
  return { ...scan, compatible, supportsPendingCost, supportsTotalCost };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkDataCompatibility(process.env.DATA_DIR, process.argv[2]);
    console.log(JSON.stringify(result));
    if (!result.compatible) {
      const features = [result.requiresPendingCost && !result.supportsPendingCost && '待补均价',
        result.requiresTotalCost && !result.supportsTotalCost && '精确总成本'].filter(Boolean).join('、');
      console.error(`Finance 数据含${features}。请使用支持该状态的版本或与目标版本匹配的快照。`);
      process.exitCode = 1;
    }
  } catch {
    console.error('Finance 无法验证工作区数据与版本兼容性。');
    process.exitCode = 1;
  }
}
