#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BINARY="${NODE_BINARY:-$(command -v node)}"
NODE_INCLUDE="$($NODE_BINARY -p "require('node:path').resolve(process.execPath, '../../include/node')")"
OUTPUT_DIR="$ROOT/apps/desktop/out/main"
OUTPUT="$OUTPUT_DIR/supadrive-spotlight-window.node"

if [[ ! -f "$NODE_INCLUDE/node_api.h" ]]; then
  printf 'missing Node-API headers: %s\n' "$NODE_INCLUDE" >&2
  exit 1
fi

mkdir -p "$OUTPUT_DIR"
/usr/bin/clang++ \
  -std=c++17 \
  -fobjc-arc \
  -bundle \
  -undefined dynamic_lookup \
  -mmacosx-version-min=13.0 \
  -I "$NODE_INCLUDE" \
  -framework AppKit \
  "$ROOT/apps/desktop/native/spotlight-window.mm" \
  "$ROOT/apps/desktop/native/spotlight-window-addon.mm" \
  -o "$OUTPUT"

printf 'supadriveSpotlightNativeAddon=%s\n' "$OUTPUT"

xcrun swiftc -parse-as-library -O \
  "$ROOT/apps/desktop/native/video-thumbnail.swift" \
  -o "$OUTPUT_DIR/supadrive-video-thumbnail"
