#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_PLIST="$ROOT/apps/macos/App/HostInfo.plist"
FSKIT_PLIST="$ROOT/apps/macos/App/Info.plist"
PROJECT="$ROOT/apps/macos/App/SupadriveFSKitRuntimeProbe.xcodeproj/project.pbxproj"
PACKAGE_APP_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_release_app.sh"
DESKTOP_ICON_PNG="$ROOT/apps/desktop/resources/icon.png"
DESKTOP_ICON_ICNS="$ROOT/apps/desktop/resources/icon.icns"
TRAY_ICON_PNG="$ROOT/apps/desktop/resources/tray-template.png"
TRAY_ICON_PNG_2X="$ROOT/apps/desktop/resources/tray-template@2x.png"
ICON_COMPOSER="$ROOT/apps/desktop/resources/AppIcon.icon"
ICON_COMPOSER_MANIFEST="$ICON_COMPOSER/icon.json"
ICON_COMPOSER_SOURCE="$ICON_COMPOSER/Assets/supadrive-icon.png"

plist_value() {
  local plist="$1"
  local key="$2"
  /usr/libexec/PlistBuddy -c "Print:$key" "$plist" 2>/dev/null
}

require_value() {
  local plist="$1"
  local key="$2"
  local expected="$3"
  local actual
  actual="$(plist_value "$plist" "$key")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'error: %s %s expected %s, got %s\n' "$plist" "$key" "$expected" "${actual:-<empty>}" >&2
    exit 1
  fi
}

for required_file in "$HOST_PLIST" "$FSKIT_PLIST" "$PROJECT" "$PACKAGE_APP_SCRIPT" "$DESKTOP_ICON_PNG" "$DESKTOP_ICON_ICNS" "$TRAY_ICON_PNG" "$TRAY_ICON_PNG_2X" "$ICON_COMPOSER_MANIFEST" "$ICON_COMPOSER_SOURCE"; do
  if [[ ! -f "$required_file" ]]; then
    printf 'error: missing app metadata file: %s\n' "$required_file" >&2
    exit 1
  fi
done

tray_width="$(/usr/bin/sips -g pixelWidth "$TRAY_ICON_PNG" 2>/dev/null | /usr/bin/awk '/pixelWidth/{print $2}')"
tray_height="$(/usr/bin/sips -g pixelHeight "$TRAY_ICON_PNG" 2>/dev/null | /usr/bin/awk '/pixelHeight/{print $2}')"
tray_dpi="$(/usr/bin/sips -g dpiWidth "$TRAY_ICON_PNG" 2>/dev/null | /usr/bin/awk '/dpiWidth/{print $2}')"
if [[ "$tray_width" != "16" || "$tray_height" != "16" ]]; then
  printf 'error: tray icon must be 16x16, got %sx%s\n' "${tray_width:-<empty>}" "${tray_height:-<empty>}" >&2
  exit 1
fi
if [[ "${tray_dpi%%.*}" != "72" ]]; then
  printf 'error: tray icon must be 72dpi, got %s\n' "${tray_dpi:-<empty>}" >&2
  exit 1
fi

tray_2x_width="$(/usr/bin/sips -g pixelWidth "$TRAY_ICON_PNG_2X" 2>/dev/null | /usr/bin/awk '/pixelWidth/{print $2}')"
tray_2x_height="$(/usr/bin/sips -g pixelHeight "$TRAY_ICON_PNG_2X" 2>/dev/null | /usr/bin/awk '/pixelHeight/{print $2}')"
tray_2x_dpi="$(/usr/bin/sips -g dpiWidth "$TRAY_ICON_PNG_2X" 2>/dev/null | /usr/bin/awk '/dpiWidth/{print $2}')"
if [[ "$tray_2x_width" != "32" || "$tray_2x_height" != "32" ]]; then
  printf 'error: retina tray icon must be 32x32, got %sx%s\n' "${tray_2x_width:-<empty>}" "${tray_2x_height:-<empty>}" >&2
  exit 1
fi
if [[ "${tray_2x_dpi%%.*}" != "144" ]]; then
  printf 'error: retina tray icon must be 144dpi, got %s\n' "${tray_2x_dpi:-<empty>}" >&2
  exit 1
fi

icon_width="$(/usr/bin/sips -g pixelWidth "$DESKTOP_ICON_PNG" 2>/dev/null | /usr/bin/awk '/pixelWidth/{print $2}')"
icon_height="$(/usr/bin/sips -g pixelHeight "$DESKTOP_ICON_PNG" 2>/dev/null | /usr/bin/awk '/pixelHeight/{print $2}')"
if [[ "$icon_width" != "1024" || "$icon_height" != "1024" ]]; then
  printf 'error: desktop app icon source must be 1024x1024, got %sx%s\n' "${icon_width:-<empty>}" "${icon_height:-<empty>}" >&2
  exit 1
fi

iconset_dir="$(/usr/bin/mktemp -d)"
trap 'rm -rf "$iconset_dir"' EXIT
if ! /usr/bin/iconutil -c iconset -o "$iconset_dir/icon.iconset" "$DESKTOP_ICON_ICNS" >/dev/null 2>&1; then
  printf 'error: desktop app icon.icns must extract to an iconset\n' >&2
  exit 1
fi
for icon_size in \
  icon_16x16.png \
  icon_16x16@2x.png \
  icon_32x32.png \
  icon_32x32@2x.png \
  icon_128x128.png \
  icon_128x128@2x.png \
  icon_256x256.png \
  icon_256x256@2x.png \
  icon_512x512.png \
  icon_512x512@2x.png
do
  if [[ ! -f "$iconset_dir/icon.iconset/$icon_size" ]]; then
    printf 'error: desktop app icon.icns missing %s\n' "$icon_size" >&2
    exit 1
  fi
done

/bin/mkdir -p "$iconset_dir/AppIconResources"
/usr/bin/xcrun actool "$ICON_COMPOSER" --compile "$iconset_dir/AppIconResources" --output-format human-readable-text --notices --warnings --app-icon AppIcon --enable-on-demand-resources NO --development-region en --target-device mac --minimum-deployment-target 26.0 --platform macosx --output-partial-info-plist "$iconset_dir/AppIcon.plist" >/dev/null
[[ -f "$iconset_dir/AppIconResources/AppIcon.icns" ]] || { printf 'error: AppIcon.icon did not produce AppIcon.icns\n' >&2; exit 1; }
[[ -f "$iconset_dir/AppIconResources/Assets.car" ]] || { printf 'error: AppIcon.icon did not produce Assets.car\n' >&2; exit 1; }
require_value "$iconset_dir/AppIcon.plist" CFBundleIconFile AppIcon
require_value "$iconset_dir/AppIcon.plist" CFBundleIconName AppIcon

require_value "$HOST_PLIST" CFBundleDisplayName Supadrive
require_value "$HOST_PLIST" CFBundleName Supadrive
require_value "$HOST_PLIST" CFBundleIdentifier com.jaehyeongpark.supadrive
require_value "$HOST_PLIST" CFBundleIconFile AppIcon
require_value "$HOST_PLIST" CFBundleIconName AppIcon
require_value "$FSKIT_PLIST" CFBundleDisplayName "Supadrive Folder"
require_value "$FSKIT_PLIST" CFBundleName "Supadrive Folder"
require_value "$FSKIT_PLIST" CFBundleIconFile AppIcon
require_value "$FSKIT_PLIST" CFBundleIconName AppIcon
require_value "$FSKIT_PLIST" CFBundleIdentifier com.jaehyeongpark.supadrive.filesystem
require_value "$FSKIT_PLIST" EXAppExtensionAttributes:EXExtensionPointIdentifier com.apple.fskit.fsmodule
require_value "$FSKIT_PLIST" EXAppExtensionAttributes:FSShortName supadrive

combined="$(
  {
    /usr/bin/plutil -p "$HOST_PLIST"
    /usr/bin/plutil -p "$FSKIT_PLIST"
    /usr/bin/grep -E 'PRODUCT_BUNDLE_IDENTIFIER|runtime-probe|RuntimeProbe|proof|SupadriveFSKitRuntimeProbe' "$PROJECT" || true
  } 2>/dev/null
)"

if /usr/bin/grep -Eiq 'runtime-probe|runtimeprobe|proof|SupadriveFSKitRuntimeProbe' <<<"$combined"; then
  printf 'error: product app metadata still contains proof/probe identifiers\n' >&2
  printf '%s\n' "$combined" | /usr/bin/sed -n '1,120p' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq 'AppIcon.icon in Resources' "$PROJECT"; then
  printf 'error: Supadrive app icon is not copied by the app resource build phase\n' >&2
  exit 1
fi

if ! /usr/bin/grep -B20 'name = SupadriveFilesystem;' "$PROJECT" | /usr/bin/grep -Fq 'Resources'; then
  printf 'error: SupadriveFilesystem must copy AppIcon into the FSKit appex\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq 'VolumeIcon.icns' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'APPEX/Contents/Resources/VolumeIcon.icns' "$PACKAGE_APP_SCRIPT"; then
  printf 'error: release package must embed VolumeIcon.icns in the FSKit appex\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq 'ELECTRON_APP="$ROOT/apps/desktop/node_modules/electron/dist/Electron.app"' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'ditto "$DESKTOP_OUT" "$APP_STAGE/out"' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'xcrun actool "$ICON_COMPOSER" --compile "$DIST_APP/Contents/Resources"' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'tray-template@2x.png' "$PACKAGE_APP_SCRIPT" ||
   /usr/bin/grep -Fq 'ditto "$EXPORTED_APP" "$DIST_APP"' "$PACKAGE_APP_SCRIPT"; then
  printf 'error: release package must install the Electron desktop app, not the Swift host app\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq 'SQUIRREL_SHIPIT="$SQUIRREL_FRAMEWORK/Versions/A/Resources/ShipIt"' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'sign_runtime "$SQUIRREL_SHIPIT"' "$PACKAGE_APP_SCRIPT" ||
   ! /usr/bin/grep -Fq 'sign_runtime "$SQUIRREL_FRAMEWORK"' "$PACKAGE_APP_SCRIPT"; then
  printf 'error: release package must sign Squirrel ShipIt and its containing framework\n' >&2
  exit 1
fi

printf 'supadriveBundleMetadata=ready\n'
