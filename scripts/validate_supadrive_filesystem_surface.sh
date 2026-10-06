#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

failures=()
plist="apps/macos/App/Info.plist"
swift_surface="apps/macos/Extension"

require_value() {
  local key_path="$1"
  local expected="$2"
  local label="$3"
  local value

  if ! value="$(/usr/libexec/PlistBuddy -c "Print $key_path" "$plist" 2>/dev/null)"; then
    printf 'missing: %s (%s)\n' "$label" "$key_path"
    failures+=("$label")
    return
  fi

  if [[ "$value" != "$expected" ]]; then
    printf 'mismatch: %s expected=%s actual=%s\n' "$label" "$expected" "$value"
    failures+=("$label")
    return
  fi

  printf 'ok: %s=%s\n' "$label" "$value"
}

require_scheme() {
  local expected="$1"
  local schemes

  if ! schemes="$(/usr/libexec/PlistBuddy -c "Print :EXAppExtensionAttributes:FSSupportedSchemes" "$plist" 2>/dev/null)"; then
    printf 'missing: FSSupportedSchemes\n'
    failures+=("FSSupportedSchemes")
    return
  fi

  if ! printf '%s\n' "$schemes" | /usr/bin/grep -qx "    $expected"; then
    printf 'missing: FSSupportedSchemes does not include %s\n' "$expected"
    failures+=("FSSupportedSchemes-$expected")
    return
  fi

  printf 'ok: FSSupportedSchemes includes %s\n' "$expected"
}

require_source_pattern() {
  local pattern="$1"
  local label="$2"

  if /usr/bin/grep -RFq --include='*.swift' -- "$pattern" "$swift_surface"; then
    printf 'ok: %s\n' "$label"
  else
    printf 'missing: %s\n' "$label"
    failures+=("$label")
  fi
}

printf '== Supadrive filesystem extension plist ==\n'
/usr/bin/plutil -lint "$plist"
require_value ":CFBundlePackageType" "XPC!" "CFBundlePackageType"
require_value ":EXAppExtensionAttributes:EXExtensionPointIdentifier" "com.apple.fskit.fsmodule" "EXExtensionPointIdentifier"
require_value ":EXAppExtensionAttributes:FSShortName" "supadrive" "FSShortName"
require_value ":EXAppExtensionAttributes:FSSupportsGenericURLResources" "true" "FSSupportsGenericURLResources"
require_value ":EXAppExtensionAttributes:FSSupportsBlockResources" "false" "FSSupportsBlockResources"
require_value ":EXAppExtensionAttributes:FSSupportsPathURLs" "false" "FSSupportsPathURLs"
require_value ":EXAppExtensionAttributes:FSRequiresSecurityScopedPathURLResources" "false" "FSRequiresSecurityScopedPathURLResources"
require_scheme "supadrive"

printf '== Supadrive filesystem extension surface ==\n'
require_source_pattern "FSGenericURLResource" "FSGenericURLResource type use"
require_source_pattern "scheme == \"supadrive\"" "supadrive scheme guard"
require_source_pattern "FSStatFSResult(fileSystemTypeName: \"supadrive\")" "FSShortName/statfs match"
require_source_pattern "availableBytes = Self.virtualVolumeBytes" "statfs reports writable available bytes"
require_source_pattern "freeBytes = Self.virtualVolumeBytes" "statfs reports free bytes"
require_source_pattern "usedBytes = 0" "statfs keeps visible usage zero"
require_source_pattern "supportsSparseFiles = true" "sparse file capability"

printf '== Result ==\n'
if [[ "${#failures[@]}" -gt 0 ]]; then
  printf 'gate=fail:%s\n' "$(IFS=,; echo "${failures[*]}")"
  exit 1
fi

printf 'gate=pass\n'
printf 'supadriveFilesystemSurface=ready\n'
