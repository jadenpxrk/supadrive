#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing expected Supadrive Folder busy UX wiring: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'Supadrive could not disconnect because a file is open in another app.'
require_literal 'SupadriveOpenFileDiagnostics.summary(mountPath: mountPath)'
require_literal '/usr/sbin/lsof'
require_literal 'private var shouldShowBusyStopRecovery: Bool'
require_literal 'private var busyStopRecoveryView: some View'
require_literal 'Close apps using Supadrive files'
require_literal 'Button("Try Again")'
require_literal 'controller.requestStopSupadrive()'
require_literal 'Button("Open Supadrive Folder")'
require_literal 'controller.requestOpenSupadriveFolder()'
require_literal 'Button("Refresh Status")'
require_literal 'controller.refreshStatus()'

printf 'supadriveStopBusyUX=ready\n'
