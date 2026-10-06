#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing account usage UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'dashboardMetric('
require_literal 'title: "Files"'
require_literal 'value: "\(status.namespaceFileCount)"'
require_literal 'title: "Usage"'
require_literal 'value: planUsageText'
require_literal 'title: "Uploads"'
require_literal 'value: status.displayPendingUploads'
require_literal 'Waiting for file update'
require_literal 'Supadrive checks which files are available without opening or downloading them.'
require_literal 'static func namespaceUsage(path: String) -> SupadriveNamespaceUsage'
require_literal 'namespaceLogicalBytes = namespaceUsage.logicalBytes'

if /usr/bin/grep -RFq --include='*.swift' -- 'accountRow("Latest metadata"' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'private var latestMetadataText' "$HOST_SWIFT"; then
  printf 'Supadrive Home usage leaked metadata wording\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("Usage")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Usage is calculated from Supadrive setup information on this Mac. Files are not opened or downloaded.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Usage is calculated from the local workspace listing only. File contents are not downloaded.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Usage is calculated from the local Supadrive listing only. File contents are not downloaded.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Supadrive checks which files are available. It does not open or download them while checking your workspace or searching.' "$HOST_SWIFT"; then
  printf 'Supadrive Home usage leaked old usage wording\n' >&2
  exit 1
fi

printf 'supadriveAccountUsageUX=ready\n'
