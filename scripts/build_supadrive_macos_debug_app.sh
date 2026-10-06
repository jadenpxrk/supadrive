#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DERIVED_DATA="${SUPADRIVE_MACOS_DEBUG_DERIVED_DATA:-/private/tmp/supadrive-macos-debug-derived}"
CONFIGURATION="${SUPADRIVE_MACOS_DEBUG_CONFIGURATION:-Debug}"
CODE_SIGNING_ALLOWED="${CODE_SIGNING_ALLOWED:-NO}"
RUNTIME_OUT="${SUPADRIVE_RUNTIME_BUILD_DIR:-"$ROOT/.build/supadrive-runtime"}"
SIGN_DEBUG_APP="${SUPADRIVE_SIGN_DEBUG_APP:-1}"
SIGN_IDENTITY="${SUPADRIVE_DEBUG_CODESIGN_IDENTITY:--}"

cd "$ROOT"

scripts/build_fskit_runtime_binaries.sh

xcodebuild \
  -project apps/macos/App/SupadriveFSKitRuntimeProbe.xcodeproj \
  -scheme Supadrive \
  -configuration "$CONFIGURATION" \
  -derivedDataPath "$DERIVED_DATA" \
  CODE_SIGNING_ALLOWED="$CODE_SIGNING_ALLOWED" \
  build

APP_PATH="$DERIVED_DATA/Build/Products/$CONFIGURATION/Supadrive.app"
HELPERS_DIR="$APP_PATH/Contents/Helpers"
FILESYSTEM_HELPER_APP="$HELPERS_DIR/SupadriveFilesystemHelper.app"
FILESYSTEM_HELPER_MACOS="$FILESYSTEM_HELPER_APP/Contents/MacOS"

rm -rf "$HELPERS_DIR"
mkdir -p "$HELPERS_DIR" "$FILESYSTEM_HELPER_MACOS"

for helper in \
  supadrive-sync \
  supadrive-search \
  supadrive-ingest-namespace \
  supadrive-account
do
  cp "$RUNTIME_OUT/$helper" "$HELPERS_DIR/$helper"
  chmod 0755 "$HELPERS_DIR/$helper"
done

cp "$RUNTIME_OUT/SupadriveFolder" "$FILESYSTEM_HELPER_MACOS/SupadriveFolder"
cp "$RUNTIME_OUT/supadrive-sync" "$FILESYSTEM_HELPER_MACOS/supadrive-sync"
chmod 0755 "$FILESYSTEM_HELPER_MACOS/SupadriveFolder" "$FILESYSTEM_HELPER_MACOS/supadrive-sync"

cat > "$FILESYSTEM_HELPER_APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>SupadriveFolder</string>
	<key>CFBundleIdentifier</key>
	<string>com.jaehyeongpark.supadrive.filesystem</string>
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

if [[ "$SIGN_DEBUG_APP" != "0" ]]; then
  for helper_path in "$HELPERS_DIR"/* "$FILESYSTEM_HELPER_MACOS"/*; do
    if [[ -f "$helper_path" ]]; then
      codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$helper_path"
    fi
  done
  codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$FILESYSTEM_HELPER_APP"
  codesign --force --deep --sign "$SIGN_IDENTITY" --timestamp=none "$APP_PATH"
fi

printf 'supadriveMacAppBuild=ready\n'
printf 'appPath=%s\n' "$APP_PATH"
printf 'helpersPath=%s\n' "$HELPERS_DIR"
