#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

sdk_path="$(xcrun --show-sdk-path)"
swiftc_path="$(xcrun --find swiftc)"

if [[ ! -d "$sdk_path/System/Library/Frameworks/FSKit.framework" ]]; then
  echo "FSKit.framework not found in SDK: $sdk_path" >&2
  exit 1
fi

cache_root="${TMPDIR:-/tmp}/supadrive-fskit-sdk-check"
mkdir -p "$cache_root/clang" "$cache_root/swift"

source_files=(
  "apps/macos/Extension/SupadriveFSKitProbe.swift"
  "apps/macos/Extension/SupadriveFSKitTypes.swift"
  "apps/macos/Extension/SupadriveFSKitPath.swift"
  "apps/macos/Extension/SupadriveFSKitItem.swift"
  "apps/macos/Extension/SupadriveFSKitVolume.swift"
  "apps/macos/Extension/SupadriveFSKitFileSystem.swift"
  "apps/macos/Extension/SupadriveProgressiveRead.swift"
  "apps/macos/Extension/SupadriveFSKitExtensionProbe.swift"
)

CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -typecheck \
  -parse-as-library \
  -target "$(uname -m)-apple-macos26.0" \
  -module-cache-path "$cache_root/swift" \
  -sdk "$sdk_path" \
  "${source_files[@]}"

namespace_test="$cache_root/supadrive-namespace-tree-test"
CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -target "$(uname -m)-apple-macos26.0" \
  -module-cache-path "$cache_root/swift" \
  -sdk "$sdk_path" \
  -framework FSKit \
  "apps/macos/Extension/SupadriveFSKitProbe.swift" \
  "apps/macos/Extension/SupadriveFSKitTypes.swift" \
  "apps/macos/Extension/SupadriveFSKitPath.swift" \
  "apps/macos/Extension/SupadriveFSKitItem.swift" \
  "apps/macos/Extension/SupadriveFSKitVolume.swift" \
  "apps/macos/Extension/SupadriveFSKitFileSystem.swift" \
  "apps/macos/Extension/SupadriveProgressiveRead.swift" \
  "apps/macos/Extension/Tests/SupadriveNamespaceTreeTests.swift" \
  -o "$namespace_test"
"$namespace_test"

finder_badge_test="$cache_root/supadrive-finder-badge-test"
CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -module-cache-path "$cache_root/swift" \
  -sdk "$sdk_path" \
  -framework FinderSync \
  "apps/macos/App/SupadriveFinderSync.swift" \
  "apps/macos/App/Tests/SupadriveFinderSyncBadgeTests.swift" \
  -o "$finder_badge_test"
"$finder_badge_test"

echo "FSKit SDK preflight passed"
echo "developerDir=${DEVELOPER_DIR:-$(xcode-select -p)}"
echo "sdkPath=$sdk_path"
echo "swiftc=$swiftc_path"
