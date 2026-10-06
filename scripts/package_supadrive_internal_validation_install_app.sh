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

RUNTIME_OUT="${SUPADRIVE_RUNTIME_BUILD_DIR:-"$ROOT/.build/supadrive-runtime"}"
DERIVED_DATA="${SUPADRIVE_FSKIT_APP_DERIVED_DATA:-/private/tmp/supadrive-fskit-menu-derived}"
DIST_ROOT="${SUPADRIVE_TWO_MAC_DIST_DIR:-"$ROOT/dist/SupadriveInternalValidationInstall"}"
APP_NAME="Supadrive.app"
BUILT_APP="$DERIVED_DATA/Build/Products/Debug/$APP_NAME"
DIST_APP="$DIST_ROOT/$APP_NAME"
HELPERS_DIR="$DIST_APP/Contents/Helpers"
RUNTIME_AGENT_APP="$HELPERS_DIR/SupadriveFilesystemHelper.app"
RUNTIME_AGENT_MACOS="$RUNTIME_AGENT_APP/Contents/MacOS"
FSKIT_PROFILE="$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex/Contents/embedded.provisionprofile"
PACKAGED_API_BASE_URL="${SUPADRIVE_PACKAGED_API_BASE_URL:-${SUPADRIVE_API_BASE_URL:-https://api.supadrive.app}}"
REQUIRED_DEVICES="${SUPADRIVE_REQUIRED_PROVISIONED_DEVICES:-}"
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
APPEX_BUNDLE_ID="com.jaehyeongpark.supadrive.filesystem"
ENTITLEMENTS_DIR="${TMPDIR:-/tmp}/supadrive-internal-install-entitlements"
RUNTIME_ENTITLEMENTS="$ENTITLEMENTS_DIR/SupadriveFolder.internal.entitlements"
XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"

xcode_provisioning_args=()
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
  printf 'xcodeProvisioningAuth=api-key\n'
fi

scripts/build_fskit_runtime_binaries.sh

xcodebuild_args=(
  -project apps/macos/App/SupadriveFSKitRuntimeProbe.xcodeproj
  -scheme Supadrive
  -configuration Debug
  -derivedDataPath "$DERIVED_DATA"
  -allowProvisioningUpdates
)
if [[ ${#xcode_provisioning_args[@]} -gt 0 ]]; then
  xcodebuild_args+=("${xcode_provisioning_args[@]}")
fi
xcodebuild_args+=(build)
xcodebuild "${xcodebuild_args[@]}"

rm -rf "$DIST_ROOT"
mkdir -p "$DIST_ROOT"
ditto "$BUILT_APP" "$DIST_APP"
mkdir -p "$HELPERS_DIR"
/usr/libexec/PlistBuddy -c "Delete :SupadriveAPIBaseURL" "$DIST_APP/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :SupadriveAPIBaseURL string $PACKAGED_API_BASE_URL" "$DIST_APP/Contents/Info.plist"
ditto "$ROOT/apps/desktop/resources/AppIcon.iconset" "$DIST_APP/Contents/Resources/AppIcon.iconset"
plutil -lint "$DIST_APP/Contents/Info.plist" >/dev/null
printf 'packagedApiBaseURL=%s\n' "$PACKAGED_API_BASE_URL"

for helper in \
  supadrive-sync \
  supadrive-search \
  supadrive-ingest-namespace
do
  cp "$RUNTIME_OUT/$helper" "$HELPERS_DIR/$helper"
  chmod 0755 "$HELPERS_DIR/$helper"
done

identity="${SUPADRIVE_CODESIGN_IDENTITY:-}"
if [[ -z "$identity" ]]; then
  identity="$(security find-identity -v -p codesigning 2>/dev/null | awk '/Apple Development:/ { print $2; exit }')"
fi
if [[ -z "$identity" ]]; then
  identity="-"
fi
printf 'codesignIdentity=%s\n' "$identity"

mkdir -p "$ENTITLEMENTS_DIR" "$RUNTIME_AGENT_MACOS"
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

for helper_path in "$HELPERS_DIR"/*; do
  if [[ -f "$helper_path" ]]; then
    codesign --force --sign "$identity" --timestamp=none "$helper_path"
  fi
done

rm -rf "$RUNTIME_AGENT_APP"
mkdir -p "$RUNTIME_AGENT_MACOS"
cp "$RUNTIME_OUT/SupadriveFolder" "$RUNTIME_AGENT_MACOS/SupadriveFolder"
cp "$RUNTIME_OUT/supadrive-sync" "$RUNTIME_AGENT_MACOS/supadrive-sync"
chmod 0755 "$RUNTIME_AGENT_MACOS/SupadriveFolder" "$RUNTIME_AGENT_MACOS/supadrive-sync"
if [[ -f "$FSKIT_PROFILE" ]]; then
  cp "$FSKIT_PROFILE" "$RUNTIME_AGENT_APP/Contents/embedded.provisionprofile"
fi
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
FSKIT_APPEX="$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex"
HOST_APP_ICON="$DIST_APP/Contents/Resources/AppIcon.icns"
if [[ ! -f "$HOST_APP_ICON" ]]; then
  printf 'error: host AppIcon.icns is missing; cannot embed the FSKit volume icon\n' >&2
  exit 1
fi
mkdir -p "$FSKIT_APPEX/Contents/Resources" "$RUNTIME_AGENT_APP/Contents/Resources"
cp "$HOST_APP_ICON" "$FSKIT_APPEX/Contents/Resources/AppIcon.icns"
cp "$HOST_APP_ICON" "$FSKIT_APPEX/Contents/Resources/VolumeIcon.icns"
cp "$HOST_APP_ICON" "$RUNTIME_AGENT_APP/Contents/Resources/AppIcon.icns"
cp "$HOST_APP_ICON" "$RUNTIME_AGENT_APP/Contents/Resources/VolumeIcon.icns"
codesign --force --sign "$identity" --timestamp=none "$RUNTIME_AGENT_MACOS/supadrive-sync"
codesign --force --sign "$identity" --timestamp=none --entitlements "$RUNTIME_ENTITLEMENTS" "$RUNTIME_AGENT_MACOS/SupadriveFolder"
codesign --force --sign "$identity" --timestamp=none --entitlements "$RUNTIME_ENTITLEMENTS" "$RUNTIME_AGENT_APP"

codesign --force --sign "$identity" --timestamp=none "$DIST_APP"
codesign --verify --deep --strict --verbose=2 "$DIST_APP"

profile_plist=""
profile_devices=""
if [[ -f "$FSKIT_PROFILE" ]]; then
  profile_plist="$(mktemp -t supadrive-fskit-profile).plist"
  security cms -D -i "$FSKIT_PROFILE" > "$profile_plist"
  profile_devices="$(plutil -p "$profile_plist" | awk '/"ProvisionedDevices"/,/]/')"
fi

if [[ -n "$REQUIRED_DEVICES" ]]; then
  if [[ ! -f "$FSKIT_PROFILE" ]]; then
    printf 'error: FSKit extension has no embedded provisioning profile; cannot verify required devices: %s\n' "$REQUIRED_DEVICES" >&2
    exit 1
  fi
  IFS=',' read -ra required_device_list <<< "$REQUIRED_DEVICES"
  for required_device in "${required_device_list[@]}"; do
    required_device="$(printf '%s' "$required_device" | xargs)"
    [[ -z "$required_device" ]] && continue
    if ! grep -q "$required_device" "$profile_plist"; then
      printf 'error: FSKit extension provisioning profile does not include required device UDID: %s\n' "$required_device" >&2
      printf '%s\n' "$profile_devices" >&2
      exit 1
    fi
  done
fi

cat > "$DIST_ROOT/sample-config-macbook.json" <<'JSON'
{
  "runtimeBinaryPath": "/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder",
  "bucket": "YOUR_SHARED_BUCKET",
  "region": "YOUR_BUCKET_REGION",
  "endpointURL": null,
  "prefix": "",
  "profile": "supadrive-dev",
  "mountPath": "/Volumes/<filespace>",
  "deviceID": "supadrive-mac-a-validation",
  "workspace": "supadrive-validation",
  "controlKey": "_supadrive/control/supadrive-validation/namespace.json",
  "priorityKey": "_supadrive/control/supadrive-validation/priority.json",
  "namespacePath": "/Users/YOUR_MACBOOK_USER/Library/Application Support/Supadrive/Namespace.local.json",
  "ingestHelperPath": "/Applications/Supadrive.app/Contents/Helpers/supadrive-ingest-namespace",
  "validationNamespacePath": "/Users/YOUR_MACBOOK_USER/Library/Application Support/Supadrive/ValidationNamespace.local.json",
  "launchAction": null,
  "openSpotlightOnLaunch": false,
  "openSetupOnLaunch": false,
  "openHomeOnLaunch": true,
  "spotlightQuery": null,
  "openFirstSpotlightResultOnLaunch": false,
  "validateConfigOnLaunch": false
}
JSON

cat > "$DIST_ROOT/sample-config-macmini.json" <<'JSON'
{
  "runtimeBinaryPath": "/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder",
  "bucket": "YOUR_SHARED_BUCKET",
  "region": "YOUR_BUCKET_REGION",
  "endpointURL": null,
  "prefix": "",
  "profile": "supadrive-dev",
  "mountPath": "/Volumes/<filespace>",
  "deviceID": "supadrive-mac-b-validation",
  "workspace": "supadrive-validation",
  "controlKey": "_supadrive/control/supadrive-validation/namespace.json",
  "priorityKey": "_supadrive/control/supadrive-validation/priority.json",
  "namespacePath": "/Users/YOUR_MACMINI_USER/Library/Application Support/Supadrive/Namespace.local.json",
  "ingestHelperPath": "/Applications/Supadrive.app/Contents/Helpers/supadrive-ingest-namespace",
  "validationNamespacePath": "/Users/YOUR_MACMINI_USER/Library/Application Support/Supadrive/ValidationNamespace.local.json",
  "launchAction": null,
  "openSpotlightOnLaunch": false,
  "openSetupOnLaunch": false,
  "openHomeOnLaunch": true,
  "spotlightQuery": null,
  "openFirstSpotlightResultOnLaunch": false,
  "validateConfigOnLaunch": false
}
JSON

cat > "$DIST_ROOT/README_SUPADRIVE_INTERNAL_VALIDATION_INSTALL.md" <<'MARKDOWN'
# Supadrive Internal Validation Install

This folder is a portable internal validation install for testing Supadrive on physical Macs. It is not notarized and is not the final release installer. The app bundle is configured to use the hosted Supadrive API.

## Contents

- `Supadrive.app`
- `Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder`
- `Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-sync`
- `Supadrive.app/Contents/Helpers/supadrive-sync`
- `Supadrive.app/Contents/Helpers/supadrive-search`
- `Supadrive.app/Contents/Helpers/supadrive-ingest-namespace`
- `sample-config-macbook.json`
- `sample-config-macmini.json`

## Install On Each Mac

1. Copy `Supadrive.app` to `/Applications`.
2. Open `Supadrive.app`.
3. On Mac A, create or join a workspace, create a filespace, then invite the second Mac from Supadrive Home.
4. On Mac B, open Supadrive and join the same workspace/filespace.
5. Supadrive stores scoped workspace access in Keychain. `SupadriveConfig.json` remains secret-free.
6. Use Supadrive Home to connect the filespace. Supadrive refreshes the file list without opening files.
7. Supadrive connects the selected Space under Finder Locations automatically after the workspace, filespace, file list refresh, and Supadrive Folder access are ready.
8. If macOS asks for Supadrive Folder access, open System Settings -> General -> Login Items & Extensions -> File System Extensions and enable Supadrive. Return to Supadrive; it will finish connecting automatically.

The included sample JSON files are field references for support only. The preferred setup path is Supadrive Home: account, workspace, filespace, teammate or trusted-Mac invite. Each Mac receives its own device identity and hidden cache after joining.

Normal setup should use Supadrive Home. Storage-provider details stay hidden unless Custom Storage is enabled.

Keep only one Supadrive internal validation app with this bundle ID installed at a time. FSKit/PluginKit can keep using an older registered app extension if another build with the same bundle ID is still installed elsewhere.

## Physical Two-Mac Check

Mac A:

1. Open Supadrive and confirm the selected Space is connected under Finder Locations.
2. Copy or export a video into the connected Space.
3. Confirm the file remains at 0 visible allocation with Finder/Get Info or `stat`/`du`.
4. Leave Supadrive running so file updates can publish file availability.

Mac B:

1. Open Supadrive with its own device setup and the same shared workspace/filespace setup.
2. Confirm Supadrive Spotlight finds the new file before opening it.
3. Open the search result through the normal Supadrive path.
4. Open/seek the media file.
5. If an unavailable range is requested, confirm Mac B publishes a priority request and the retry succeeds after Mac A uploads that chunk.
6. Confirm Finder/Get Info, `stat`, and `du` still show 0 visible allocation.

## Target Mac Requirements

- macOS version with public FSKit support matching this validation build target.
- Supadrive must be enabled under File System Extensions in System Settings when macOS asks.
- This internal validation build is signed with an embedded provisioning profile for the Supadrive Folder permission component. Every physical Mac used for validation must be included in that provisioning profile, or System Settings may show Supadrive but refuse to enable it.
- The Mac mini should not need the Supadrive repo for normal app use.
- The Mac mini may still need internal-build trust handling because this is not notarized yet.
- Xcode should not be required just to run the packaged app only after the FSKit extension provisioning profile includes that Mac.

## If Supadrive Folder Cannot Be Enabled

The current internal validation package is not a notarized Developer ID release. If Supadrive Folder access cannot be enabled on a second Mac, the most common cause is that the Mac is not included in the package's allowed-Mac list. Save a Support Report first. If support asks for the provisioning profile check, run:

```sh
security cms -D -i /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex/Contents/embedded.provisionprofile | plutil -p - | grep -A20 ProvisionedDevices
```

The Mac mini must appear in `ProvisionedDevices`. Get the Mac mini provisioning UDID with:

```sh
system_profiler SPHardwareDataType | grep "Provisioning UDID"
```

Then add that Mac in the Apple Developer portal or Xcode Devices, regenerate the provisioning profile with `com.apple.developer.fskit.fsmodule`, rebuild this package, and copy the rebuilt `Supadrive.app` to the Mac mini. A future Developer ID/notarized package should remove this device-specific development-profile step.

To make packaging fail unless the Mac mini is present in the embedded FSKit profile:

```sh
SUPADRIVE_REQUIRED_PROVISIONED_DEVICES=00008132-001611210CD0401C scripts/package_supadrive_internal_validation_install.sh
```

## Notes

- The installer prepares `/Volumes/Supadrive`; each connected Space mounts independently beneath it and Finder displays the Space name.
- The Supadrive folder component is resolved from `Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app`.
- Bundled Supadrive components are resolved from `Supadrive.app/Contents/Helpers`.
- The app should not depend on `/Users/.../Programming/supadrive` or `.build/supadrive-runtime`.
- Do not use this folder as final release packaging; notarization and final installer work remain.
MARKDOWN

printf 'distPath=%s\n' "$DIST_ROOT"
printf 'appPath=%s\n' "$DIST_APP"
printf 'helpersPath=%s\n' "$HELPERS_DIR"
find "$HELPERS_DIR" -maxdepth 1 -type f -perm -111 -print | sort
find "$RUNTIME_AGENT_MACOS" -maxdepth 1 -type f -perm -111 -print | sort
codesign -dv "$DIST_APP" 2>&1 | sed -n 's/^/codesign: /p'
codesign -d --entitlements - "$RUNTIME_AGENT_APP" 2>&1 | sed -n 's/^/supadriveFolderComponentEntitlements: /p'
codesign -d --entitlements - "$RUNTIME_AGENT_MACOS/SupadriveFolder" 2>&1 | sed -n 's/^/supadriveFolderExecutableEntitlements: /p'
if [[ -n "$profile_devices" ]]; then
  printf 'fskitProvisionedDevices:\n'
  printf '%s\n' "$profile_devices"
fi
