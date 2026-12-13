#!/bin/sh
set -eu
umask 077

if [ "$#" -ne 1 ]; then
  echo 'Usage: sh switch-current.sh /opt/finance/<staged-release>' >&2
  exit 2
fi

current=/opt/finance/current
exec 9>/run/lock/finance-release.lock
flock -n 9
test -L "$current"
previous=$(readlink -e -- "$current")
release=$(readlink -e -- "$1")
case "$release" in
  /opt/finance/*) ;;
  *) echo 'Stage the release under /opt/finance first.' >&2; exit 2 ;;
esac
test "$release" != "$previous"
test -d "$release/node_modules"
(cd "$release" && sha256sum --strict -c SHA256SUMS >/dev/null)
runuser -u finance -- test -r "$release/server/index.ts"
runuser -u finance -- test -r "$release/dist/index.html"

check_data() {
  DATA_DIR=/var/lib/finance runuser -u finance -- /opt/node-v24.21.0-linux-x64/bin/node \
    /opt/finance/ops/check-data-compatibility.mjs "$1"
}

check_data "$release"

stage=$(mktemp -d /opt/finance/.switch.XXXXXXXX)
committed=0

point_current() {
  ln -s -- "$1" "$stage/next" && mv -T -- "$stage/next" "$current"
}

public_get() {
  curl -fsS --noproxy '*' --max-time 4 --resolve www.zz-home.site:443:127.0.0.1 "https://www.zz-home.site$1"
}

check_release() {
  expected_asset=$(grep -oE '/finance/assets/index-[[:alnum:]_-]+\.js' "$1/dist/index.html" | head -n 1)
  [ -n "$expected_asset" ] || return 1
  expected_file="$1/dist/${expected_asset#/finance/}"
  runuser -u finance -- test -r "$expected_file" || return 1
  expected_hash=$(sha256sum "$expected_file") || return 1
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if systemctl is-active --quiet finance.service &&
       curl -fsS --noproxy '*' --max-time 3 http://127.0.0.1:3100/api/v1/health >"$stage/health" &&
       grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "$stage/health" &&
       public_get /finance/ >"$stage/page" && grep -Fq "$expected_asset" "$stage/page" &&
       public_get "$expected_asset" >"$stage/asset"; then
      served_hash=$(sha256sum "$stage/asset") || return 1
      [ "${expected_hash%% *}" = "${served_hash%% *}" ] && return 0
    fi
    sleep 1
  done
  return 1
}

finish() {
  status=$?
  trap - EXIT
  if [ "$committed" -eq 0 ] && [ "$(readlink -e -- "$current")" = "$release" ]; then
    if ! check_data "$previous"; then
      echo "Previous release is incompatible with current data. Current release: $release" >&2
    elif point_current "$previous" && systemctl restart finance.service 9>&- && check_release "$previous"; then
      echo 'Previous release restored and verified.' >&2
    else
      echo "Rollback requires attention. Previous release: $previous" >&2
    fi
    status=1
  fi
  rm -rf -- "$stage"
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

check_release "$previous" || { echo 'The running release did not pass preflight.' >&2; exit 1; }
systemctl start finance-backup.service 9>&-
point_current "$release"
systemctl restart finance.service 9>&-
check_release "$release"
committed=1
printf 'Published %s\nPrevious release: %s\n' "$release" "$previous"
