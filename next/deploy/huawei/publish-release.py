"""Validate locally by default. --apply uses one explicitly selected SSH host."""
import argparse
import importlib.util
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
ops = Path(__file__).resolve().parent
module = importlib.util.spec_from_file_location('bundle', ops / 'prepare-release.py')
bundle = importlib.util.module_from_spec(module)
module.loader.exec_module(bundle)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('folder', type=Path)
parser.add_argument('--target', help='Existing Finance SSH host or authorized user@host')
parser.add_argument('--interface', help='Direct macOS interface such as en1')
parser.add_argument('--password', action='store_true', help='Prompt via SSH terminal once, never via command arguments')
parser.add_argument('--apply', action='store_true', help='Transfer and switch on the selected Finance server')
args = parser.parse_args()
root = args.folder.resolve()
manifest = bundle.verify(root)
script = (ops / 'install-release.sh').read_text()
subprocess.run(['sh', '-n'], input=script.encode(), check=True)
if args.apply and (not args.target or not re.fullmatch(r'(?:root@)?[a-zA-Z0-9][a-zA-Z0-9.-]{0,180}', args.target)):
    parser.error('Specify the authorized Finance host with --target')
if args.interface and not re.fullmatch(r'en[0-9]{1,3}', args.interface):
    parser.error('Expected a macOS en interface')
with tempfile.TemporaryFile(dir=root) as stream:
    # No passwords, SSH keys, .env files or personal databases on the wire.
    with tarfile.open(fileobj=stream, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for name in bundle.RELEASE:
            tar.add(root / name, arcname=name, recursive=False)
    stream.seek(0)
    with tarfile.open(fileobj=stream, mode='r:') as tar:
        if tuple(tar.getnames()) != bundle.RELEASE or not all(f.isfile() for f in tar):
            raise ValueError('Unexpected payload')
    if not args.apply:
        print('Local verification completed. No SSH or deployment attempted.')
        sys.exit(0)
    stream.seek(0)
    if bundle.git('rev-parse', 'HEAD') != manifest['commit'] or bundle.git('status', '--porcelain', '--', 'deploy/huawei/install-release.sh'):
        raise ValueError('Verify and stage the current revision before publishing')
    argv = ['ssh', '-T', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12',
            '-o', 'ForwardAgent=no', '-o', 'ServerAliveInterval=20', '-o', 'NumberOfPasswordPrompts=1']
    if args.interface:
        argv += ['-o', 'ProxyCommand=nc -b '+args.interface+' %h %p']
    if args.password:
        argv += ['-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no']
    argv += [args.target, shlex.join(['sh', '-c', script, 'install-release', manifest['commit'][:12],
                                     *(manifest['sha256'][name] for name in bundle.RELEASE)])]
    sys.exit(subprocess.run(argv, stdin=stream).returncode)
