#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON_APP="$ROOT/apps/desktop/node_modules/electron/dist/Electron.app"
SUPADRIVE_ICON_COMPOSER="$ROOT/apps/desktop/resources/AppIcon.icon"
DEV_RUNTIME_DIR="$ROOT/.build/supadrive-desktop-dev"
DEV_APP="$DEV_RUNTIME_DIR/Supadrive Dev.app"
DEV_EXECUTABLE="$DEV_APP/Contents/MacOS/Electron"
VERSION_FILE="$DEV_RUNTIME_DIR/electron-version"
ICON_VERSION_FILE="$DEV_RUNTIME_DIR/icon-version"

if [[ ! -d "$ELECTRON_APP" ]]; then
  printf 'error: Electron runtime is missing: %s\n' "$ELECTRON_APP" >&2
  exit 1
fi

electron_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$ELECTRON_APP/Contents/Info.plist")"
installed_version=""
if [[ -f "$VERSION_FILE" ]]; then
  installed_version="$(<"$VERSION_FILE")"
fi
icon_version="$(shasum "$SUPADRIVE_ICON_COMPOSER/icon.json" "$SUPADRIVE_ICON_COMPOSER/Assets/supadrive-icon.png" | shasum | awk '{ print $1 }')"
installed_icon_version=""
if [[ -f "$ICON_VERSION_FILE" ]]; then
  installed_icon_version="$(<"$ICON_VERSION_FILE")"
fi

if [[ ! -x "$DEV_EXECUTABLE" || "$installed_version" != "$electron_version" || "$installed_icon_version" != "$icon_version" ]]; then
  runtime_temp_dir="$(mktemp -d "$ROOT/.build/supadrive-desktop-dev.XXXXXX")"
  trap 'rm -rf "$runtime_temp_dir"' EXIT
  runtime_temp_app="$runtime_temp_dir/Supadrive Dev.app"

  /usr/bin/ditto "$ELECTRON_APP" "$runtime_temp_app"
  /usr/libexec/PlistBuddy -c 'Set :CFBundleDisplayName Supadrive Dev' "$runtime_temp_app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier com.jaehyeongpark.supadrive.dev' "$runtime_temp_app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c 'Set :CFBundleName Supadrive Dev' "$runtime_temp_app/Contents/Info.plist"
  /usr/bin/xcrun actool "$SUPADRIVE_ICON_COMPOSER" --compile "$runtime_temp_app/Contents/Resources" --output-format human-readable-text --notices --warnings --app-icon AppIcon --enable-on-demand-resources NO --development-region en --target-device mac --minimum-deployment-target 26.0 --platform macosx --output-partial-info-plist "$runtime_temp_dir/AppIcon.plist" >/dev/null
  /usr/libexec/PlistBuddy -c 'Delete :CFBundleIconFile' "$runtime_temp_app/Contents/Info.plist" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c 'Add :CFBundleIconFile string AppIcon' "$runtime_temp_app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c 'Delete :CFBundleIconName' "$runtime_temp_app/Contents/Info.plist" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c 'Add :CFBundleIconName string AppIcon' "$runtime_temp_app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c 'Delete :CFBundleIcons' "$runtime_temp_app/Contents/Info.plist" >/dev/null 2>&1 || true
  /usr/bin/codesign --force --deep --sign - "$runtime_temp_app"

  /bin/mkdir -p "$DEV_RUNTIME_DIR"
  /bin/rm -rf "$DEV_APP"
  /bin/mv "$runtime_temp_app" "$DEV_APP"
  printf '%s\n' "$electron_version" > "$VERSION_FILE"
  printf '%s\n' "$icon_version" > "$ICON_VERSION_FILE"
fi

exec env ELECTRON_EXEC_PATH="$DEV_EXECUTABLE" pnpm --filter supadrive-desktop exec electron-vite dev "$@"
