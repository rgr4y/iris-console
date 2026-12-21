#!/usr/bin/env bash
# launchd entry point for the tunnel origin: load ~/.config/iris-console/*.env
# (mode 600) and run one release. Usage: origin.sh <release-dir> <node-binary>
set -euo pipefail
CONFIG=${IRIS_CONFIG_DIR:-$HOME/.config/iris-console}
set -a
for file in "$CONFIG"/*.env; do . "$file"; done
set +a
cd /
exec "$2" "$1/server/index.js" --tunnel-origin
