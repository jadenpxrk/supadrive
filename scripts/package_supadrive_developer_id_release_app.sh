#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" ]]; then
  if selected_developer_dir="$(xcode-select -p 2>/dev/null)" && [[ -d "$selected_developer_dir" ]]; then
    export DEVELOPER_DIR="$selected_developer_dir"
  elif [[ -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
  fi
fi

NOTARY_PROFILE="${SUPADRIVE_NOTARY_PROFILE:-supadrive-notary}"
NOTARY_KEY_PATH="$(supadrive_notary_key_path || true)"
NOTARY_KEY_ID="$(supadrive_notary_key_id || true)"
NOTARY_ISSUER="$(supadrive_notary_issuer_id || true)"
SKIP_NOTARY="${SUPADRIVE_SKIP_APP_NOTARY:-${SUPADRIVE_SKIP_NOTARY:-0}}"

IDENTITY="${SUPADRIVE_DEVELOPER_ID_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | awk '/Developer ID Application:/ { print $2; exit }')"
fi
if [[ -z "$IDENTITY" ]]; then
  if [[ "$SKIP_NOTARY" == "1" ]]; then
    IDENTITY="-"
    printf 'warning: no Developer ID Application signing identity found; using ad-hoc signing for local-development app\n' >&2
  else
    printf 'error: no Developer ID Application signing identity found\n' >&2
    exit 1
  fi
fi
CODESIGN_TIMESTAMP_ARGS=(--timestamp)
if [[ "$IDENTITY" == "-" ]]; then
  CODESIGN_TIMESTAMP_ARGS=(--timestamp=none)
fi
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
APPEX_BUNDLE_ID="com.jaehyeongpark.supadrive.filesystem"
XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"
RUNTIME_OUT="${SUPADRIVE_RUNTIME_BUILD_DIR:-"$ROOT/.build/supadrive-runtime"}"
DERIVED_DATA="${SUPADRIVE_FSKIT_APP_DERIVED_DATA:-/private/tmp/supadrive-fskit-developer-id-derived}"
ARCHIVE_PATH="${SUPADRIVE_DEVELOPER_ID_ARCHIVE_PATH:-/private/tmp/supadrive-fskit-developer-id-archive/Supadrive.xcarchive}"
EXPORT_PATH="${SUPADRIVE_DEVELOPER_ID_EXPORT_PATH:-/private/tmp/supadrive-fskit-developer-id-export}"
EXPORT_OPTIONS="${SUPADRIVE_DEVELOPER_ID_EXPORT_OPTIONS:-"$ROOT/scripts/export_options_developer_id.plist"}"
DIST_ROOT="${SUPADRIVE_DEVELOPER_ID_DIST_DIR:-"$ROOT/dist/SupadriveDeveloperIDApp"}"
APP_NAME="Supadrive.app"
EXPORTED_APP="$EXPORT_PATH/$APP_NAME"
DIST_APP="$DIST_ROOT/$APP_NAME"
ELECTRON_APP="$ROOT/apps/desktop/node_modules/electron/dist/Electron.app"
DESKTOP_OUT="$ROOT/apps/desktop/out"
ICON_COMPOSER="$ROOT/apps/desktop/resources/AppIcon.icon"
HELPERS_DIR="$DIST_APP/Contents/Helpers"
RUNTIME_AGENT_APP="$HELPERS_DIR/SupadriveFilesystemHelper.app"
RUNTIME_AGENT_MACOS="$RUNTIME_AGENT_APP/Contents/MacOS"
ZIP_PATH="${SUPADRIVE_DEVELOPER_ID_ZIP_PATH:-"$ROOT/dist/SupadriveDeveloperIDApp.zip"}"
PACKAGED_API_BASE_URL="${SUPADRIVE_PACKAGED_API_BASE_URL:-${SUPADRIVE_API_BASE_URL:-https://api.supadrive.app}}"
ENTITLEMENTS_DIR="${TMPDIR:-/tmp}/supadrive-developer-id-entitlements"
APPEX_ENTITLEMENTS="$ENTITLEMENTS_DIR/SupadriveFilesystem.developer-id.entitlements"
HOST_ENTITLEMENTS="$ENTITLEMENTS_DIR/Supadrive.developer-id.entitlements"
RUNTIME_ENTITLEMENTS="$ENTITLEMENTS_DIR/SupadriveFolder.developer-id.entitlements"

xcode_provisioning_args=()
has_xcode_provisioning_args=0
if [[ -n "$XCODE_AUTH_KEY_PATH" || -n "$XCODE_AUTH_KEY_ID" || -n "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
  if [[ -z "$XCODE_AUTH_KEY_PATH" || -z "$XCODE_AUTH_KEY_ID" || -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'error: Xcode provisioning API key path, key ID, and issuer ID must be set together. Accepted env names: SUPADRIVE_XCODE_AUTH_*, APP_STORE_CONNECT_API_*, APP_STORE_CONNECT_*, or ASC_*.\n' >&2
    exit 1
  fi
  if [[ ! -f "$XCODE_AUTH_KEY_PATH" ]] || ! /usr/bin/head -c 1 "$XCODE_AUTH_KEY_PATH" >/dev/null 2>&1; then
    printf 'error: Xcode provisioning API key is not readable: %s\n' "$XCODE_AUTH_KEY_PATH" >&2
    printf 'hint: prepare a local readable key with scripts/prepare_supadrive_xcode_auth_key.sh --source LOCAL_KEY --key-id %s --issuer %s, then rerun this script. Supadrive auto-loads ~/.supadrive/xcode-provisioning.env when readable.\n' "$XCODE_AUTH_KEY_ID" "$XCODE_AUTH_KEY_ISSUER_ID" >&2
    if [[ "$XCODE_AUTH_KEY_PATH" == *"/Mobile Documents/"* ]]; then
      printf 'hint: this path is in iCloud Drive; download/copy the .p8 to a normal local folder first if macOS denies access\n' >&2
    fi
    exit 1
  fi
  xcode_provisioning_args+=(
    -authenticationKeyPath "$XCODE_AUTH_KEY_PATH"
    -authenticationKeyID "$XCODE_AUTH_KEY_ID"
    -authenticationKeyIssuerID "$XCODE_AUTH_KEY_ISSUER_ID"
  )
  has_xcode_provisioning_args=1
  printf 'xcodeProvisioningAuth=api-key\n'
fi

preflight_notary_credentials() {
  if [[ "$SKIP_NOTARY" == "1" ]]; then
    printf 'warning: app notarization is disabled by SUPADRIVE_SKIP_APP_NOTARY/SUPADRIVE_SKIP_NOTARY; artifact is local-development only\n' >&2
    return 0
  fi

  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    if [[ -z "$NOTARY_KEY_ID" || -z "$NOTARY_ISSUER" ]]; then
      printf 'error: SUPADRIVE_NOTARY_KEY_PATH requires SUPADRIVE_NOTARY_KEY_ID and SUPADRIVE_NOTARY_ISSUER\n' >&2
      exit 1
    fi
    if [[ ! -f "$NOTARY_KEY_PATH" ]] || ! /usr/bin/head -c 1 "$NOTARY_KEY_PATH" >/dev/null 2>&1; then
      printf 'error: notary key is not readable: %s\n' "$NOTARY_KEY_PATH" >&2
      printf 'hint: fix the file permission in Finder, move the key to a readable local path, or use xcrun notarytool store-credentials and SUPADRIVE_NOTARY_PROFILE\n' >&2
      printf 'hint: if the key is in iCloud Drive, copy it to a normal local folder first; notarytool may not be able to read cloud-protected files\n' >&2
      printf 'hint: for a local-only build, set SUPADRIVE_SKIP_APP_NOTARY=1\n' >&2
      exit 1
    fi
    return 0
  fi

  local log_path="${TMPDIR:-/tmp}/supadrive-notary-preflight.$$.log"
  if ! xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" --output-format json --no-progress >"$log_path" 2>&1; then
    printf 'error: notary keychain profile is unavailable or invalid: %s\n' "$NOTARY_PROFILE" >&2
    sed -n '1,80p' "$log_path" >&2
    printf 'hint: recreate it with xcrun notarytool store-credentials %s ...\n' "$NOTARY_PROFILE" >&2
    printf 'hint: or set SUPADRIVE_NOTARY_KEY_PATH/SUPADRIVE_NOTARY_KEY_ID/SUPADRIVE_NOTARY_ISSUER\n' >&2
    printf 'hint: for a local-only build, set SUPADRIVE_SKIP_APP_NOTARY=1\n' >&2
    exit 1
  fi
  rm -f "$log_path"
}

preflight_notary_credentials

scripts/build_fskit_runtime_binaries.sh
pnpm --filter supadrive-desktop build

rm -rf "$ARCHIVE_PATH" "$EXPORT_PATH"
archive_args=(
  -project apps/macos/App/SupadriveFSKitRuntimeProbe.xcodeproj
  -scheme Supadrive
  -configuration Release
  -archivePath "$ARCHIVE_PATH"
  -derivedDataPath "$DERIVED_DATA"
  -allowProvisioningUpdates
)
export_args=(
  -exportArchive
  -archivePath "$ARCHIVE_PATH"
  -exportPath "$EXPORT_PATH"
  -exportOptionsPlist "$EXPORT_OPTIONS"
  -allowProvisioningUpdates
)
if [[ "$has_xcode_provisioning_args" == "1" ]]; then
  xcodebuild "${archive_args[@]}" "${xcode_provisioning_args[@]}" archive
  xcodebuild "${export_args[@]}" "${xcode_provisioning_args[@]}"
else
  xcodebuild "${archive_args[@]}" archive
  xcodebuild "${export_args[@]}"
fi

rm -rf "$DIST_ROOT" "$ZIP_PATH"
mkdir -p "$DIST_ROOT"
if [[ ! -d "$ELECTRON_APP" ]]; then
  printf 'error: missing Electron app runtime: %s\n' "$ELECTRON_APP" >&2
  printf 'hint: run pnpm install before packaging Supadrive\n' >&2
  exit 1
fi
if [[ ! -f "$DESKTOP_OUT/main/index.js" || ! -f "$DESKTOP_OUT/renderer/index.html" ]]; then
  printf 'error: missing Electron desktop build output: %s\n' "$DESKTOP_OUT" >&2
  exit 1
fi
ditto "$ELECTRON_APP" "$DIST_APP"
rm -f "$DIST_APP/Contents/Resources/default_app.asar"
mkdir -p "$DIST_APP/Contents/Extensions" "$DIST_APP/Contents/PlugIns"
if [[ ! -x "$DESKTOP_OUT/main/supadrive-video-thumbnail" ]]; then
  printf 'error: missing native video thumbnail helper: %s\n' "$DESKTOP_OUT/main/supadrive-video-thumbnail" >&2
  exit 1
fi
APP_STAGE="$DIST_ROOT/app-stage"
rm -rf "$APP_STAGE"
mkdir -p "$APP_STAGE/resources"
ditto "$DESKTOP_OUT" "$APP_STAGE/out"
xcrun actool "$ICON_COMPOSER" --compile "$DIST_APP/Contents/Resources" --output-format human-readable-text --notices --warnings --app-icon AppIcon --enable-on-demand-resources NO --development-region en --target-device mac --minimum-deployment-target 26.0 --platform macosx --output-partial-info-plist "$DIST_ROOT/AppIcon.plist" >/dev/null
cp "$ROOT/apps/desktop/resources/icon.png" "$APP_STAGE/resources/icon.png"
cp "$ROOT/apps/desktop/resources/tray-template.png" "$APP_STAGE/resources/tray-template.png"
cp "$ROOT/apps/desktop/resources/tray-template@2x.png" "$APP_STAGE/resources/tray-template@2x.png"
cat > "$APP_STAGE/package.json" <<'JSON'
{
  "name": "supadrive-desktop",
  "version": "0.1.0",
  "type": "module",
  "main": "out/main/index.js"
}
JSON
# Executed or dlopened files must live on disk in app.asar.unpacked; Electron redirects their app.asar paths there.
APP_ASAR="$DIST_APP/Contents/Resources/app.asar"
npx --yes @electron/asar@4.3.0 pack "$APP_STAGE" "$APP_ASAR" --unpack '{*.node,supadrive-video-thumbnail}'
rm -rf "$APP_STAGE"
APP_ASAR_UNPACKED_MAIN="$APP_ASAR.unpacked/out/main"
if [[ ! -x "$APP_ASAR_UNPACKED_MAIN/supadrive-video-thumbnail" || ! -f "$APP_ASAR_UNPACKED_MAIN/supadrive-spotlight-window.node" ]]; then
  printf 'error: app.asar.unpacked is missing native helpers: %s\n' "$APP_ASAR_UNPACKED_MAIN" >&2
  exit 1
fi
APP_ASAR_HEADER_HASH="$(python3 - "$APP_ASAR" <<'PY'
import hashlib
import struct
import sys

# asar layout: uint32 4, uint32 header pickle size, uint32 payload size, uint32 JSON length, JSON header.
# Electron hashes the JSON header string (@electron/asar getRawHeader().headerString).
with open(sys.argv[1], "rb") as file:
    prefix = file.read(16)
    header_length = struct.unpack("<I", prefix[12:16])[0]
    print(hashlib.sha256(file.read(header_length)).hexdigest())
PY
)"
/usr/libexec/PlistBuddy -c "Delete :ElectronAsarIntegrity" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy \
  -c "Add :ElectronAsarIntegrity dict" \
  -c "Add :ElectronAsarIntegrity:Resources/app.asar dict" \
  -c "Add :ElectronAsarIntegrity:Resources/app.asar:algorithm string SHA256" \
  -c "Add :ElectronAsarIntegrity:Resources/app.asar:hash string $APP_ASAR_HEADER_HASH" \
  "$DIST_APP/Contents/Info.plist"
npx --yes @electron/fuses@2.1.3 write --app "$DIST_APP" \
  RunAsNode=off \
  EnableCookieEncryption=on \
  EnableNodeOptionsEnvironmentVariable=off \
  EnableNodeCliInspectArguments=off \
  EnableEmbeddedAsarIntegrityValidation=on \
  OnlyLoadAppFromAsar=on
ditto "$EXPORTED_APP/Contents/Extensions/SupadriveFilesystem.appex" "$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex"
if [[ -d "$EXPORTED_APP/Contents/PlugIns/SupadriveFinderSync.appex" ]]; then
  ditto "$EXPORTED_APP/Contents/PlugIns/SupadriveFinderSync.appex" "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex"
elif [[ -d "$EXPORTED_APP/Contents/Extensions/SupadriveFinderSync.appex" ]]; then
  ditto "$EXPORTED_APP/Contents/Extensions/SupadriveFinderSync.appex" "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex"
else
  printf 'error: Developer ID export did not include SupadriveFinderSync.appex\n' >&2
  exit 1
fi
mkdir -p "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex/Contents/Resources"
ditto "$ROOT/apps/desktop/resources/AppIcon.iconset" "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex/Contents/Resources/AppIcon.iconset"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconFile" "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex/Contents/Info.plist"
mkdir -p "$HELPERS_DIR"
/usr/libexec/PlistBuddy -c "Delete :SupadriveAPIBaseURL" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :SupadriveAPIBaseURL string $PACKAGED_API_BASE_URL" "$DIST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Supadrive" "$DIST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Supadrive" "$DIST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.jaehyeongpark.supadrive" "$DIST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconFile" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$DIST_APP/Contents/Info.plist"
ditto "$ROOT/apps/desktop/resources/AppIcon.iconset" "$DIST_APP/Contents/Resources/AppIcon.iconset"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIconName string AppIcon" "$DIST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :LSUIElement" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
python3 - "$DIST_APP/Contents/Info.plist" "$ROOT/apps/macos/App/HostInfo.plist" <<'PY'
import plistlib
import sys

target_path, source_path = sys.argv[1:]
with open(target_path, "rb") as file:
    target = plistlib.load(file)
with open(source_path, "rb") as file:
    source = plistlib.load(file)
for key in (
    "CFBundleDocumentTypes",
    "CFBundleURLTypes",
    "UTExportedTypeDeclarations",
    "LSApplicationCategoryType",
):
    if key in source:
        target[key] = source[key]
with open(target_path, "wb") as file:
    plistlib.dump(target, file)
PY
/usr/libexec/PlistBuddy -c "Delete :CFBundleIcons" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
plutil -lint "$DIST_APP/Contents/Info.plist" >/dev/null
printf 'packagedApiBaseURL=%s\n' "$PACKAGED_API_BASE_URL"

while IFS= read -r dylib; do
  codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" "$dylib"
done < <(find "$DIST_APP/Contents/Frameworks" -type f -name '*.dylib')
while IFS= read -r native_module; do
  codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" "$native_module"
done < <(find "$APP_ASAR.unpacked" -type f -name '*.node')
codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" "$APP_ASAR_UNPACKED_MAIN/supadrive-video-thumbnail"
codesign --force --deep --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" "$DIST_APP"

for helper in \
  supadrive-sync \
  supadrive-search \
  supadrive-ingest-namespace \
  supadrive-account
do
  cp "$RUNTIME_OUT/$helper" "$HELPERS_DIR/$helper"
  chmod 0755 "$HELPERS_DIR/$helper"
done

mkdir -p "$ENTITLEMENTS_DIR"

cat > "$APPEX_ENTITLEMENTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.application-identifier</key>
	<string>${TEAM_ID}.${APPEX_BUNDLE_ID}</string>
	<key>com.apple.developer.fskit.fsmodule</key>
	<true/>
	<key>com.apple.developer.team-identifier</key>
	<string>${TEAM_ID}</string>
	<key>com.apple.security.app-sandbox</key>
	<true/>
	<key>com.apple.security.network.client</key>
	<true/>
</dict>
</plist>
PLIST

HOST_LIBRARY_VALIDATION_ENTITLEMENT=""
# Ad-hoc signatures have no Team ID, so hardened-runtime library validation rejects Electron Framework.
if [[ "$IDENTITY" == "-" ]]; then
  HOST_LIBRARY_VALIDATION_ENTITLEMENT=$'\t<key>com.apple.security.cs.disable-library-validation</key>\n\t<true/>'
fi

cat > "$HOST_ENTITLEMENTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.security.cs.allow-jit</key>
	<true/>
${HOST_LIBRARY_VALIDATION_ENTITLEMENT}
	<key>com.apple.security.app-sandbox</key>
	<false/>
</dict>
</plist>
PLIST

cat > "$RUNTIME_ENTITLEMENTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.application-identifier</key>
	<string>${TEAM_ID}.${APPEX_BUNDLE_ID}</string>
	<key>com.apple.developer.team-identifier</key>
	<string>${TEAM_ID}</string>
</dict>
</plist>
PLIST

sign_runtime() {
  codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" "$1"
}

sign_runtime_helper() {
  codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" --entitlements "$RUNTIME_ENTITLEMENTS" "$1"
}

sign_runtime_with_entitlements() {
  codesign --force --sign "$IDENTITY" --options runtime "${CODESIGN_TIMESTAMP_ARGS[@]}" --entitlements "$2" "$1"
}

assert_entitlement_contains() {
  local path="$1"
  local expected="$2"
  local label="$3"
  local output
  output="$(codesign -d --entitlements - "$path" 2>&1 || true)"
  if ! grep -Fq "$expected" <<<"$output"; then
    printf 'error: %s is missing expected entitlement evidence: %s\n' "$label" "$expected" >&2
    printf '%s\n' "$output" | sed -n '1,120p' >&2
    exit 1
  fi
}

assert_entitlement_absent() {
  local path="$1"
  local unexpected="$2"
  local label="$3"
  local output
  output="$(codesign -d --entitlements - "$path" 2>&1 || true)"
  if grep -Fq "$unexpected" <<<"$output"; then
    printf 'error: %s contains unexpected entitlement evidence: %s\n' "$label" "$unexpected" >&2
    printf '%s\n' "$output" | sed -n '1,120p' >&2
    exit 1
  fi
}

for helper_path in "$HELPERS_DIR"/*; do
  if [[ -f "$helper_path" ]]; then
    sign_runtime "$helper_path"
  fi
done

if [[ -f "$DIST_APP/Contents/MacOS/Supadrive.debug.dylib" ]]; then
  sign_runtime "$DIST_APP/Contents/MacOS/Supadrive.debug.dylib"
fi
if [[ -f "$DIST_APP/Contents/MacOS/__preview.dylib" ]]; then
  sign_runtime "$DIST_APP/Contents/MacOS/__preview.dylib"
fi

APPEX="$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex"
if [[ ! -f "$APPEX/Contents/embedded.provisionprofile" ]]; then
  printf 'error: Developer ID export did not embed an FSKit appex provisioning profile\n' >&2
  exit 1
fi
HOST_APP_ICON="$DIST_APP/Contents/Resources/AppIcon.icns"
if [[ ! -f "$HOST_APP_ICON" ]]; then
  printf 'error: host AppIcon.icns is missing; cannot embed the FSKit volume icon\n' >&2
  exit 1
fi

rm -rf "$RUNTIME_AGENT_APP"
mkdir -p "$RUNTIME_AGENT_MACOS"
cp "$RUNTIME_OUT/SupadriveFolder" "$RUNTIME_AGENT_MACOS/SupadriveFolder"
cp "$RUNTIME_OUT/supadrive-sync" "$RUNTIME_AGENT_MACOS/supadrive-sync"
chmod 0755 "$RUNTIME_AGENT_MACOS/SupadriveFolder" "$RUNTIME_AGENT_MACOS/supadrive-sync"
cp "$APPEX/Contents/embedded.provisionprofile" "$RUNTIME_AGENT_APP/Contents/embedded.provisionprofile"
cat > "$RUNTIME_AGENT_APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>SupadriveFolder</string>
	<key>CFBundleIdentifier</key>
	<string>${APPEX_BUNDLE_ID}</string>
	<key>CFBundleName</key>
	<string>Supadrive Folder</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>0.1</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>LSUIElement</key>
	<true/>
</dict>
</plist>
PLIST
mkdir -p "$APPEX/Contents/Resources" "$RUNTIME_AGENT_APP/Contents/Resources"
cp "$HOST_APP_ICON" "$APPEX/Contents/Resources/AppIcon.icns"
cp "$HOST_APP_ICON" "$APPEX/Contents/Resources/VolumeIcon.icns"
cp "$HOST_APP_ICON" "$RUNTIME_AGENT_APP/Contents/Resources/AppIcon.icns"
cp "$HOST_APP_ICON" "$RUNTIME_AGENT_APP/Contents/Resources/VolumeIcon.icns"
sign_runtime "$RUNTIME_AGENT_MACOS/supadrive-sync"
sign_runtime_helper "$RUNTIME_AGENT_MACOS/SupadriveFolder"
sign_runtime_helper "$RUNTIME_AGENT_APP"

SQUIRREL_FRAMEWORK="$DIST_APP/Contents/Frameworks/Squirrel.framework"
SQUIRREL_SHIPIT="$SQUIRREL_FRAMEWORK/Versions/A/Resources/ShipIt"
sign_runtime "$SQUIRREL_SHIPIT"
sign_runtime "$SQUIRREL_FRAMEWORK"

codesign \
  --force \
  --sign "$IDENTITY" \
  --options runtime \
  "${CODESIGN_TIMESTAMP_ARGS[@]}" \
  --entitlements "$APPEX_ENTITLEMENTS" \
  "$APPEX"

FINDER_SYNC_APPEX="$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex"
FINDER_SYNC_ENTITLEMENTS="$ROOT/apps/macos/App/SupadriveFinderSync.entitlements"
if [[ -d "$FINDER_SYNC_APPEX" ]]; then
  sign_runtime_with_entitlements "$FINDER_SYNC_APPEX" "$FINDER_SYNC_ENTITLEMENTS"
fi

for electron_helper in "$DIST_APP"/Contents/Frameworks/Electron\ Helper*.app; do
  sign_runtime_with_entitlements "$electron_helper" "$HOST_ENTITLEMENTS"
done

codesign \
  --force \
  --sign "$IDENTITY" \
  --options runtime \
  "${CODESIGN_TIMESTAMP_ARGS[@]}" \
  --entitlements "$HOST_ENTITLEMENTS" \
  "$DIST_APP"

assert_entitlement_contains "$APPEX" "com.apple.developer.fskit.fsmodule" "Supadrive FSKit extension"
assert_entitlement_contains "$APPEX" "${TEAM_ID}.${APPEX_BUNDLE_ID}" "Supadrive FSKit extension"
assert_entitlement_contains "$RUNTIME_AGENT_APP" "com.apple.application-identifier" "Supadrive folder component"
assert_entitlement_contains "$RUNTIME_AGENT_APP" "${TEAM_ID}.${APPEX_BUNDLE_ID}" "Supadrive folder component"
assert_entitlement_contains "$RUNTIME_AGENT_MACOS/SupadriveFolder" "com.apple.application-identifier" "Supadrive folder executable"
assert_entitlement_contains "$RUNTIME_AGENT_MACOS/SupadriveFolder" "${TEAM_ID}.${APPEX_BUNDLE_ID}" "Supadrive folder executable"
assert_entitlement_absent "$DIST_APP" "com.apple.application-identifier" "Supadrive host app"

codesign --verify --deep --strict --verbose=2 "$DIST_APP"
SUPADRIVE_ARTIFACT_APP="$DIST_APP" SUPADRIVE_TEAM_ID="$TEAM_ID" scripts/check_supadrive_macos_artifact.sh
ditto -c -k --keepParent "$DIST_APP" "$ZIP_PATH"

if [[ "$SKIP_NOTARY" == "1" ]]; then
  printf 'warning: app zip was signed but not notarized; use only for internal validation\n' >&2
else
  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    xcrun notarytool submit "$ZIP_PATH" --key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
  else
    xcrun notarytool submit "$ZIP_PATH" --keychain-profile "$NOTARY_PROFILE" --wait
  fi
  xcrun stapler staple "$DIST_APP"
  spctl -a -vv "$DIST_APP"
  ditto -c -k --keepParent "$DIST_APP" "$ZIP_PATH"
fi

cat > "$DIST_ROOT/README_DEVELOPER_ID_RELEASE.md" <<'MARKDOWN'
# Supadrive Developer ID Release App

This package is Developer ID signed and configured to use the hosted Supadrive API. Normal release builds must be submitted
for Apple notarization and stapled. Local-only builds may skip notarization for
internal validation, but those builds are not suitable for another Mac.

Install check on a fresh Mac:

1. Copy `Supadrive.app` to `/Applications`.
2. Open `Supadrive.app`.
3. Create or sign in to a workspace, then create or choose a filespace.
4. Supadrive saves scoped workspace access to Keychain for this Mac.
5. Use Supadrive Home to connect the filespace. Supadrive refreshes the file list without opening files.
6. Supadrive connects the selected Space under Finder Locations automatically after the workspace, filespace, file list refresh, and Supadrive Folder access are ready.
7. If macOS asks for Supadrive Folder access, enable Supadrive under System Settings -> General -> Login Items & Extensions -> File System Extensions. Return to Supadrive; it will finish connecting automatically.

Normal setup should use Supadrive Home: account, workspace, filespace, Supadrive Folder.
Storage-provider details stay hidden unless Custom Storage is enabled.

Set Up Another Mac:

1. On Mac A, invite the teammate or trusted Mac from Supadrive Home.
2. On Mac B, open Supadrive and join the same workspace.
3. Supadrive saves scoped workspace access to Keychain, refreshes which files are available without opening them, and connects the selected Space in Finder when Supadrive Folder is ready.
4. Each Mac keeps its own hidden cache and device identity.

If the Supadrive toggle under File System Extensions still cannot be enabled from this notarized build, check Console for `fskitd` enablement errors. This package is produced through Xcode's Developer ID archive/export flow so the Supadrive Folder permission component keeps its embedded Developer ID provisioning profile. The Supadrive folder component is also signed with a Team ID/application identifier entitlement because macOS uses the current per-user Supadrive component identity when enabling and launching the module.
MARKDOWN

printf 'distPath=%s\n' "$DIST_ROOT"
printf 'zipPath=%s\n' "$ZIP_PATH"
printf 'appPath=%s\n' "$DIST_APP"
printf 'developerIDIdentity=%s\n' "$IDENTITY"
codesign -dv "$DIST_APP" 2>&1 | sed -n 's/^/codesign: /p'
codesign -d --entitlements - "$APPEX" 2>&1 | sed -n 's/^/appexEntitlements: /p'
codesign -d --entitlements - "$RUNTIME_AGENT_APP" 2>&1 | sed -n 's/^/supadriveFolderComponentEntitlements: /p'
codesign -d --entitlements - "$RUNTIME_AGENT_MACOS/SupadriveFolder" 2>&1 | sed -n 's/^/supadriveFolderExecutableEntitlements: /p'
