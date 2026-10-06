#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/check_supadrive_release_prereqs.sh"
PACKAGE_SCRIPT="$ROOT/scripts/package_supadrive_macos_release.sh"
DIAGNOSE_SCRIPT="$ROOT/scripts/diagnose_supadrive_macos_release.sh"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -Fq "$literal" "$SCRIPT"; then
    printf 'missing release prereq guidance marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'xcodeProvisioningPrepareCommand=scripts/prepare_supadrive_xcode_auth_key.sh --source /path/to/AuthKey_KEYID.p8 --key-id KEY_ID --issuer ISSUER_UUID'
require_literal 'xcodeProvisioningChooseCommand=scripts/prepare_supadrive_xcode_auth_key.sh --choose-source --key-id KEY_ID --issuer ISSUER_UUID'
require_literal 'xcodeProvisioningReleaseLocalKeyCommand=scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key /path/to/AuthKey_KEYID.p8 --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID'
require_literal 'xcodeProvisioningReleaseCommand=scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID'
require_literal 'xcodeProvisioningICloudHint=If the .p8 key is in iCloud Drive or macOS privacy blocks shell access, use --choose-source to select it with a macOS file picker, or copy it to a normal local folder first.'
require_literal 'rerun this preflight from a non-sandboxed terminal/Codex approval that can access the login keychain.'
require_literal 'CHECK_XCODE_PROVISIONING_AUTH="${SUPADRIVE_CHECK_XCODE_PROVISIONING_AUTH:-1}"'
require_literal "This check is on by default because Supadrive's FSKit"

if ! "$PACKAGE_SCRIPT" --help | /usr/bin/grep -Fq -- '--prepare-xcode-auth'; then
  printf 'missing package-level Xcode auth picker option in release script help\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq -- '--prepare-xcode-auth requires --xcode-auth-issuer ISSUER_UUID' "$PACKAGE_SCRIPT"; then
  printf 'missing package-level Xcode auth issuer validation\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq -- 'prepare_args+=(--source "$XCODE_AUTH_KEY_PATH")' "$PACKAGE_SCRIPT"; then
  printf 'release script does not route --prepare-xcode-auth through explicit local key paths\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq -- 'prepare_args+=(--choose-source)' "$PACKAGE_SCRIPT"; then
  printf 'release script does not fall back to the macOS file picker helper when no key path is provided\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq -- 'scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key /path/to/AuthKey_KEYID.p8 --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID' "$DIAGNOSE_SCRIPT"; then
  printf 'release diagnostic does not recommend the package-level local-key Xcode auth flow\n' >&2
  exit 1
fi

if ! /usr/bin/grep -Fq -- 'omit --xcode-auth-key only if you need the macOS file picker' "$DIAGNOSE_SCRIPT"; then
  printf 'release diagnostic does not explain when to use the macOS file picker\n' >&2
  exit 1
fi

printf 'supadriveReleasePrereqGuidance=ready\n'
