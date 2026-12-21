#!/usr/bin/env bash
# Build Iris from this checkout and restart the tunnel origin on it.
# Every run builds fresh, snapshots the build, swaps the listener, checks
# /healthz and rolls back to the previous release if the new one fails.
#
#   pnpm release            build + restart
#   pnpm release --dry-run  build + snapshot, no restart
#
# Settings: ~/.config/iris-console/iris.env (mode 0600, KEY=value lines), plus
# any other *.env file in that directory, for example telegram.env holding
# IRIS_TELEGRAM_BOT_TOKEN. Values are never printed.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
CONFIG=${IRIS_CONFIG_DIR:-$HOME/.config/iris-console}
STATE=${IRIS_STATE_DIR:-$HOME/.local/state/iris-console}
PORT=${IRIS_ORIGIN_PORT:-4786}
KEEP=5
DRY=${1:-}

say() { printf '[release] %s\n' "$*"; }
die() { printf '[release] ERROR: %s\n' "$*" >&2; exit 1; }

cd "$ROOT"
mkdir -p "$STATE" "$ROOT/.local/releases"
[ -f "$CONFIG/iris.env" ] || die "missing $CONFIG/iris.env"
for file in "$CONFIG"/*.env; do
  mode=$(stat -f %Lp "$file" 2>/dev/null || stat -c %a "$file")
  [ "$mode" = 600 ] || die "$file must be mode 600 (is $mode)"
done

commit=$(git rev-parse --short HEAD)
branch=$(git rev-parse --abbrev-ref HEAD)
dirty=$(git status --porcelain | { grep -v '^??' || true; } | wc -l | tr -d ' ')
say "checkout: $branch @ $commit$([ "$dirty" = 0 ] || echo " (+$dirty uncommitted changes)")"

say "installing dependencies"
pnpm install --frozen-lockfile --silent
say "building (ui check + nuxt build)"
pnpm build > "$STATE/build.log" 2>&1 || { tail -20 "$STATE/build.log"; die "build failed, see $STATE/build.log"; }

release="$ROOT/.local/releases/$commit-$(date +%Y%m%d%H%M%S)"
mkdir -p "$release"
cp -R .output server shared operations package.json "$release/"
say "snapshot: ${release#$ROOT/}"

if [ "$DRY" = "--dry-run" ]; then
  say "dry run: not restarting"
  exit 0
fi

previous=$(cat "$STATE/current-release" 2>/dev/null || true)
if [ -z "$previous" ]; then
  running=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)
  if [ -n "$running" ]; then
    previous=$(ps -o command= -p "$running" | sed -n 's#.* \(/[^ ]*\)/server/index.js.*#\1#p')
  fi
fi

stop() {
  local pid
  pid=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)
  [ -n "$pid" ] || return 0
  ps -o command= -p "$pid" | grep -q "server/index.js --tunnel-origin" \
    || die "port $PORT is held by something other than Iris (pid $pid)"
  say "stopping pid $pid"
  kill "$pid"
  for _ in $(seq 20); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done
  die "pid $pid did not stop"
}

start() {
  (
    set -a
    for file in "$CONFIG"/*.env; do . "$file"; done
    set +a
    cd /
    nohup node "$1/server/index.js" --tunnel-origin >> "$STATE/origin.log" 2>> "$STATE/origin.err" &
    echo $! > "$STATE/origin.pid"
  )
  for _ in $(seq 30); do
    curl -fsS "http://127.0.0.1:$PORT/healthz" > /dev/null 2>&1 && return 0
    sleep 0.5
  done
  return 1
}

stop
say "starting ${release#$ROOT/}"
if start "$release"; then
  echo "$release" > "$STATE/current-release"
  say "healthy on :$PORT (pid $(cat "$STATE/origin.pid")), build $commit"
else
  say "new release failed its health check; last errors:"
  tail -5 "$STATE/origin.err" >&2 || true
  stop
  [ -n "$previous" ] || die "no previous release to roll back to"
  say "rolling back to ${previous#$ROOT/}"
  start "$previous" || die "rollback failed too; check $STATE/origin.err"
  die "rolled back; the new build was not deployed"
fi

ls -1dt "$ROOT"/.local/releases/*/ | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "${old%/}" = "${previous%/}" ] && continue
  rm -rf "$old"
done
say "kept the newest $KEEP releases; logs in $STATE"
