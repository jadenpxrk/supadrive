#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing expected Support/Playback report app wiring: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'func requestExportProductCheck()'
require_literal 'func requestExportStreamingCheck()'
require_literal 'Button("Save Support Report")'
require_literal 'Button("Save Playback Report")'
require_literal 'enum SupadriveProductCheckReport'
require_literal 'Supadrive Support Report'
require_literal 'Supadrive Playback Report'
require_literal 'streamingTarget='
require_literal 'streamingTargetReason='
require_literal 'largest-media-like-file'
require_literal 'largest-file'
require_literal 'private static func streamingCheckTarget(from rows: [SupadriveSearchResult]) -> SupadriveSearchResult?'
require_literal 'private static func isLikelyMedia(_ result: SupadriveSearchResult) -> Bool'
require_literal 'Support Report reads the Supadrive file list only'
require_literal 'contentReadPerformed=\(rangeProbe.performed ? "yes" : "no")'
require_literal 'rangeReadPerformed=\(rangeProbe.performed ? "yes" : "no")'
require_literal '[Supadrive Folder]'
require_literal '[Playback Report]'
require_literal 'streamingCheck=not-run'
require_literal 'requestedOffsets='
require_literal 'contentStoredByReport=no'
require_literal 'read[\(index)].offset='
require_literal 'streamingReadVerdict='
require_literal 'secretValuesIncluded=no'
require_literal '[Readiness]'
require_literal 'setupReady='
require_literal 'packageReady='
require_literal 'preflightReady='
require_literal 'filesystemReady='
require_literal 'mountedReady='
require_literal 'syncReady='
require_literal 'searchReady='
require_literal 'visibleAllocationReady='
require_literal 'streamingReady='
require_literal 'normalInstallReady='
require_literal 'nextAction='
require_literal 'private static func setupReady(_ config: SupadriveAppConfig) -> Bool'
require_literal '[Metadata Search]'
require_literal 'searchContentFetches=0'
require_literal 'searchUsesLocalMetadataOnly=yes'
require_literal '[Visible Allocation]'
require_literal 'visibleAllocationVerdict='
require_literal '[Recent Backend Range Summary]'
require_literal 'rangeResponseCount='
require_literal 'totalBackendBytesFromRecentLogs='
require_literal 'largestBackendRangeFromRecentLogs='
require_literal 'fullObjectFetchVerdict=\(includeStreamingCheck ? backendFullObjectVerdict'
require_literal 'not-tested-by-support-report'
if /usr/bin/grep -RFq --include='*.swift' -- 'menuItem("Export Health Report...", #selector(exportProductCheck))' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'menuItem("Export Streaming Report...", #selector(exportStreamingCheck))' "$HOST_SWIFT"; then
  printf 'Support/Playback reports should live in Help & Support, not the top-level tray menu\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Export Health Report")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Export Streaming Report")' "$HOST_SWIFT"; then
  printf 'Support/Playback report buttons should use product support labels\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Save Health Report")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Save Streaming Check")' "$HOST_SWIFT"; then
  printf 'old Health/Streaming check labels leaked into support UI\n' >&2
  exit 1
fi

printf 'supadriveAppProductCheck=ready\n'
