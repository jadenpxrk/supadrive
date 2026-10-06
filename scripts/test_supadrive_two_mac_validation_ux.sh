#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing second-Mac setup UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'func requestCopyTwoMacValidationChecklist()'
require_literal 'SupadriveTwoMacValidationChecklist.make('
require_literal 'Button("Copy Team Invite Steps")'
require_literal 'The copied steps include no passwords'
require_literal 'enum SupadriveTwoMacValidationChecklist'
require_literal 'Supadrive Team Invite Steps'
require_literal 'secretValuesIncluded=no'
require_literal 'setupLinkIncluded=no'
require_literal '[Supadrive Team]'
require_literal '[Mac A]'
require_literal '[Mac B]'
require_literal '[What Supadrive Should Do]'
require_literal 'sameLanRequired=no'
require_literal 'macBMountsMacA=no'
require_literal 'searchContentFetches=0'
require_literal 'visibleAllocation=0 bytes on disk'
require_literal 'backendReads=sparse byte ranges only'
require_literal 'fullObjectFetch=no'
require_literal 'hiddenCacheAccountedSeparately=yes'
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Validation Checklist")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("Second Mac Checklist")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Supadrive Two-Mac Validation Checklist' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Second-Mac Steps")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Mac Setup Steps")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Supadrive Second-Mac Setup Steps' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Supadrive Mac Setup Steps' "$HOST_SWIFT"; then
  printf 'validation checklist wording leaked into second-Mac setup UI\n' >&2
  exit 1
fi

printf 'supadriveSecondMacSetupUX=ready\n'
