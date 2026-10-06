#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
PKG_SCRIPT="$ROOT/scripts/package_supadrive_macos_release.sh"
FIRST_LAUNCH_SCRIPT="$ROOT/scripts/test_supadrive_packaged_first_launch_home.sh"

require_literal() {
  local literal="$1"
  local file="${2:-$HOST_SWIFT}"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing clean first-launch product marker in %s: %s\n' "$file" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'missing clean first-launch product marker in %s: %s\n' "$file" "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="${2:-$HOST_SWIFT}"
  if [ -d "$file" ]; then
    if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'clean first-launch product flow leaked rejected marker in %s: %s\n' "$file" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'clean first-launch product flow leaked rejected marker in %s: %s\n' "$file" "$literal" >&2
    return 1
  fi
}

require_literal 'storageMode: StorageMode.supadriveHosted.rawValue'
require_literal 'storageProvider: StorageProvider.amazonS3.rawValue'
require_literal 'mountPath: defaultMountPath'
require_literal 'openHomeOnLaunch: true'
require_literal 'openSetupOnLaunch: false'
require_literal 'startSupadriveOnLaunch: true'
require_literal 'accountServiceURL: accountServiceURL'
require_literal 'SupadriveAccountBackendClient.configuredBaseURLString'
require_literal 'ProcessInfo.processInfo.environment["SUPADRIVE_API_BASE_URL"]'
require_literal 'Bundle.main.object(forInfoDictionaryKey: "SupadriveAPIBaseURL")'
require_literal 'copy.mountPath = copy.productMountPath'
require_literal 'static func mountURL(forDisplayName displayName: String) -> URL {'
require_literal 'static var volumesRootURL: URL {'
require_literal 'URL(fileURLWithPath: "/Volumes", isDirectory: true)'
require_literal 'func performProductLaunchFlow()'
require_literal 'showAccount()'
require_literal 'autoConnectSupadriveIfReady(reason: "launch")'
require_literal 'SupadriveAccountBackendRuntime.ensureStarted(config: config)'
require_literal 'title: "Get started"'
require_literal 'firstRunSecondaryButtonLabel("Send code", icon: "paperplane")'
forbid_literal 'Create your Supadrive account on this Mac.'
require_literal 'Create your first filespace'
require_literal 'Create a filespace before connecting the Supadrive folder.'
require_literal 'var showAdvancedProductControls: Bool'
require_literal 'ProcessInfo.processInfo.environment["SUPADRIVE_SHOW_ADVANCED_SETTINGS"] == "1"'
require_literal 'SUPADRIVE_PACKAGED_API_BASE_URL' "$PKG_SCRIPT"
require_literal 'https://api.supadrive.app' "$PKG_SCRIPT"
require_literal 'SUPADRIVE_VALIDATE_FIRST_LAUNCH:-0' "$PKG_SCRIPT"
require_literal 'scripts/test_supadrive_packaged_first_launch_home.sh' "$PKG_SCRIPT"
require_literal 'supadrivePackagedFirstLaunchHome=ready' "$FIRST_LAUNCH_SCRIPT"

forbid_literal 'homeFallbackMountPath'
forbid_literal 'Use Best Available Folder'
forbid_literal 'openSetupOnLaunch: true'
forbid_literal 'mountPath: "~/Supadrive"'
forbid_literal 'mountPath: "$HOME/Supadrive"'
forbid_literal 'Text("Setup Section")'
forbid_literal 'Text("Next Action")'
forbid_literal 'Text("Diagnostics")'
forbid_literal 'Button("Start Supadrive")'
forbid_literal 'Button("Check & Start")'
forbid_literal 'Button("Paste Setup Code")'
forbid_literal 'Button("Import Setup File")'

printf 'supadriveCleanFirstLaunchProductFlow=home-account-filespace-volumes-supadrive\n'
