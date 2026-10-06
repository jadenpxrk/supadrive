#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

scripts/validate_fskit_runtime_probe.sh

sdk_path="$(xcrun --show-sdk-path)"
swiftc_path="$(xcrun --find swiftc)"

build_root="${SUPADRIVE_FSKIT_BUILD_DIR:-$ROOT/.build/fskit-runtime-probe}"
bundle_name="SupadriveFSKitRuntimeProbe.appex"
executable_name="SupadriveFSKitRuntimeProbe"
bundle_path="$build_root/$bundle_name"
contents_path="$bundle_path/Contents"
macos_path="$contents_path/MacOS"
executable_path="$macos_path/$executable_name"
cache_root="${TMPDIR:-/tmp}/supadrive-fskit-runtime-probe-build"

rm -rf "$bundle_path"
mkdir -p "$macos_path" "$cache_root/clang" "$cache_root/swift"
cp "apps/macos/App/Info.plist" "$contents_path/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $executable_name" "$contents_path/Info.plist"

CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -emit-executable \
  -parse-as-library \
  -sdk "$sdk_path" \
  -module-cache-path "$cache_root/swift" \
  -o "$executable_path" \
  "apps/macos/Extension/SupadriveFSKitProbe.swift" \
  "apps/macos/Extension/SupadriveFSKitTypes.swift" \
  "apps/macos/Extension/SupadriveFSKitPath.swift" \
  "apps/macos/Extension/SupadriveFSKitItem.swift" \
  "apps/macos/Extension/SupadriveFSKitVolume.swift" \
  "apps/macos/Extension/SupadriveFSKitFileSystem.swift" \
  "apps/macos/Extension/SupadriveFSKitExtensionProbe.swift"

plutil -lint "$contents_path/Info.plist"

echo "bundlePath=$bundle_path"
echo "executablePath=$executable_path"
file "$executable_path"
echo "runtimeInstallMountProofStillRequired=yes"
echo "gate=pass"
echo "FSKit runtime probe bundle build passed"
