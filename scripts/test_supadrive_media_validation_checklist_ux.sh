#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing media test steps UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal '@objc private func copyMediaValidationChecklist()'
require_literal 'func requestCopyMediaValidationChecklist()'
require_literal 'Button("Copy Playback Steps")'
require_literal 'enum SupadriveMediaValidationChecklist'
require_literal 'Supadrive Playback Check Steps'
require_literal 'workspaceListingOnly=yes'
require_literal 'contentFetchesDuringChecklist=0'
require_literal '[Selected Target]'
require_literal 'selectionStatus='
require_literal 'targetOpenPath='
require_literal '[Before Opening Media]'
require_literal 'Save Supadrive Support Report'
require_literal '0 bytes on disk'
require_literal '[Open And Seek]'
require_literal 'appMatrix=Quick Look, QuickTime Player, VLC, IINA, and one editing/import app when available'
require_literal 'seekNearEnd='
require_literal '[After Playback Check]'
require_literal 'Save Supadrive Playback Report'
require_literal '[Pass Criteria]'
require_literal 'nativeMediaOpen=yes'
require_literal 'seekBeginningMiddleEnd=yes'
require_literal 'backendReads=sparse byte ranges only'
require_literal 'fullObjectFetch=no'
require_literal 'hiddenCacheAccountedSeparately=yes'
if /usr/bin/grep -RFq --include='*.swift' -- 'menuItem("Copy Media Validation Checklist", #selector(copyMediaValidationChecklist))' "$HOST_SWIFT"; then
  printf 'Media test steps should live in Help & Support, not the top-level tray menu\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Media Checklist")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Media Test Steps")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Supadrive Media Test Steps' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- '[After Media Test]' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Playback Check Steps")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Save Supadrive Health Report' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Save Supadrive Streaming Check' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Export Supadrive Health Report' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Export Supadrive Streaming Report' "$HOST_SWIFT"; then
  printf 'Media validation UI should use product support labels\n' >&2
  exit 1
fi

printf 'supadriveMediaValidationChecklistUX=ready\n'
