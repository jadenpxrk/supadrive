#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-xcode-auth-key-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

unset SUPADRIVE_XCODE_AUTH_KEY_SOURCE SUPADRIVE_XCODE_AUTH_KEY_PATH SUPADRIVE_XCODE_AUTH_KEY_ID SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID
unset APP_STORE_CONNECT_API_KEY_PATH APP_STORE_CONNECT_API_KEY_ID APP_STORE_CONNECT_ISSUER_ID
unset APP_STORE_CONNECT_KEY_PATH APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_API_ISSUER
unset ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID

write_fake_key() {
  local path="$1"
  cat > "$path" <<'KEY'
-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
-----END PRIVATE KEY-----
KEY
}

expect_contains() {
  local label="$1"
  local needle="$2"
  local haystack="$3"
  if ! grep -Fq -- "$needle" <<<"$haystack"; then
    printf 'error: %s missing %s\n' "$label" "$needle" >&2
    printf '%s\n' "$haystack" >&2
    exit 1
  fi
}

help_output="$("$ROOT/scripts/prepare_supadrive_xcode_auth_key.sh" --help)"
expect_contains helpOutput "--choose-source" "$help_output"
expect_contains helpOutput "macOS file picker" "$help_output"

standard_key="$TMP_ROOT/AuthKey_TESTKEY123.p8"
standard_dest="$TMP_ROOT/standard-dest"
standard_env="$TMP_ROOT/standard.env"
write_fake_key "$standard_key"

standard_output="$(
  "$ROOT/scripts/prepare_supadrive_xcode_auth_key.sh" \
    --source "$standard_key" \
    --issuer "11111111-1111-1111-1111-111111111111" \
    --dest-dir "$standard_dest" \
    --env-file "$standard_env"
)"

expect_contains standardOutput "keyID=TESTKEY123" "$standard_output"
expect_contains standardOutput "envAutoLoaded=no" "$standard_output"
expect_contains standardEnv "export SUPADRIVE_XCODE_AUTH_KEY_ID='TESTKEY123'" "$(cat "$standard_env")"
expect_contains standardEnv "export APP_STORE_CONNECT_API_KEY_ID='TESTKEY123'" "$(cat "$standard_env")"
[[ -f "$standard_dest/AuthKey_TESTKEY123.p8" ]] || {
  printf 'error: inferred key was not copied to expected destination\n' >&2
  exit 1
}

custom_key="$TMP_ROOT/custom-name.p8"
custom_dest="$TMP_ROOT/custom-dest"
custom_env="$TMP_ROOT/custom.env"
write_fake_key "$custom_key"

custom_output="$(
  "$ROOT/scripts/prepare_supadrive_xcode_auth_key.sh" \
    --source "$custom_key" \
    --key-id "EXPLICIT456" \
    --issuer "22222222-2222-2222-2222-222222222222" \
    --dest-dir "$custom_dest" \
    --env-file "$custom_env"
)"

expect_contains customOutput "keyID=EXPLICIT456" "$custom_output"
expect_contains customEnv "export SUPADRIVE_XCODE_AUTH_KEY_ID='EXPLICIT456'" "$(cat "$custom_env")"
[[ -f "$custom_dest/AuthKey_EXPLICIT456.p8" ]] || {
  printf 'error: explicit key was not copied to expected destination\n' >&2
  exit 1
}

printf 'supadriveXcodeAuthKeyPrepare=ready\n'
