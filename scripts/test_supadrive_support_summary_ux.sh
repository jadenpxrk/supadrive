#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing support summary UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'support summary leaked prototype wording: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal '@objc private func copySupportSummary()'
require_literal 'func requestCopySupportSummary()'
require_literal 'Button("Copy Support Summary")'
require_literal 'lastMessage = "Support report copied and saved to \(url.path)"'
require_literal 'lastMessage = "Support report failed: \(error.localizedDescription)"'
require_literal 'statusRow("File updates", controller.status.syncWatcherAlive ? "Running" : "Stopped")'
require_literal 'statusRow("Supadrive file list", workspaceListingSummary)'
require_literal 'statusRow("Local storage used", controller.status.displayCacheLocation)'
require_literal 'statusRow("Pending uploads", controller.status.displayPendingUploads)'
require_literal 'statusRow("Playback requests", controller.status.displayPlaybackPriority)'
require_literal 'statusRow("Supadrive folder readiness", supadriveServiceSummary)'
require_literal 'statusRow("This Mac", currentMacDisplayName)'
require_literal 'statusRow("This Mac access", workspaceSetupSummary)'
require_literal 'statusRow("Workspace", workspaceIdentitySummary)'
require_literal 'SupadriveSupportSummary.make('
require_literal 'enum SupadriveSupportSummary'
require_literal 'Supadrive Support Summary'
require_literal 'secretValuesIncluded=no'
require_literal 'credentialsIncluded=no'
require_literal 'setupLinkIncluded=no'
require_literal '[Likely Blocker]'
require_literal 'category='
require_literal 'nextStep='
require_literal '[Current State]'
require_literal 'packageReady='
require_literal 'supadrivePermissionDiscovered='
require_literal 'supadrivePermissionEnabled='
require_literal 'workspaceUpdates='
forbid_literal 'metadataSync='
forbid_literal 'lastMessage = "Diagnostics copied and saved to \(url.path)"'
forbid_literal 'lastMessage = "Diagnostics export failed: \(error.localizedDescription)"'
forbid_literal 'statusRow("Workspace update process", controller.status.syncWatcherPID)'
forbid_literal 'statusRow("Supadrive listing file", controller.status.namespacePath)'
forbid_literal 'statusRow("Workspace listing file", controller.status.namespacePath)'
forbid_literal 'statusRow("Workspace listing", workspaceListingSummary)'
forbid_literal 'statusRow("Workspace contents", workspaceListingSummary)'
forbid_literal 'statusRow("Hidden cache", controller.status.cacheRoot)'
forbid_literal 'statusRow("Hidden cache", controller.status.displayCacheLocation)'
forbid_literal 'statusRow("Local cache", controller.status.displayCacheLocation)'
forbid_literal 'statusRow("Upload queue", controller.status.writeManifestPath)'
forbid_literal 'statusRow("Playback priority queue", controller.status.priorityRequestsDir)'
forbid_literal 'statusRow("Playback priority", controller.status.displayPlaybackPriority)'
forbid_literal 'statusRow("Write queue", controller.status.writeManifestPath)'
forbid_literal 'statusRow("Priority queue", controller.status.priorityRequestsDir)'
forbid_literal 'statusRow("Supadrive helper", controller.config.engineDisplayPath)'
forbid_literal 'statusRow("Supadrive service", controller.config.engineDisplayPath)'
forbid_literal 'statusRow("Supadrive service", supadriveServiceSummary)'
forbid_literal 'statusRow("Supadrive folder helper", supadriveServiceSummary)'
forbid_literal 'statusRow("This Mac setup", controller.config.deviceID)'
forbid_literal 'statusRow("Workspace setup", workspaceSetupSummary)'
forbid_literal 'statusRow("Supadrive Space reference", workspaceIdentitySummary)'
forbid_literal 'statusRow("Workspace identity", workspaceIdentitySummary)'
forbid_literal 'statusRow("Tenant ID", controller.config.tenantIDValue)'
forbid_literal 'statusRow("Workspace ID", controller.config.workspaceIDValue)'
require_literal '[Rules]'
require_literal 'doNotKeepFlippingSupadriveFolderSwitch=yes'
forbid_literal 'doNotKeepFlippingFSKitSwitch=yes'
require_literal 'ifSwitchFlipsOff=copy this summary and install a fixed package if packageReady=no'
require_literal 'setupShouldAvoidManualBucketTyping=yes'
require_literal 'visibleAllocationTarget=0 bytes on disk'
if /usr/bin/grep -RFq --include='*.swift' -- 'menu.addItem(menuItem("Copy Support Summary", #selector(copySupportSummary)))' "$HOST_SWIFT"; then
  printf 'Copy Support Summary should live in Help & Support, not the top-level tray menu\n' >&2
  exit 1
fi

printf 'supadriveSupportSummaryUX=ready\n'
