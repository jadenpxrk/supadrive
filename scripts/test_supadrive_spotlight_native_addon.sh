#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

"$ROOT/scripts/build_supadrive_spotlight_native.sh"
"$ROOT/apps/desktop/node_modules/.bin/electron" \
  "$ROOT/apps/desktop/native/spotlight-window-addon.test.cjs"
