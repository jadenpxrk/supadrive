#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-spotlight-native.XXXXXX")"
trap '/bin/rm -rf "$TEST_DIR"' EXIT

/usr/bin/clang++ \
  -std=c++17 \
  -fobjc-arc \
  -framework AppKit \
  "$ROOT/apps/desktop/native/spotlight-window.mm" \
  "$ROOT/apps/desktop/native/spotlight-window.test.mm" \
  -o "$TEST_DIR/spotlight-window-test"

"$TEST_DIR/spotlight-window-test"
printf 'supadriveSpotlightNativeAnimation=none\n'
