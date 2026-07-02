#!/usr/bin/env bash
# 会場向けランチャー: MkDocs(読む用) と ライブ・コンソール(参加用) を同時に起動する。
# 停止は Ctrl+C で両方とも終了します。
set -euo pipefail
cd "$(dirname "$0")"

MKDOCS_PORT="${MKDOCS_PORT:-8000}"
CONSOLE_PORT="${PORT:-4173}"

# mkdocs は .venv 優先、なければ PATH 上の mkdocs を使う
if [ -x ".venv/bin/mkdocs" ]; then
  MKDOCS=".venv/bin/mkdocs"
else
  MKDOCS="mkdocs"
fi

echo "▶ 構造を再生成 (npm run build:docs)"
npm run --silent build:docs || true

echo "▶ MkDocs(読む用)        : http://0.0.0.0:${MKDOCS_PORT}"
echo "▶ ライブ・コンソール(参加用): http://0.0.0.0:${CONSOLE_PORT}"
echo "  (Ctrl+C で両方停止)"

pids=()
"$MKDOCS" serve -a "0.0.0.0:${MKDOCS_PORT}" &
pids+=($!)
PORT="${CONSOLE_PORT}" node server.js &
pids+=($!)

cleanup() {
  echo ""
  echo "停止中..."
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup INT TERM

wait
