"""Create and verify a Finance release archive from a staged build."""

import argparse
import hashlib
import io
import os
import re
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

MANIFEST = 'SHA256SUMS'
REQUIRED = {'dist/index.html', 'package.json', 'package-lock.json', 'server/index.ts'}


def file_digest(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(64 * 1024), b''):
        digest.update(chunk)
    return digest.hexdigest()


def manifest_bytes(files):
    return ''.join(f'{digest}  ./{name}\n' for name, digest in sorted(files.items())).encode()


def validate_name(name):
    path = PurePosixPath(name)
    if path.is_absolute() or any(part in {'.git', '..', 'data', 'node_modules'} or part.startswith('.env') for part in path.parts):
        raise ValueError(f'Forbidden release path: {name}')
    if any(char in name for char in ('\\', '\r', '\n')) or re.search(r'\.(?:sqlite[\w.-]*|pem|key|p12)$', name, re.IGNORECASE):
        raise ValueError(f'Forbidden release path: {name}')


def verify(archive):
    files = {}
    names = set()
    manifest = None
    index = ''
    with tarfile.open(archive, 'r:gz') as package:
        for member in package:
            name = PurePosixPath(member.name).as_posix()
            validate_name(name)
            if name in names:
                raise ValueError(f'Duplicate archive entry: {name}')
            names.add(name)
            if member.isdir() and (member.mode & 0o005) == 0o005:
                continue
            if not member.isfile() or not (member.mode & 0o004):
                raise ValueError(f'Unexpected archive entry or permissions: {name}')
            with package.extractfile(member) as content:
                if name == MANIFEST:
                    manifest = content.read()
                elif name == 'dist/index.html':
                    index_bytes = content.read()
                    index = index_bytes.decode()
                    files[name] = hashlib.sha256(index_bytes).hexdigest()
                else:
                    files[name] = file_digest(content)
    if manifest is None or manifest != manifest_bytes(files):
        raise ValueError('SHA256SUMS does not match the complete archive')
    assets = set(re.findall(r'(?:src|href)="/(?:finance/)?(assets/[^"?#]+)"', index))
    missing = (REQUIRED | {f'dist/{asset}' for asset in assets}) - files.keys()
    if '<meta name="finance-shell" content="public"' in index and 'dist/finance-shell.js' not in files:
        missing.add('dist/finance-shell.js')
    if missing or not any(asset.endswith('.js') for asset in assets):
        raise ValueError(f'Missing release files or primary script: {sorted(missing)}')
    return len(files)


def seal(stage, archive):
    if not stage.is_dir() or stage == archive.parent or stage in archive.parents:
        raise ValueError('Use a staging directory and an output archive outside it')
    with tempfile.NamedTemporaryFile(dir=archive.parent) as temporary:
        files = {}
        with tarfile.open(temporary.name, 'w:gz') as package:
            for path in sorted(stage.rglob('*')):
                name = path.relative_to(stage).as_posix()
                validate_name(name)
                if path.is_symlink():
                    raise ValueError(f'Unexpected symbolic link: {name}')
                if path.is_dir():
                    directory = package.gettarinfo(str(path), arcname=f'./{name}')
                    directory.mode = 0o755
                    package.addfile(directory)
                    continue
                if name == MANIFEST:
                    continue
                if not path.is_file():
                    raise ValueError(f'Unexpected staging entry: {name}')
                member = package.gettarinfo(str(path), arcname=f'./{name}')
                member.mode = 0o755 if member.mode & 0o111 else 0o644
                with path.open('rb') as content:
                    files[name] = file_digest(content)
                    content.seek(0)
                    package.addfile(member, content)
            manifest = manifest_bytes(files)
            entry = tarfile.TarInfo(f'./{MANIFEST}')
            entry.mode = 0o644
            entry.size = len(manifest)
            package.addfile(entry, io.BytesIO(manifest))
        count = verify(temporary.name)
        os.link(temporary.name, archive)
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest='command', required=True)
    create = subcommands.add_parser('pack')
    create.add_argument('stage', type=Path)
    create.add_argument('archive', type=Path)
    check = subcommands.add_parser('verify')
    check.add_argument('archive', type=Path)
    args = parser.parse_args()
    try:
        archive = args.archive.resolve()
        count = seal(args.stage.resolve(), archive) if args.command == 'pack' else verify(archive)
        with archive.open('rb') as content:
            print(f'{file_digest(content)}  {archive} ({count} files verified)')
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
