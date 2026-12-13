import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from './store.ts';

const script = fileURLToPath(new URL('../deploy/huawei/check-data-compatibility.mjs', import.meta.url));
const currentRelease = fileURLToPath(new URL('../', import.meta.url));
const member = '7fac54a8-2ff3-4af2-90c9-af4fdb9e655e';

test('release check sees live owner and member balances, and preserves the databases', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'finance-release-check-'));
  const oldRelease = join(scratch, 'old');
  mkdirSync(join(oldRelease, 'server'), { recursive: true });
  writeFileSync(join(oldRelease, 'server/domain.ts'), `export function createPosition() { return { averageCost:'0' }; }`);
  const data = join(scratch, 'data');
  const ownerFile = join(data, 'observer.sqlite');
  const memberFile = join(data, 'workspaces', member, 'observer.sqlite');
  const owner = new Store(ownerFile);
  const workspace = new Store(memberFile);
  function run(release: string, directory = data) {
    return spawnSync(process.execPath, [script, release], { env: { ...process.env, DATA_DIR: directory }, encoding: 'utf8', timeout: 10_000 });
  }
  try {
    owner.put('positions', { id: 'legacy-zero', quantity: '1', averageCost: '0' });
    workspace.put('positions', { id: 'known-zero', quantity: '1', averageCost: '0', averageCostKnown: true });
    const compatible = run(oldRelease);
    assert.equal(compatible.status, 0, compatible.stderr);
    assert.deepEqual(JSON.parse(compatible.stdout), { databases: 2, requiresPendingCost: false, requiresTotalCost:false, compatible: true, supportsPendingCost: false, supportsTotalCost:false });

    owner.put('positions', { id: 'balance-owner', quantity: '0.02', averageCost: '0', averageCostKnown: false });
    assert.equal(run(oldRelease).status, 1);
    owner.remove('positions', 'balance-owner');
    // The workspace has no active registry entry, but its retained balance still matters.
    workspace.put('positions', { id: 'balance-member', quantity: '0.02', averageCost: '0', averageCostKnown: false });
    const previousBytes = [ownerFile, memberFile].map(path => readFileSync(path));
    const blocked = run(oldRelease);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /待补均价/);
    assert.ok(!blocked.stderr.includes(member));
    assert.deepEqual(JSON.parse(blocked.stdout), { databases: 2, requiresPendingCost: true, requiresTotalCost:false, compatible: false, supportsPendingCost: false, supportsTotalCost:false });
    assert.equal(run(currentRelease).status, 0);
    assert.deepEqual([ownerFile, memberFile].map(path => readFileSync(path)), previousBytes);
    assert.equal(workspace.get<{averageCostKnown: boolean}>('positions', 'balance-member')?.averageCostKnown, false);
    workspace.remove('positions','balance-member');
    owner.put('positions',{id:'exact',quantity:'3',averageCost:'3.333333333333333333',manualTotalCost:'10'});
    assert.match(run(oldRelease).stderr,/精确总成本/);
    assert.equal(run(currentRelease).status,0);
    owner.remove('positions','exact');
    workspace.put('holdingLedgers',{id:'exact',opening:{quantity:'3',averageCost:'3.333333333333333333',carryingCost:'10'},trades:[]});
    const ledgerOnly = run(oldRelease);
    assert.equal(ledgerOnly.status,1);
    assert.match(ledgerOnly.stderr,/精确总成本/);
    assert.equal(run(currentRelease).status,0);
    assert.equal(run(oldRelease, 'relative-path').status, 1);
  } finally {
    workspace.close();
    owner.close();
    rmSync(scratch, { recursive: true });
  }
});
