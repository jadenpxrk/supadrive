#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out_dir="$repo_root/.build/supadrive-runtime"
out_path="$out_dir/SupadriveWinFsp.exe"

mkdir -p "$out_dir"

GOOS=windows CGO_ENABLED=0 GOCACHE="${GOCACHE:-$repo_root/runtime/.gocache}" \
  go -C "$repo_root/runtime" build -tags supadrive_cgofuse -o "$out_path" ./cmd/supadrive

echo "built $out_path"
