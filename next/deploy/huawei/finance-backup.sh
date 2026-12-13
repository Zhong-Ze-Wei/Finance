#!/bin/sh
set -eu
umask 077
backup_dir=/var/backups/finance
mkdir -p "$backup_dir"
backup_stamp=$(date -u +%Y%m%dT%H%M%SZ)
staging=$(mktemp -d "$backup_dir/.pending-$backup_stamp.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT
trap 'exit 1' HUP INT TERM

cd /opt/finance/current
DATA_DIR=/var/lib/finance /opt/node-v24.21.0-linux-x64/bin/node scripts/backup.ts --workspace-snapshot "$staging"
cp /etc/finance/finance.env "$staging/finance.env"
chmod 600 "$staging/finance.env"

snapshot="$backup_dir/daily-$backup_stamp-${staging##*.}"
mv -T -- "$staging" "$snapshot"
printf 'Finance snapshot: %s\n' "$snapshot"

find "$backup_dir" -maxdepth 1 -type d -name 'daily-????????T??????Z-????????' -mtime +14 -exec rm -rf -- {} +
find "$backup_dir" -maxdepth 1 -type f -name 'observer-*.sqlite' -mtime +14 -delete
find "$backup_dir" -maxdepth 1 -type f -name 'config-*.env' -mtime +14 -delete
