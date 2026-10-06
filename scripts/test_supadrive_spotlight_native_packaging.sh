#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

pnpm -C "$ROOT/apps/desktop" build >/dev/null
if [[ ! -f "$ROOT/apps/desktop/out/main/supadrive-spotlight-window.node" ]]; then
  printf 'desktop build omitted the native Spotlight window bridge\n' >&2
  exit 1
fi

printf 'supadriveSpotlightNativePackaging=ready\n'
