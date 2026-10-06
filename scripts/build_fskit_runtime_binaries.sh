#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${SUPADRIVE_RUNTIME_BUILD_DIR:-"$ROOT/.build/supadrive-runtime"}"
GOCACHE="${GOCACHE:-/private/tmp/supadrive-go-cache}"

mkdir -p "$OUT"

build() {
  local name="$1"
  local pkg="$2"
  GOCACHE="$GOCACHE" go -C "$ROOT/runtime" build -o "$OUT/$name" "$pkg"
  printf '%s\n' "$OUT/$name"
}

remove_legacy_aliases() {
  rm -f \
    "$OUT/supadrive-fskit-runtime" \
    "$OUT/supadrive-filesystem-service" \
    "$OUT/supadrive-fskit-sync-proof" \
    "$OUT/supadrive-fskit-search-proof" \
    "$OUT/supadrive-fskit-ingest-namespace"
}

remove_legacy_aliases

build SupadriveFolder ./cmd/supadrive-folder
build supadrive-sync ./cmd/supadrive-sync
build supadrive-search ./cmd/supadrive-search
build supadrive-ingest-namespace ./cmd/supadrive-ingest-namespace
build supadrive-account ./cmd/supadrive-account
