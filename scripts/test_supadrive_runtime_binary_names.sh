#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
RUNTIME_GO="$ROOT/runtime/cmd/supadrive-folder/main.go"
RUNTIME_DIR="$ROOT/runtime/cmd/supadrive-folder"
BUILD_SCRIPT="$ROOT/scripts/build_fskit_runtime_binaries.sh"
ARTIFACT_CHECK="$ROOT/scripts/check_supadrive_macos_artifact.sh"
INSTALL_VALIDATOR="$ROOT/scripts/validate_supadrive_developer_id_install.sh"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-runtime-name-test.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT

touch \
  "$OUT/supadrive-fskit-runtime" \
  "$OUT/supadrive-filesystem-service" \
  "$OUT/supadrive-fskit-sync-proof" \
  "$OUT/supadrive-fskit-search-proof" \
  "$OUT/supadrive-fskit-ingest-namespace"

SUPADRIVE_RUNTIME_BUILD_DIR="$OUT" \
GOCACHE="${GOCACHE:-/private/tmp/supadrive-go-cache}" \
  "$ROOT/scripts/build_fskit_runtime_binaries.sh" >/tmp/supadrive-runtime-name-test.out

for product_binary in \
  SupadriveFolder \
  supadrive-sync \
  supadrive-search \
  supadrive-ingest-namespace \
  supadrive-account
do
  if [[ ! -x "$OUT/$product_binary" ]]; then
    printf 'error: missing product helper binary: %s\n' "$product_binary" >&2
    exit 1
  fi
done

for legacy_binary in \
  supadrive-fskit-runtime \
  supadrive-filesystem-service \
  supadrive-fskit-sync-proof \
  supadrive-fskit-search-proof \
  supadrive-fskit-ingest-namespace
do
  if [[ -e "$OUT/$legacy_binary" ]]; then
    printf 'error: legacy helper binary was not removed: %s\n' "$legacy_binary" >&2
    exit 1
  fi
done

if /usr/bin/grep -RFq --include='*.swift' -- 'currentAgentRuntime' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'legacyAgentRuntime' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'return bundledHelpersURL.appendingPathComponent(legacy).path' "$HOST_SWIFT"; then
  printf 'error: app still falls back to legacy runtime helper names\n' >&2
  exit 1
fi

for product_command_path in \
  "$ROOT/runtime/cmd/supadrive-folder/main.go" \
  "$ROOT/runtime/cmd/supadrive-sync/main.go" \
  "$ROOT/runtime/cmd/supadrive-search/main.go" \
  "$ROOT/runtime/cmd/supadrive-ingest-namespace/main.go" \
  "$ROOT/runtime/cmd/supadrive-account/main.go"
do
  if [[ ! -f "$product_command_path" ]]; then
    printf 'error: missing product command package path: %s\n' "$product_command_path" >&2
    exit 1
  fi
done

for legacy_command_path in \
  "$ROOT/runtime/cmd/supadrive-fskit-runtime" \
  "$ROOT/runtime/cmd/supadrive-filesystem-service" \
  "$ROOT/runtime/cmd/supadrive-fskit-sync-proof" \
  "$ROOT/runtime/cmd/supadrive-fskit-search-proof" \
  "$ROOT/runtime/cmd/supadrive-fskit-ingest-namespace"
do
  if [[ -e "$legacy_command_path" ]]; then
    printf 'error: legacy/proof command package path remains: %s\n' "$legacy_command_path" >&2
    exit 1
  fi
done

if ! /usr/bin/grep -RFq --include='*.swift' -- '.appendingPathComponent("SupadriveFolder")' "$HOST_SWIFT"; then
  printf 'error: app does not resolve the product Supadrive folder component\n' >&2
  exit 1
fi

for forbidden_host_marker in \
  'legacyConfigURL' \
  'RuntimeConfig.local.json' \
  'migrateLegacyConfigIfNeeded' \
  'isLegacyHelperPath' \
  'isLegacySupportPath' \
  'legacyBundleIdentifiers' \
  'SupadriveRuntimeAgent.app' \
  'SupadriveFSKitRuntimeProbe' \
  'supadrive-fskit-runtime' \
  'supadrive-filesystem-service' \
  'supadrive-fskit-sync-proof' \
  'supadrive-fskit-search-proof' \
  'supadrive-fskit-ingest-namespace' \
  'filesystemCompatibilityService' \
  'legacyHelperBinaryEntitlements'
do
  if /usr/bin/grep -RFq --include='*.swift' -- "$forbidden_host_marker" "$HOST_SWIFT"; then
    printf 'error: app host still contains legacy/proof runtime marker: %s\n' "$forbidden_host_marker" >&2
    exit 1
  fi
done

if ! /usr/bin/grep -RFq --include='*.go' 'return filepath.Join(dir, "supadrive-sync")' "$RUNTIME_DIR"; then
  printf 'error: Supadrive folder component does not default to the product sync component\n' >&2
  exit 1
fi

if /usr/bin/grep -Fq 'return filepath.Join(dir, "supadrive-fskit-sync-proof")' "$RUNTIME_GO"; then
  printf 'error: Supadrive folder component still falls back to proof-named sync component\n' >&2
  exit 1
fi

for forbidden_runtime_marker in \
  'readStateWithLegacyFallback' \
  'legacyDataRoot' \
  'legacyBundleID' \
  'legacySupportName' \
  'SupadriveFSKitRuntimeProbe.appex' \
  'supadrive-preview' \
  'repo-root'
do
  if /usr/bin/grep -Fq "$forbidden_runtime_marker" "$RUNTIME_GO"; then
    printf 'error: product runtime still contains legacy/proof fallback marker: %s\n' "$forbidden_runtime_marker" >&2
    exit 1
  fi
done

for forbidden_packaging_escape in \
  'SUPADRIVE_BUILD_LEGACY_HELPER_ALIASES' \
  'BUILD_LEGACY_ALIASES' \
  '--allow-legacy-runtime' \
  '--allow-prototype-ids' \
  'SUPADRIVE_ALLOW_PROTOTYPE_IDS' \
  'ALLOW_PROTOTYPE_IDS' \
  'SUPADRIVE_ALLOW_LEGACY_FILESYSTEM_ALIAS' \
  'ALLOW_LEGACY_FILESYSTEM_ALIAS'
do
  if /usr/bin/grep -Fq -- "$forbidden_packaging_escape" "$BUILD_SCRIPT" "$ARTIFACT_CHECK" "$INSTALL_VALIDATOR"; then
    printf 'error: packaging still has a legacy runtime escape hatch: %s\n' "$forbidden_packaging_escape" >&2
    exit 1
  fi
done

if ! /usr/bin/grep -Fq 'MOUNT_PATH="${SUPADRIVE_MOUNT_PATH:-}"' "$INSTALL_VALIDATOR"; then
  printf 'error: Developer ID install validation does not allow dynamic /Volumes/<filespace> mounts\n' >&2
  exit 1
fi

if /usr/bin/grep -Fq 'RuntimeConfig.local.json' "$INSTALL_VALIDATOR"; then
  printf 'error: Developer ID install validation still accepts legacy RuntimeConfig.local.json\n' >&2
  exit 1
fi

for legacy_package_ref in \
  './cmd/supadrive-fskit-runtime' \
  './cmd/supadrive-filesystem-service' \
  './cmd/supadrive-fskit-sync-proof' \
  './cmd/supadrive-fskit-search-proof' \
  './cmd/supadrive-fskit-ingest-namespace'
do
  if /usr/bin/grep -Fq "$legacy_package_ref" "$BUILD_SCRIPT"; then
    printf 'error: build script still references legacy/proof command package: %s\n' "$legacy_package_ref" >&2
    exit 1
  fi
done

printf 'supadriveRuntimeBinaryNames=ready\n'
