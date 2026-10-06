#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIN="$ROOT/scripts/windows_winfsp_pin.json"
PACKAGE_SCRIPT="$ROOT/scripts/package_supadrive_windows_app.ps1"
WORKFLOW="$ROOT/.github/workflows/windows-ci.yml"

fail() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

require_literal() {
  local literal="$1"
  local file="$2"
  /usr/bin/grep -Fq -- "$literal" "$file" || fail "missing expected marker in ${file#$ROOT/}: $literal"
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if /usr/bin/grep -Fq -- "$literal" "$file"; then
    fail "rejected marker leaked in ${file#$ROOT/}: $literal"
  fi
}

require_literal '"filename": "winfsp-2.1.25156.msi"' "$PIN"
require_literal '"url": "https://github.com/winfsp/winfsp/releases/download/v2.1/winfsp-2.1.25156.msi"' "$PIN"
require_literal '"sha256": "073A70E00F77423E34BED98B86E600DEF93393BA5822204FAC57A29324DB9F7A"' "$PIN"

require_literal 'scripts/windows_winfsp_pin.json' "$WORKFLOW"
require_literal 'Supadrive-Windows-${{ github.sha }}' "$WORKFLOW"
require_literal 'dist/SupadriveWindows/commit.txt' "$WORKFLOW"
require_literal 'SUPADRIVE_PACKAGED_API_BASE_URL: https://api.staging.supadrive.app' "$WORKFLOW"
forbid_literal 'repos/winfsp/winfsp/releases/latest' "$WORKFLOW"

require_literal 'Packaged desktop main bundle is missing API base URL' "$PACKAGE_SCRIPT"
require_literal '[System.Security.Cryptography.SHA256]::Create()' "$PACKAGE_SCRIPT"
require_literal 'WinFsp installer SHA256 mismatch' "$PACKAGE_SCRIPT"
forbid_literal 'Get-FileHash' "$PACKAGE_SCRIPT"
require_literal 'commit=$Commit' "$PACKAGE_SCRIPT"
require_literal 'https://api.supadrive.app' "$PACKAGE_SCRIPT"

printf 'supadriveWindowsArtifactContract=pinned-winfsp-sha-labeled-staging-url\n'
