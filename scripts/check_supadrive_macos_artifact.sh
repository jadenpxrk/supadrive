#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_PATH="${SUPADRIVE_ARTIFACT_APP:-"$ROOT/dist/SupadriveDeveloperIDApp/Supadrive.app"}"
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
HOST_ID="${SUPADRIVE_HOST_BUNDLE_ID:-com.jaehyeongpark.supadrive}"
FSKIT_ID="${SUPADRIVE_FSKIT_BUNDLE_ID:-com.jaehyeongpark.supadrive.filesystem}"
FINDER_ID="${SUPADRIVE_FINDER_BUNDLE_ID:-com.jaehyeongpark.supadrive.finder}"
HELPER_ID="${SUPADRIVE_FILESYSTEM_HELPER_BUNDLE_ID:-$FSKIT_ID}"
REQUIRE_ALL_DEVICES_PROFILE="${SUPADRIVE_REQUIRE_ALL_DEVICES_PROFILE:-1}"
ALLOW_UNSIGNED_DEBUG="${SUPADRIVE_ALLOW_UNSIGNED_DEBUG_ARTIFACT:-0}"

usage() {
  cat <<'USAGE'
usage: scripts/check_supadrive_macos_artifact.sh [options]

Checks a built Supadrive.app before it is copied to another Mac or wrapped in a pkg.

Options:
  --app PATH                 Supadrive.app path. Default: dist/SupadriveDeveloperIDApp/Supadrive.app
  --team ID                  Apple Developer Team ID. Default: B9G2ULB279
  --allow-device-profile     Allow device-limited development provisioning profiles.
  --allow-unsigned-debug      Allow ad-hoc local debug app checks to skip
                             FSKit provisioning/entitlement requirements.
  --help                     Show this help.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --app requires a path\n' >&2; exit 1; }
      APP_PATH="$2"
      shift 2
      ;;
    --team)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --team requires a value\n' >&2; exit 1; }
      TEAM_ID="$2"
      shift 2
      ;;
    --allow-device-profile)
      REQUIRE_ALL_DEVICES_PROFILE=0
      shift
      ;;
    --allow-unsigned-debug)
      ALLOW_UNSIGNED_DEBUG=1
      REQUIRE_ALL_DEVICES_PROFILE=0
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

APPEX="$APP_PATH/Contents/Extensions/SupadriveFilesystem.appex"
FINDER_APPEX="$APP_PATH/Contents/PlugIns/SupadriveFinderSync.appex"
HELPER_APP="$APP_PATH/Contents/Helpers/SupadriveFilesystemHelper.app"
HELPER_MACOS="$HELPER_APP/Contents/MacOS"
FILESYSTEM_SERVICE="$HELPER_MACOS/SupadriveFolder"
SYNC_HELPER="$APP_PATH/Contents/Helpers/supadrive-sync"
SEARCH_HELPER="$APP_PATH/Contents/Helpers/supadrive-search"
INGEST_HELPER="$APP_PATH/Contents/Helpers/supadrive-ingest-namespace"
ACCOUNT_HELPER="$APP_PATH/Contents/Helpers/supadrive-account"

failures=0

fail() {
  printf 'error: %s\n' "$*" >&2
  failures=$((failures + 1))
}

require_file() {
  local path="$1"
  local label="$2"
  if [[ ! -e "$path" ]]; then
    fail "missing $label: $path"
  fi
}

plist_value() {
  local plist="$1"
  local key="$2"
  /usr/libexec/PlistBuddy -c "Print:$key" "$plist" 2>/dev/null || true
}

entitlements_text() {
  local path="$1"
  /usr/bin/codesign -d --entitlements - "$path" 2>&1 || true
}

require_entitlement() {
  local path="$1"
  local needle="$2"
  local label="$3"
  local text
  text="$(entitlements_text "$path")"
  if ! grep -Fq "$needle" <<<"$text"; then
    fail "$label is missing entitlement evidence: $needle"
  fi
}

forbid_entitlement() {
  local path="$1"
  local needle="$2"
  local label="$3"
  local text
  text="$(entitlements_text "$path")"
  if grep -Fq "$needle" <<<"$text"; then
    fail "$label contains forbidden entitlement evidence: $needle"
  fi
}

profile_value() {
  local profile="$1"
  local key="$2"
  local plist
  plist="$(mktemp -t supadrive-profile).plist"
  if ! /usr/bin/security cms -D -i "$profile" >"$plist" 2>/dev/null; then
    rm -f "$plist"
    return 1
  fi
  /usr/libexec/PlistBuddy -c "Print:$key" "$plist" 2>/dev/null || true
  rm -f "$plist"
}

require_profile_all_devices() {
  local profile="$1"
  local label="$2"
  if [[ "$REQUIRE_ALL_DEVICES_PROFILE" != "1" ]]; then
    return 0
  fi
  local all_devices
  all_devices="$(profile_value "$profile" "ProvisionsAllDevices" || true)"
  if [[ "$all_devices" != "true" ]]; then
    fail "$label provisioning profile is not all-devices Developer ID distribution"
  fi
}

require_bundle_id() {
  local bundle="$1"
  local expected="$2"
  local label="$3"
  local actual
  actual="$(plist_value "$bundle/Contents/Info.plist" "CFBundleIdentifier")"
  printf '%s=%s\n' "$label" "${actual:-missing}"
  if [[ "$actual" != "$expected" ]]; then
    fail "$label expected $expected, got ${actual:-missing}"
  fi
}

require_plist_value() {
  local plist="$1"
  local key="$2"
  local expected="$3"
  local label="$4"
  local actual
  actual="$(plist_value "$plist" "$key")"
  printf '%s=%s\n' "$label" "${actual:-missing}"
  if [[ "$actual" != "$expected" ]]; then
    fail "$label expected $expected, got ${actual:-missing}"
  fi
}

document_type_contains_extension() {
  local plist="$1"
  local extension="$2"
  /usr/bin/python3 - "$plist" "$extension" <<'PY'
import plistlib
import sys

path, ext = sys.argv[1], sys.argv[2]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for type_decl in info.get("UTExportedTypeDeclarations", []):
    spec = type_decl.get("UTTypeTagSpecification", {})
    exts = spec.get("public.filename-extension", [])
    if isinstance(exts, str):
        exts = [exts]
    if ext in exts:
        sys.exit(0)
sys.exit(1)
PY
}

document_role_contains_uti() {
  local plist="$1"
  local uti="$2"
  /usr/bin/python3 - "$plist" "$uti" <<'PY'
import plistlib
import sys

path, uti = sys.argv[1], sys.argv[2]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for doc in info.get("CFBundleDocumentTypes", []):
    types = doc.get("LSItemContentTypes", [])
    if uti in types:
        sys.exit(0)
sys.exit(1)
PY
}

url_scheme_registered() {
  local plist="$1"
  local scheme="$2"
  /usr/bin/python3 - "$plist" "$scheme" <<'PY'
import plistlib
import sys

path, scheme = sys.argv[1], sys.argv[2].lower()
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for url_type in info.get("CFBundleURLTypes", []):
    schemes = url_type.get("CFBundleURLSchemes", [])
    if any(str(item).lower() == scheme for item in schemes):
        sys.exit(0)
sys.exit(1)
PY
}

document_type_named() {
  local plist="$1"
  local uti="$2"
  local expected_name="$3"
  /usr/bin/python3 - "$plist" "$uti" "$expected_name" <<'PY'
import plistlib
import sys

path, uti, expected = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for doc in info.get("CFBundleDocumentTypes", []):
    if uti in doc.get("LSItemContentTypes", []) and doc.get("CFBundleTypeName") == expected:
        sys.exit(0)
sys.exit(1)
PY
}

exported_type_named() {
  local plist="$1"
  local uti="$2"
  local expected_description="$3"
  /usr/bin/python3 - "$plist" "$uti" "$expected_description" <<'PY'
import plistlib
import sys

path, uti, expected = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for decl in info.get("UTExportedTypeDeclarations", []):
    if decl.get("UTTypeIdentifier") == uti and decl.get("UTTypeDescription") == expected:
        sys.exit(0)
sys.exit(1)
PY
}

url_scheme_named() {
  local plist="$1"
  local scheme="$2"
  local expected_name="$3"
  /usr/bin/python3 - "$plist" "$scheme" "$expected_name" <<'PY'
import plistlib
import sys

path, scheme, expected = sys.argv[1], sys.argv[2].lower(), sys.argv[3]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
for url_type in info.get("CFBundleURLTypes", []):
    if url_type.get("CFBundleURLName") != expected:
        continue
    if any(str(item).lower() == scheme for item in url_type.get("CFBundleURLSchemes", [])):
        sys.exit(0)
sys.exit(1)
PY
}

printf 'supadriveMacArtifactCheck=started\n'
printf 'appPath=%s\n' "$APP_PATH"
printf 'teamID=%s\n' "$TEAM_ID"
if [[ "$ALLOW_UNSIGNED_DEBUG" == "1" ]]; then
  printf 'artifactSigningMode=unsigned-debug\n'
fi

require_file "$APP_PATH" "Supadrive app"
require_file "$APPEX" "Supadrive filesystem extension"
require_file "$FINDER_APPEX" "Supadrive Finder Sync extension"
if [[ -d "$FINDER_APPEX" ]]; then
  finder_id="$(plist_value "$FINDER_APPEX/Contents/Info.plist" "CFBundleIdentifier")"
  if [[ "$finder_id" != "$FINDER_ID" ]]; then
    fail "Finder Sync bundle ID is $finder_id, expected $FINDER_ID"
  fi
fi
require_file "$HELPER_APP" "Supadrive folder component app"
require_file "$FILESYSTEM_SERVICE" "Supadrive folder component"
require_file "$SYNC_HELPER" "Supadrive sync helper"
require_file "$SEARCH_HELPER" "Supadrive search helper"
require_file "$INGEST_HELPER" "Supadrive metadata ingest helper"
require_file "$ACCOUNT_HELPER" "Supadrive account helper"

if [[ "$failures" != "0" ]]; then
  printf 'supadriveMacArtifactStatus=failed\n'
  exit 1
fi

combined_ids="$(
  plist_value "$APP_PATH/Contents/Info.plist" "CFBundleIdentifier"
  plist_value "$APPEX/Contents/Info.plist" "CFBundleIdentifier"
  plist_value "$HELPER_APP/Contents/Info.plist" "CFBundleIdentifier"
)"
if grep -Eiq 'runtime-probe|runtimeprobe|proof' <<<"$combined_ids"; then
  fail "prototype/proof bundle identifier remains: $combined_ids"
fi

require_bundle_id "$APP_PATH" "$HOST_ID" "hostBundleID"
require_bundle_id "$APPEX" "$FSKIT_ID" "fskitBundleID"
require_bundle_id "$HELPER_APP" "$HELPER_ID" "filesystemHelperBundleID"
require_plist_value "$APP_PATH/Contents/Info.plist" "CFBundleName" "Supadrive" "hostBundleName"
require_plist_value "$APP_PATH/Contents/Info.plist" "CFBundleDisplayName" "Supadrive" "hostDisplayName"
require_plist_value "$APP_PATH/Contents/Info.plist" "CFBundleIconFile" "AppIcon" "hostBundleIcon"
require_plist_value "$APP_PATH/Contents/Info.plist" "CFBundleIconName" "AppIcon" "hostBundleIconName"
if /usr/libexec/PlistBuddy -c "Print :LSUIElement" "$APP_PATH/Contents/Info.plist" >/dev/null 2>&1; then
  fail "Supadrive.app must show as a normal Dock app; host LSUIElement is set"
fi
printf 'hostDockAppMode=ready\n'
require_plist_value "$APPEX/Contents/Info.plist" "CFBundleName" "Supadrive Folder" "filesystemBundleName"
require_plist_value "$APPEX/Contents/Info.plist" "CFBundleDisplayName" "Supadrive Folder" "filesystemDisplayName"
require_plist_value "$APPEX/Contents/Info.plist" "CFBundleIconFile" "AppIcon" "filesystemBundleIcon"
require_plist_value "$APPEX/Contents/Info.plist" "CFBundleIconName" "AppIcon" "filesystemBundleIconName"

if [[ ! -f "$APP_PATH/Contents/Resources/AppIcon.icns" || ! -f "$APP_PATH/Contents/Resources/Assets.car" ]]; then
  fail "Supadrive.app is missing compiled AppIcon resources"
fi
printf 'hostBundleIconResource=ready\n'
require_file "$APPEX/Contents/Resources/VolumeIcon.icns" "FSKit volume icon"
require_file "$APPEX/Contents/Resources/AppIcon.icns" "FSKit app icon"
require_file "$HELPER_APP/Contents/Resources/AppIcon.icns" "folder helper app icon"
require_file "$HELPER_APP/Contents/Resources/VolumeIcon.icns" "folder helper space icon"
require_file "$APP_PATH/Contents/Resources/AppIcon.iconset/sidebar_16x16.png" "Finder sidebar template icon"
printf 'filesystemVolumeIconResource=ready\n'

if [[ -e "$APP_PATH/Contents/Helpers/supadrive-fskit-runtime" || -e "$APP_PATH/Contents/Helpers/SupadriveFolder" ]]; then
  fail "Supadrive folder component must be inside SupadriveFilesystemHelper.app, not directly under Contents/Helpers"
fi
if [[ -e "$HELPER_MACOS/supadrive-fskit-runtime" ]]; then
  fail "legacy supadrive-fskit-runtime compatibility alias remains inside SupadriveFilesystemHelper.app"
fi
if [[ -e "$APP_PATH/Contents/Helpers/supadrive-fskit-sync-proof" || -e "$APP_PATH/Contents/Helpers/supadrive-fskit-search-proof" || -e "$APP_PATH/Contents/Helpers/supadrive-fskit-ingest-namespace" ]]; then
  fail "proof-named helper remains in Contents/Helpers"
fi

if ! /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_PATH" >/tmp/supadrive-artifact-codesign.log 2>&1; then
  sed -n '1,120p' /tmp/supadrive-artifact-codesign.log >&2
  fail "codesign deep strict verification failed"
fi

if [[ "$ALLOW_UNSIGNED_DEBUG" == "1" ]]; then
  printf 'releaseSigningCheck=skipped-for-debug\n'
else
  forbid_entitlement "$APP_PATH" "com.apple.application-identifier" "Supadrive host app"
  require_entitlement "$APPEX" "com.apple.developer.fskit.fsmodule" "Supadrive FSKit extension"
  require_entitlement "$APPEX" "com.apple.developer.team-identifier" "Supadrive FSKit extension"
  require_entitlement "$APPEX" "${TEAM_ID}.${FSKIT_ID}" "Supadrive FSKit extension"
  require_entitlement "$HELPER_APP" "com.apple.developer.team-identifier" "Supadrive folder component app"
  require_entitlement "$HELPER_APP" "${TEAM_ID}.${HELPER_ID}" "Supadrive folder component app"
  require_entitlement "$FILESYSTEM_SERVICE" "com.apple.developer.team-identifier" "Supadrive folder component"
  require_entitlement "$FILESYSTEM_SERVICE" "${TEAM_ID}.${HELPER_ID}" "Supadrive folder component"

  require_file "$APPEX/Contents/embedded.provisionprofile" "FSKit extension provisioning profile"
  require_file "$HELPER_APP/Contents/embedded.provisionprofile" "Supadrive folder component provisioning profile"
  if [[ -e "$APPEX/Contents/embedded.provisionprofile" ]]; then
    require_profile_all_devices "$APPEX/Contents/embedded.provisionprofile" "FSKit extension"
  fi
  if [[ -e "$HELPER_APP/Contents/embedded.provisionprofile" ]]; then
    require_profile_all_devices "$HELPER_APP/Contents/embedded.provisionprofile" "Supadrive folder component"
  fi
fi

if document_role_contains_uti "$APP_PATH/Contents/Info.plist" "dev.supadrive.setup" &&
   document_role_contains_uti "$APP_PATH/Contents/Info.plist" "dev.supadrive.workspace" &&
   document_type_contains_extension "$APP_PATH/Contents/Info.plist" "supadrive-setup" &&
   document_type_contains_extension "$APP_PATH/Contents/Info.plist" "supadrive-workspace" &&
   url_scheme_registered "$APP_PATH/Contents/Info.plist" "supadrive" &&
   document_type_named "$APP_PATH/Contents/Info.plist" "dev.supadrive.setup" "Supadrive Invite" &&
   document_type_named "$APP_PATH/Contents/Info.plist" "dev.supadrive.workspace" "Supadrive Workspace" &&
   exported_type_named "$APP_PATH/Contents/Info.plist" "dev.supadrive.setup" "Supadrive Invite" &&
   exported_type_named "$APP_PATH/Contents/Info.plist" "dev.supadrive.workspace" "Supadrive Workspace" &&
   url_scheme_named "$APP_PATH/Contents/Info.plist" "supadrive" "Supadrive Invite Link"; then
  printf 'setupFileHandling=ready\n'
else
  fail "Supadrive.app Info.plist does not fully register product-named .supadrive-setup, .supadrive-workspace, and supadrive:// invite link handling"
fi

if [[ "$failures" == "0" ]]; then
  printf 'supadriveMacArtifactStatus=ready\n'
  exit 0
fi

printf 'supadriveMacArtifactStatus=failed\n'
exit 1
