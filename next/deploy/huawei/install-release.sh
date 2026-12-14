#!/bin/sh
# Run only through publish-release.py, with a verified private tar stream.
set -eu
umask 077
test "$(id -u)" = 0
test "$#" = 3
revision=$1
code_sha=$2
market_sha=$3
printf '%s\n' "$revision" | grep -Eq '^[0-9a-f]{12}$'
printf '%s\n' "$code_sha" | grep -Eq '^[0-9a-f]{64}$'
printf '%s\n' "$market_sha" | grep -Eq '^[0-9a-f]{64}$'
exec 8>/run/lock/finance-install.lock
flock -n 8
# Debian installs runuser in /usr/sbin. The switch inherits this path too.
export PATH=/opt/node-v24.21.0-linux-x64/bin:/usr/sbin:/usr/bin:/sbin:/bin
command -v runuser >/dev/null || { echo 'Missing runuser for Finance account checks.' >&2; exit 1; }
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
test -f /root/finance-switch-144.sh
test -s /etc/finance/finance.env
test -s /var/lib/finance/observer.sqlite
test -L /opt/finance/current
systemctl is-active --quiet finance.service
previous=$(readlink -e /opt/finance/current)
test -d "$previous/node_modules"
# Reserve enough room for both the next rollback snapshot and the new code.
space=$(df -Pk /var/lib/finance | awk 'END { print $4 }')
required=$(du -sk /var/lib/finance | cut -f1)
test "$space" -gt "$((required+550000))" || { echo 'Insufficient space for release and backup.' >&2; exit 1; }
package=$(mktemp -d /opt/finance/.incoming.XXXXXXXX)
trap 'rm -rf -- "$package"' EXIT
trap 'exit 1' HUP INT TERM
tar -xf - -C "$package" --no-same-owner --no-same-permissions release.tar.gz market.sqlite
(cd "$package" && printf '%s  release.tar.gz\n%s  market.sqlite\n' "$code_sha" "$market_sha" | sha256sum -c -)
candidate=$(mktemp -d "/opt/finance/release-$(date -u +%Y%m%dT%H%M%SZ)-$revision.XXXXXX")
tar -xzf "$package/release.tar.gz" -C "$candidate" --no-same-owner
cd "$candidate"
sha256sum --strict -c SHA256SUMS >/dev/null
# Reuse the previous install only for a byte-identical locked dependency graph.
if cmp -s package-lock.json "$previous/package-lock.json" && cmp -s package.json "$previous/package.json"; then
  cp -a "$previous/node_modules" .
else
  npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund --loglevel=error
fi
node --input-type=module -e "await import('./server/app.ts');await import('./server/discovery/background.ts');"
chown -R root:finance "$candidate"
chmod -R g+rX,g-w,o-rwx "$candidate"
runuser -u finance -- node --input-type=module -e "await import('./server/app.ts')"
baseline="$package/before.json"
export OBSERVER_URL=http://127.0.0.1:3100
node --env-file=/etc/finance/finance.env scripts/check-release.ts before "$baseline"
test "$(readlink -e /opt/finance/current)" = "$previous"
# A private holding DB is never uploaded. Seed market prices only on the
# first deployment. Linking a staged copy is atomic and cannot overwrite.
market=/var/lib/finance/market.sqlite
if [ ! -e "$market" ] && [ ! -L "$market" ]; then
  test ! -e "$market-wal" && test ! -e "$market-shm"
  staged=$(mktemp /var/lib/finance/.seed.XXXXXXXX)
  trap 'rm -f -- "$staged"; rm -rf -- "$package"' EXIT
  install -o finance -g finance -m 0600 "$package/market.sqlite" "$staged"
  test "$(sha256sum "$staged" | cut -d' ' -f1)" = "$market_sha"
  ln -- "$staged" "$market"
  rm -f -- "$staged"
  trap 'rm -rf -- "$package"' EXIT
else
  test -s "$market" && test ! -L "$market"
  echo 'Preserving existing market book.'
fi
runuser -u finance -- test -r "$market"
# The installed switch checks compatibility, runs a full backup, and checks
# the app, public HTTPS assets and hashes, with rollback if the switch fails.
sh /root/finance-switch-144.sh "$candidate" 8>&-
test "$(readlink -e /opt/finance/current)" = "$candidate"
# The installed switch predates ETF discovery. If a business check fails
# after its health checks, switch back through the same guarded path. Never
# replace a later release or restore an old database over new user changes.
if ! node --env-file=/etc/finance/finance.env scripts/check-release.ts after "$baseline" ||
   ! systemctl is-active --quiet finance.service; then
  echo 'Finance application verification failed.' >&2
  if [ "$(readlink -e /opt/finance/current)" = "$candidate" ] &&
     sh /root/finance-switch-144.sh "$previous" 8>&- &&
     [ "$(readlink -e /opt/finance/current)" = "$previous" ]; then
    echo 'Previous release restored through the guarded switch.' >&2
  else
    echo "Automatic rollback not verified. Check /opt/finance/current and $previous." >&2
  fi
  exit 1
fi
test "$(readlink -e /opt/finance/current)" = "$candidate"
echo "Finance verified $revision"
