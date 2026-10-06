#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_PATH="${SUPADRIVE_TEST_APP_PATH:-$ROOT/dist/SupadriveMacRelease/App/Supadrive.app}"
APP_EXEC="$APP_PATH/Contents/MacOS/Supadrive"
APP_APPEX="$APP_PATH/Contents/Extensions/SupadriveFilesystem.appex"
APP_SUPPORT="$(mktemp -d /tmp/supadrive-first-launch-support.XXXXXX)"
CONFIG_PATH="$APP_SUPPORT/SupadriveConfig.json"
WINDOW_CHECK_SWIFT="$APP_SUPPORT/check-supadrive-window.swift"
LIVE_CONFIG="$HOME/Library/Application Support/Supadrive/SupadriveConfig.json"
LIVE_CONFIG_HASH_BEFORE=""

cleanup() {
  /bin/launchctl unsetenv SUPADRIVE_APP_CONFIG >/dev/null 2>&1 || true
  /bin/launchctl unsetenv SUPADRIVE_APP_SUPPORT >/dev/null 2>&1 || true
  if [[ -n "${APP_EXEC:-}" ]]; then
    /usr/bin/pkill -f "$APP_EXEC" >/dev/null 2>&1 || true
  fi
  if [[ "$APP_PATH" != /Applications/* && -e "$APP_APPEX" ]]; then
    /usr/bin/pluginkit -r "$APP_APPEX" >/dev/null 2>&1 || true
  fi
  /bin/rm -rf "$APP_SUPPORT"
}
trap cleanup EXIT

if [[ ! -x "$APP_EXEC" ]]; then
  printf 'error: packaged Supadrive app executable is missing: %s\n' "$APP_EXEC" >&2
  exit 1
fi

if [[ -f "$LIVE_CONFIG" ]]; then
  LIVE_CONFIG_HASH_BEFORE="$(/usr/bin/shasum -a 256 "$LIVE_CONFIG" | /usr/bin/awk '{print $1}')"
fi

/bin/cat > "$CONFIG_PATH" <<JSON
{
  "storageMode": "supadrive-hosted",
  "storageProvider": "amazon-s3",
  "runtimeBinaryPath": "$APP_PATH/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder",
  "mountPath": "/Volumes/<filespace>",
  "deviceID": "supadrive-packaged-first-launch-home",
  "workspace": "Workspace",
  "bucket": "",
  "region": "",
  "credentialMode": "access-keys",
  "controlKey": "_supadrive/control/first-launch-home/namespace.json",
  "priorityKey": "_supadrive/control/first-launch-home/priority.json",
  "namespacePath": "$APP_SUPPORT/Namespace.local.json",
  "openSpotlightOnLaunch": false,
  "openSetupOnLaunch": false,
  "openHomeOnLaunch": true,
  "openFirstSpotlightResultOnLaunch": false,
  "validateConfigOnLaunch": false,
  "openAtLogin": false,
  "startSupadriveOnLaunch": true,
  "accountServiceURL": "http://127.0.0.1:38283"
}
JSON

/bin/cat > "$WINDOW_CHECK_SWIFT" <<'SWIFT'
import CoreGraphics
import Foundation

let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for window in windows {
    let owner = window[kCGWindowOwnerName as String] as? String ?? ""
    let name = window[kCGWindowName as String] as? String ?? ""
    guard owner == "Supadrive", name == "Supadrive" else { continue }
    let bounds = window[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = bounds["Width"] as? Int ?? 0
    let height = bounds["Height"] as? Int ?? 0
    if width >= 900 && height >= 560 {
        print("supadriveHomeWindow=ready owner=\(owner) name=\(name) width=\(width) height=\(height)")
        exit(0)
    }
}
print("supadriveHomeWindow=missing")
exit(2)
SWIFT

/usr/bin/pkill -f "$APP_EXEC" >/dev/null 2>&1 || true
/bin/launchctl setenv SUPADRIVE_APP_CONFIG "$CONFIG_PATH"
/bin/launchctl setenv SUPADRIVE_APP_SUPPORT "$APP_SUPPORT"
/usr/bin/open -n "$APP_PATH"

window_result=""
for _ in {1..30}; do
  set +e
  window_result="$(/usr/bin/swift "$WINDOW_CHECK_SWIFT" 2>&1)"
  status=$?
  set -e
  if [[ "$status" == "0" ]]; then
    break
  fi
  /bin/sleep 0.5
done

printf '%s\n' "$window_result"
if [[ "$window_result" != supadriveHomeWindow=ready* ]]; then
  printf 'error: packaged Supadrive.app did not present Supadrive Home on first launch\n' >&2
  printf '--- isolated MenuApp.log ---\n' >&2
  /usr/bin/tail -80 "$APP_SUPPORT/MenuApp.log" >&2 2>/dev/null || true
  exit 1
fi

if [[ -f "$LIVE_CONFIG" && -n "$LIVE_CONFIG_HASH_BEFORE" ]]; then
  live_config_hash_after="$(/usr/bin/shasum -a 256 "$LIVE_CONFIG" | /usr/bin/awk '{print $1}')"
  if [[ "$live_config_hash_after" != "$LIVE_CONFIG_HASH_BEFORE" ]]; then
    printf 'error: packaged first-launch test modified live Supadrive config: %s\n' "$LIVE_CONFIG" >&2
    exit 1
  fi
fi

if [[ ! -f "$APP_SUPPORT/SupadriveConfig.json" ]]; then
  printf 'error: isolated Supadrive support config was not persisted\n' >&2
  exit 1
fi

printf 'supadrivePackagedFirstLaunchHome=ready\n'
