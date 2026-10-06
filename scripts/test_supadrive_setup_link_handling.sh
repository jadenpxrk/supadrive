#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing expected Supadrive setup link handling: %s\n' "$literal" >&2
    return 1
  fi
}

reject_literal() {
  local literal="$1"
  if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'unsafe Supadrive setup link handling remains: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'private func setupPayload(from url: URL) -> String?'
require_literal 'firstQueryValue(in: queryItems, names: ["code", "setup", "payload", "text"])'
require_literal 'url.fragment?.removingPercentEncoding'
require_literal 'for component in url.pathComponents'
require_literal 'lower != "setup", lower != "join"'
require_literal 'private func supadriveURLLogSummary(_ url: URL) -> String'
require_literal 'pathComponentCount='
require_literal 'fragmentPresent='
reject_literal 'unsupported supadrive url received host=\(host) path=\(url.path)'

printf 'supadriveSetupLinkHandling=ready\n'
