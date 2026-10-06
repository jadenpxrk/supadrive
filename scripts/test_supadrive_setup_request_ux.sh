#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing setup request UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal '@objc private func copySetupRequest()'
require_literal 'func requestCopySetupRequest()'
require_literal 'Button("Get Help")'
require_literal 'SupadriveSetupRequest.make('
require_literal 'enum SupadriveSetupRequest'
require_literal 'Supadrive Team Invite Request'
require_literal 'secretValuesIncluded=no'
require_literal 'credentialsIncluded=no'
require_literal 'requestType=send-team-invite'
require_literal '[What I Need]'
require_literal 'sendTeamInvite=yes'
require_literal 'avoidManualAWSInstructions=yes'
require_literal '[Do Not Ask Me To Type]'
require_literal 'bucketNames=no'
require_literal 'awsProfiles=no'
require_literal 'controlKeys=no'
require_literal 'teamValidationFetchesContents=no'
require_literal 'visibleAllocationTarget=0 bytes on disk'
require_literal 'Copied Supadrive team help request. It includes no secrets.'
if /usr/bin/grep -RFq --include='*.swift' -- 'menu.addItem(menuItem("Copy Setup Request", #selector(copySetupRequest)))' "$HOST_SWIFT"; then
  printf 'Copy Setup Request should live in setup/account surfaces, not the top-level tray menu\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Setup Request")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Request Setup")' "$HOST_SWIFT"; then
  printf 'Setup request button should use product-facing help/team wording\n' >&2
  exit 1
fi

printf 'supadriveSetupRequestUX=ready\n'
