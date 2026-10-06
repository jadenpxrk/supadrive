#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

scripts/build_fskit_runtime_probe_host_app.sh >/dev/null

sdk_path="$(xcrun --show-sdk-path)"
swiftc_path="$(xcrun --find swiftc)"
build_root="${SUPADRIVE_FSKIT_BUILD_DIR:-$ROOT/.build/fskit-runtime-probe}"
cache_root="${TMPDIR:-/tmp}/supadrive-fskit-extensionfoundation-discovery"
probe_executable="$build_root/ExtensionFoundationDiscoveryProbe"
probe_source="apps/macos/App/ExtensionFoundationDiscoveryProbe.swift"

mkdir -p "$build_root" "$cache_root/clang" "$cache_root/swift"

CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -suppress-warnings \
  -emit-executable \
  -parse-as-library \
  -sdk "$sdk_path" \
  -module-cache-path "$cache_root/swift" \
  -o "$probe_executable" \
  "$probe_source"

output="$("$probe_executable" 2>&1)"
printf "%s\n" "$output"

warnings=()
if printf "%s\n" "$output" | grep -q "matching.status=error"; then
  warnings+=("matching")
fi
if printf "%s\n" "$output" | grep -q "monitor.status=error"; then
  warnings+=("monitor")
fi
if ! printf "%s\n" "$output" | grep -q "com.apple.fskit"; then
  warnings+=("no-fskit-identities")
fi

echo "== Result =="
if [[ "${#warnings[@]}" -gt 0 ]]; then
  printf "warnings=%s\n" "$(IFS=,; echo "${warnings[*]}")"
  echo "extensionFoundationDiscovery=unproven"
else
  echo "extensionFoundationDiscovery=queryable"
fi

echo "mountProofStillRequired=yes"
echo "mediaSparseReadProofStillRequired=yes"
echo "gate=pass"
echo "FSKit ExtensionFoundation discovery diagnostic completed"
