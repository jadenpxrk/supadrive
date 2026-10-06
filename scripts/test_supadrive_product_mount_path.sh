#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
RUNTIME_GO="$ROOT/runtime/cmd/supadrive-folder/main.go"
RUNTIME_FSKIT="$ROOT/runtime/cmd/supadrive-folder/fskit_mount.go"
DESKTOP_BACKEND="$ROOT/apps/desktop/src/main/macos-folder-backend.ts"
PKG_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_pkg.sh"
POSTINSTALL="$ROOT/scripts/install_supadrive_mountpoint.sh"
PREINSTALL="$ROOT/scripts/preinstall_supadrive_quit.sh"
MOUNTPOINT_KEEPER="$ROOT/scripts/supadrive_mountpoint_keeper.sh"
MOUNTPOINT_PLIST="$ROOT/scripts/com.jaehyeongpark.supadrive.mountpoint.plist"
INTERNAL_INSTALL="$ROOT/scripts/package_supadrive_internal_validation_install_app.sh"
COLLECTOR="$ROOT/scripts/collect_supadrive_product_validation.sh"

require_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing product mount path marker in %s: %s\n' "$file" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'missing product mount path marker in %s: %s\n' "$file" "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'forbidden product mount path marker in %s: %s\n' "$file" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'forbidden product mount path marker in %s: %s\n' "$file" "$literal" >&2
    return 1
  fi
}

require_literal 'static func mountURL(forDisplayName displayName: String) -> URL {' "$HOST_SWIFT"
require_literal 'var productMountPath: String {' "$HOST_SWIFT"
require_literal 'copy.mountPath = copy.productMountPath' "$HOST_SWIFT"
require_literal 'defaultMountRoot   = "/Volumes"' "$RUNTIME_GO"
require_literal 'func productMountPath(displayName string) string {' "$RUNTIME_FSKIT"
require_literal 'return path.Join(defaultMountRoot, defaultSupportName, name)' "$RUNTIME_FSKIT"
require_literal 'export const productMountPath' "$DESKTOP_BACKEND"
require_literal 'return posix.join(MACOS_SUPADRIVE_MOUNT_ROOT, "Supadrive", mountName)' "$DESKTOP_BACKEND"
require_literal 'MOUNT_PATH="${SUPADRIVE_INSTALL_MOUNT_PATH:-$VOLUMES_ROOT/Supadrive}"' "$POSTINSTALL"
require_literal 'VOLUMES_ROOT="${SUPADRIVE_INSTALL_VOLUMES_ROOT:-/Volumes}"' "$POSTINSTALL"
require_literal 'APP_PATH="${SUPADRIVE_INSTALL_APP_PATH:-/Applications/Supadrive.app}"' "$POSTINSTALL"
require_literal 'OPEN_APP="${SUPADRIVE_INSTALL_OPEN_APP:-1}"' "$POSTINSTALL"
require_literal 'opened $APP_PATH for $console_user after install' "$POSTINSTALL"
require_literal 'launchctl bootstrap system "$MOUNTPOINT_SERVICE_PLIST"' "$POSTINSTALL"
require_literal 'MOUNT_PATH="${SUPADRIVE_MOUNTPOINT_KEEPER_PATH:-/Volumes/Supadrive}"' "$MOUNTPOINT_KEEPER"
require_literal '/Library/PrivilegedHelperTools/SupadriveMountpointKeeper' "$MOUNTPOINT_PLIST"
require_literal 'points the app at the hosted' "$PKG_SCRIPT"
forbid_literal '/usr/bin/osascript' "$DESKTOP_BACKEND"
forbid_literal 'with administrator privileges' "$DESKTOP_BACKEND"
forbid_literal '/usr/bin/osascript' "$RUNTIME_GO"
forbid_literal '/usr/bin/osascript' "$PREINSTALL"
forbid_literal '/usr/bin/osascript' "$POSTINSTALL"
forbid_literal '/usr/bin/osascript' "$MOUNTPOINT_KEEPER"
forbid_literal 'use ~/Supadrive' "$HOST_SWIFT"
forbid_literal 'use ~/Supadrive' "$PKG_SCRIPT"
forbid_literal 'may still use `~/Supadrive`' "$INTERNAL_INSTALL"
forbid_literal '$HOME/Supadrive' "$COLLECTOR"
forbid_literal 'homeMountURL' "$HOST_SWIFT"
forbid_literal 'isDefaultHomeMountPath' "$HOST_SWIFT"
forbid_literal 'Use Best Available Folder' "$HOST_SWIFT"
forbid_literal 'Supadrive Folder Path' "$HOST_SWIFT"
forbid_literal 'homeFallbackMountPath' "$HOST_SWIFT"
forbid_literal 'temporary developer diagnostics' "$HOST_SWIFT"
forbid_literal 'Use another path' "$HOST_SWIFT"
printf 'supadriveProductMountRoot=/Volumes/Supadrive\n'
