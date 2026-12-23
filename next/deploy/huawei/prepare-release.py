"""Build a /finance/ release from one clean commit and a public-only import."""
import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

OPS = Path(__file__).resolve().parent
ROOT = OPS.parent.parent
SEAL = OPS / 'seal-release.py'
PAYLOAD = ['package.json', 'package-lock.json', 'server', 'scripts', 'shared', 'web', 'THIRD_PARTY_NOTICES.md']
# Vite reads the JSX transform from tsconfig even when tsc is run separately.
BUILD = ['index.html', 'vite.config.ts', 'tsconfig.json', 'public']
RELEASE = ('release.tar.gz', 'market.sqlite')
SENSITIVE = re.compile(rb'(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|QC-[0-9a-fA-F]{24,}|tvly-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{25,})')


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as src:
        for block in iter(lambda: src.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT).decode().strip()


def seed_info(file, target=None):
    if file.name != 'market.sqlite' or not file.is_file() or file.is_symlink():
        raise ValueError('Only a fresh market.sqlite import is supported')
    if Path(str(file) + '-wal').exists() and Path(str(file) + '-wal').stat().st_size:
        raise ValueError('Stop the import and checkpoint it before packaging')
    db = sqlite3.connect(file.resolve().as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        def scalar(query):
            return db.execute(query).fetchone()[0]
        if scalar('PRAGMA quick_check') != 'ok':
            raise ValueError('Invalid market file')
        tables = set(row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'"))
        if tables != {'state', 'directory', 'packets', 'archive', 'snapshots', 'runs'}:
            raise ValueError('Unexpected tables. Never use workspace data.')
        if scalar("SELECT count(*) FROM sqlite_master WHERE type IN ('view','trigger')"):
            raise ValueError('Unexpected SQL view or trigger')
        if scalar('SELECT count(*) FROM archive') or scalar('SELECT count(*) FROM runs'):
            raise ValueError('Live caches and watch archives must not be exported')
        keys = set(row[0] for row in db.execute('SELECT k FROM state'))
        if keys - {'status', 'calendar', 'verified', 'reviewed'}:
            raise ValueError('Unexpected state in seed')
        if scalar('SELECT count(*) FROM snapshots') != 1 or scalar('SELECT count(*) FROM directory') != 1:
            raise ValueError('Only a single verified import is supported')
        if any(not re.fullmatch(r'(sh|sz)[0-9]{6}', row[0]) for row in db.execute('SELECT id FROM packets')):
            raise ValueError('Unexpected market identifier')
        info = json.loads(scalar('SELECT info FROM snapshots'))
        if not info['complete'] or info['universe'] < 800 or info['coverage'] < .995:
            raise ValueError('Snapshot failed the coverage gate')
        if info['day'] != scalar('SELECT day FROM directory') or json.loads(scalar("SELECT v FROM state WHERE k='verified'")) != info['day']:
            raise ValueError('Inconsistent directory date')
        if target:
            if target.exists():
                raise FileExistsError(target)
            db.execute('VACUUM INTO ?', (str(target),))
            target.chmod(0o600)
        return {key: info[key] for key in ('id', 'day', 'universe', 'coverage', 'relative')}
    finally:
        db.close()


def verify(folder):
    manifest = json.loads((folder / 'manifest.json').read_text())
    if not re.fullmatch(r'[a-f0-9]{40}', manifest['commit']):
        raise ValueError('Invalid revision')
    if not re.fullmatch(r'index-[A-Za-z0-9_-]+\.js', manifest['asset']):
        raise ValueError('Invalid application asset')
    for name in RELEASE:
        path = folder / name
        if path.is_symlink() or sha(path) != manifest['sha256'][name]:
            raise ValueError('Digest mismatch for ' + name)
    subprocess.run([sys.executable, str(SEAL), 'verify', str(folder / RELEASE[0])], check=True)
    if seed_info(folder / RELEASE[1]) != manifest['seed']:
        raise ValueError('Market metadata mismatch')
    print('Verified', manifest['commit'][:12], manifest['asset'], manifest['seed']['day'], flush=True)
    return manifest


def prepare(folder, market, node):
    os.umask(0o077)
    revision = git('rev-parse', 'HEAD')
    if git('status', '--porcelain', '--untracked-files=all', '--', *PAYLOAD, *BUILD, 'deploy/huawei'):
        # deployment.txt is a machine-local run log, never part of the artifact.
        dirty = git('status', '--porcelain', '--untracked-files=all', '--', *PAYLOAD, *BUILD,
                    'deploy/huawei', ':(exclude)deploy/huawei/deployment.txt')
        if dirty:
            raise ValueError('Commit the release inputs first')
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    info = seed_info(market, folder / RELEASE[1])
    with tempfile.TemporaryDirectory(dir=folder, prefix='.build-') as tmp:
        temp = Path(tmp)
        stage = temp / 'stage'
        stage.mkdir()
        prefix = git('rev-parse', '--show-prefix').rstrip('/')
        tree = revision + (':' + prefix if prefix else '')
        archive = temp / 'source.tar'
        subprocess.run(['git', 'archive', '--format=tar', '--output='+str(archive), tree, *PAYLOAD, *BUILD],
                       cwd=git('rev-parse', '--show-toplevel'), check=True)
        subprocess.run(['tar', '-xf', str(archive), '-C', str(stage)], check=True)
        # The build sees the committed source, no local .env files or VITE_ overrides.
        link = stage / 'node_modules'
        link.symlink_to(ROOT / 'node_modules', target_is_directory=True)
        try:
            env = {k: v for k, v in os.environ.items() if k in ('HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL')}
            subprocess.run([node, 'node_modules/vite/bin/vite.js', 'build', '--base=/finance/'],
                           cwd=stage, env=env, check=True)
        finally:
            link.unlink()
        for name in BUILD:
            path = stage / name
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
        for file in stage.rglob('*'):
            if file.is_symlink():
                raise ValueError('Links not allowed in release')
            if file.is_file() and SENSITIVE.search(file.read_bytes()):
                raise ValueError('Potential credential in ' + str(file.relative_to(stage)))
        asset = re.search(r'src="/finance/assets/(index-[A-Za-z0-9_-]+\.js)"',
                          (stage / 'dist/index.html').read_text()).group(1)
        subprocess.run([sys.executable, str(SEAL), 'pack', str(stage), str(folder / RELEASE[0])], check=True)
        shutil.copytree(stage / 'dist', folder / 'dist')
    manifest = {'commit': revision, 'created': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                'asset': asset, 'seed': info, 'sha256': {name: sha(folder / name) for name in RELEASE}}
    (folder / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    verify(folder)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--market', type=Path)
    parser.add_argument('--node', default='node')
    parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    if args.verify:
        verify(args.folder.resolve())
    elif args.market:
        prepare(args.folder.resolve(), args.market, str(Path(shutil.which(args.node) or args.node).resolve()))
    else:
        parser.error('Supply --market with a new market.sqlite import or use --verify')
