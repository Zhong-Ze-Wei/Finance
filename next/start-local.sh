#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [ -x ../.tools/node ]; then
  observer_node="$(pwd)/../.tools/node"
elif command -v node >/dev/null 2>&1; then
  observer_node="$(command -v node)"
else
  echo "需要 Node.js 24.21.x；请先安装，或使用 README 中的 Docker 启动方式。" >&2
  exit 1
fi
"$observer_node" -e "if(Number(process.versions.node.split('.')[0])!==24){console.error('需要 Node.js 24.x');process.exit(1)}"
if [ ! -d node_modules ]; then
  echo "依赖尚未安装，请先按 README 执行 npm ci。" >&2
  exit 1
fi
if [ ! -f dist/index.html ] || [ -n "$(find web shared server -type f -newer dist/index.html -print -quit)" ] || [ package-lock.json -nt dist/index.html ]; then
  "$observer_node" node_modules/typescript/bin/tsc --noEmit
  "$observer_node" node_modules/vite/bin/vite.js build
fi
if [ "${1:-}" = "--demo" ]; then
  export DEMO_MODE=true
  export DATA_DIR="${DATA_DIR:-./data/preview}"
elif [ -n "${1:-}" ]; then
  echo "用法: ./start-local.sh [--demo]" >&2
  exit 1
else
  export DEMO_MODE=false
fi
exec "$observer_node" --env-file-if-exists=.env server/index.ts
