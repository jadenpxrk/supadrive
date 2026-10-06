#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing status refresh UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'var statusRefreshTimer: Timer?'
require_literal 'Timer.scheduledTimer(withTimeInterval: 5'
require_literal '@Published var lastStatusRefreshText = "Not refreshed yet"'
require_literal 'lastStatusRefreshText = Self.statusRefreshFormatter.string(from: Date())'
require_literal 'lastStatusRefreshText = "\(Self.statusRefreshFormatter.string(from: Date())) - failed"'
require_literal 'private static let statusRefreshFormatter: DateFormatter'
require_literal 'statusRow("Status updated", controller.lastStatusRefreshText)'

printf 'supadriveStatusRefreshUX=ready\n'
