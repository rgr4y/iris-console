#!/usr/bin/env bash
# Build Iris from this checkout and restart the tunnel origin on it through its
# launchd job (scripts/origin.sh). The job is submitted, not installed, so it
# does not survive a reboot: run pnpm release again after one.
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
  # Every line must be KEY=value; report only the line number, never content.
  bad=$(grep -nvE '^[[:space:]]*($|#|[A-Za-z_][A-Za-z0-9_]*=)' "$file" | cut -d: -f1 | tr '\n' ' ' || true)
  [ -z "$bad" ] || die "$file: line(s) ${bad% } are not KEY=value (content not shown)"
done

# Mask every env value before showing logs.
redact() {
  perl -e 'my @v; for my $f (@ARGV) { open my $h, "<", $f or next;
      while (<$h>) { next unless /^\s*[A-Za-z_][A-Za-z0-9_]*=(.*)$/; my $x = $1;
        $x =~ s/^\s*["\x27]?|["\x27]?\s*$//g; push @v, $x if length $x >= 6 } }
    @v = sort { length $b <=> length $a } @v;
    while (my $line = <STDIN>) { $line =~ s/\Q$_\E/[redacted]/g for @v; print $line }' "$CONFIG"/*.env
}

commit=$(git rev-parse --short HEAD)
branch=$(git rev-parse --abbrev-ref HEAD)
dirty=$(git status --porcelain | { grep -v '^??' || true; } | wc -l | tr -d ' ')
say "checkout: $branch @ $commit$([ "$dirty" = 0 ] || echo " (+$dirty uncommitted changes)")"

say "installing dependencies"
pnpm install --frozen-lockfile --silent
say "building (ui check + nuxt build)"
pnpm build > "$STATE/build.log" 2>&1 || { tail -20 "$STATE/build.log" | redact; die "build failed, see $STATE/build.log"; }

release="$ROOT/.local/releases/$commit-$(date +%Y%m%d%H%M%S)"
mkdir -p "$release"
cp -R .output server shared operations package.json "$release/"
say "snapshot: ${release#$ROOT/}"

if [ "$DRY" = "--dry-run" ]; then
  say "dry run: not restarting"
  exit 0
fi

# Roll back to whatever is actually serving, not what was last recorded.
previous=""
running=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)
if [ -n "$running" ]; then
  previous=$(ps -o command= -p "$running" | sed -n 's#.* \(/[^ ]*\)/server/index.js.*#\1#p')
fi
[ -n "$previous" ] || previous=$(cat "$STATE/current-release" 2>/dev/null || true)

LABEL=${IRIS_ORIGIN_LABEL:-local.iris.notarydash.origin}
NODE=$(command -v node)
DOMAIN="gui/$(id -u)"

listener() { lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true; }

# launchd keeps the origin alive, so stop and start go through the job, never
# a bare kill (launchd would respawn the old release into the port).
stop() {
  if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
    say "removing launchd job $LABEL"
    launchctl remove "$LABEL"
  fi
  local pid
  pid=$(listener)
  if [ -n "$pid" ]; then
    ps -o command= -p "$pid" | grep -q "server/index.js --tunnel-origin" \
      || die "port $PORT is held by something other than Iris (pid $pid)"
    kill "$pid"
  fi
  for _ in $(seq 20); do [ -z "$(listener)" ] && return 0; sleep 0.5; done
  die "port $PORT is still in use"
}

start() {
  launchctl submit -l "$LABEL" -o "$STATE/origin.log" -e "$STATE/origin.err" \
    -- /bin/bash "$ROOT/scripts/origin.sh" "$1" "$NODE"
  for _ in $(seq 30); do
    pid=$(listener)
    if [ -n "$pid" ] && ps -o command= -p "$pid" | grep -qF "$1/server/index.js" \
      && curl -fsS "http://127.0.0.1:$PORT/healthz" > /dev/null 2>&1; then
      echo "$pid" > "$STATE/origin.pid"
      return 0
    fi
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
  tail -5 "$STATE/origin.err" | redact >&2 || true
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
