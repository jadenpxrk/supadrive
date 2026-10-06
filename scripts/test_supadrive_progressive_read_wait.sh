#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

sdk_path="$(xcrun --show-sdk-path)"
swiftc_path="$(xcrun --find swiftc)"

build_root="${TMPDIR:-/tmp}/supadrive-progressive-read-wait"
rm -rf "$build_root"
mkdir -p "$build_root/clang" "$build_root/swift"
binary="$build_root/SupadriveProgressiveReadTests"

CLANG_MODULE_CACHE_PATH="$build_root/clang" \
  "$swiftc_path" \
  -parse-as-library \
  -module-cache-path "$build_root/swift" \
  -sdk "$sdk_path" \
  -o "$binary" \
  apps/macos/Extension/SupadriveProgressiveRead.swift \
  apps/macos/Extension/Tests/SupadriveProgressiveReadTests.swift

"$binary"

printf 'supadriveProgressiveReadWaitBinary=%s\n' "$binary"
printf 'swiftc=%s\n' "$swiftc_path"
