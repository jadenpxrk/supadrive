#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"

reset_env() {
  unset SUPADRIVE_XCODE_AUTH_ENV_FILE
  unset SUPADRIVE_XCODE_AUTH_KEY_PATH SUPADRIVE_XCODE_AUTH_KEY_ID SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID
  unset SUPADRIVE_NOTARY_KEY_PATH SUPADRIVE_NOTARY_KEY_ID SUPADRIVE_NOTARY_ISSUER
  unset APP_STORE_CONNECT_API_KEY_PATH APP_STORE_CONNECT_API_KEY_ID APP_STORE_CONNECT_ISSUER_ID
  unset APP_STORE_CONNECT_KEY_PATH APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_API_ISSUER
  unset APP_STORE_CONNECT_NOTARY_KEY_PATH APP_STORE_CONNECT_NOTARY_KEY_ID APP_STORE_CONNECT_NOTARY_ISSUER_ID
  unset ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID
}

expect_equal() {
  local label="$1"
  local expected="$2"
  local actual="$3"
  if [[ "$actual" != "$expected" ]]; then
    printf 'error: %s expected %s, got %s\n' "$label" "$expected" "$actual" >&2
    exit 1
  fi
}

reset_env
APP_STORE_CONNECT_API_KEY_PATH="/tmp/asc-api.p8"
APP_STORE_CONNECT_API_KEY_ID="ASCAPI123"
APP_STORE_CONNECT_ISSUER_ID="00000000-0000-0000-0000-000000000000"
expect_equal xcodePath "/tmp/asc-api.p8" "$(supadrive_xcode_auth_key_path)"
expect_equal xcodeID "ASCAPI123" "$(supadrive_xcode_auth_key_id)"
expect_equal xcodeIssuer "00000000-0000-0000-0000-000000000000" "$(supadrive_xcode_auth_issuer_id)"
expect_equal notaryPath "/tmp/asc-api.p8" "$(supadrive_notary_key_path)"
expect_equal notaryID "ASCAPI123" "$(supadrive_notary_key_id)"
expect_equal notaryIssuer "00000000-0000-0000-0000-000000000000" "$(supadrive_notary_issuer_id)"

reset_env
ASC_KEY_PATH="/tmp/asc-short.p8"
ASC_KEY_ID="SHORT123"
ASC_ISSUER_ID="11111111-1111-1111-1111-111111111111"
expect_equal shortXcodePath "/tmp/asc-short.p8" "$(supadrive_xcode_auth_key_path)"
expect_equal shortXcodeID "SHORT123" "$(supadrive_xcode_auth_key_id)"
expect_equal shortXcodeIssuer "11111111-1111-1111-1111-111111111111" "$(supadrive_xcode_auth_issuer_id)"

reset_env
SUPADRIVE_XCODE_AUTH_KEY_PATH="/tmp/supadrive-xcode.p8"
SUPADRIVE_XCODE_AUTH_KEY_ID="SUPADRIVEXCODE"
SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID="22222222-2222-2222-2222-222222222222"
APP_STORE_CONNECT_API_KEY_PATH="/tmp/asc-api.p8"
APP_STORE_CONNECT_API_KEY_ID="ASCAPI123"
APP_STORE_CONNECT_ISSUER_ID="00000000-0000-0000-0000-000000000000"
expect_equal supadrivePrecedencePath "/tmp/supadrive-xcode.p8" "$(supadrive_xcode_auth_key_path)"
expect_equal supadrivePrecedenceID "SUPADRIVEXCODE" "$(supadrive_xcode_auth_key_id)"
expect_equal supadrivePrecedenceIssuer "22222222-2222-2222-2222-222222222222" "$(supadrive_xcode_auth_issuer_id)"

reset_env
SUPADRIVE_NOTARY_KEY_PATH="/tmp/supadrive-notary.p8"
SUPADRIVE_NOTARY_KEY_ID="SUPADRIVENOTARY"
SUPADRIVE_NOTARY_ISSUER="33333333-3333-3333-3333-333333333333"
APP_STORE_CONNECT_NOTARY_KEY_PATH="/tmp/notary-alias.p8"
APP_STORE_CONNECT_NOTARY_KEY_ID="ALIASNOTARY"
APP_STORE_CONNECT_NOTARY_ISSUER_ID="44444444-4444-4444-4444-444444444444"
expect_equal notaryPrecedencePath "/tmp/supadrive-notary.p8" "$(supadrive_notary_key_path)"
expect_equal notaryPrecedenceID "SUPADRIVENOTARY" "$(supadrive_notary_key_id)"
expect_equal notaryPrecedenceIssuer "33333333-3333-3333-3333-333333333333" "$(supadrive_notary_issuer_id)"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-app-store-connect-env-test.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT
local_env_file="$tmp_dir/xcode-provisioning.env"
cat > "$local_env_file" <<ENV
export SUPADRIVE_XCODE_AUTH_KEY_PATH='$tmp_dir/file-supadrive-xcode.p8'
export SUPADRIVE_XCODE_AUTH_KEY_ID='FILESUPADRIVE'
export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID='55555555-5555-5555-5555-555555555555'
export APP_STORE_CONNECT_API_KEY_PATH='$tmp_dir/file-asc-api.p8'
export APP_STORE_CONNECT_API_KEY_ID='FILEASC'
export APP_STORE_CONNECT_ISSUER_ID='66666666-6666-6666-6666-666666666666'
ENV

reset_env
SUPADRIVE_XCODE_AUTH_ENV_FILE="$local_env_file"
supadrive_load_local_app_store_connect_env
expect_equal autoLoadedXcodePath "$tmp_dir/file-supadrive-xcode.p8" "$(supadrive_xcode_auth_key_path)"
expect_equal autoLoadedXcodeID "FILESUPADRIVE" "$(supadrive_xcode_auth_key_id)"
expect_equal autoLoadedXcodeIssuer "55555555-5555-5555-5555-555555555555" "$(supadrive_xcode_auth_issuer_id)"
expect_equal autoLoadDoesNotOverrideNotaryPath "" "$(supadrive_notary_key_path || true)"
expect_equal autoLoadDoesNotOverrideNotaryID "" "$(supadrive_notary_key_id || true)"
expect_equal autoLoadDoesNotOverrideNotaryIssuer "" "$(supadrive_notary_issuer_id || true)"

reset_env
SUPADRIVE_XCODE_AUTH_ENV_FILE="$local_env_file"
APP_STORE_CONNECT_API_KEY_PATH="/tmp/explicit-asc-api.p8"
APP_STORE_CONNECT_API_KEY_ID="EXPLICITASC"
APP_STORE_CONNECT_ISSUER_ID="77777777-7777-7777-7777-777777777777"
supadrive_load_local_app_store_connect_env
expect_equal explicitAliasWinsXcodePath "/tmp/explicit-asc-api.p8" "$(supadrive_xcode_auth_key_path)"
expect_equal explicitAliasWinsXcodeID "EXPLICITASC" "$(supadrive_xcode_auth_key_id)"
expect_equal explicitAliasWinsXcodeIssuer "77777777-7777-7777-7777-777777777777" "$(supadrive_xcode_auth_issuer_id)"
expect_equal explicitAliasWinsNotaryPath "/tmp/explicit-asc-api.p8" "$(supadrive_notary_key_path)"
expect_equal explicitAliasWinsNotaryID "EXPLICITASC" "$(supadrive_notary_key_id)"
expect_equal explicitAliasWinsNotaryIssuer "77777777-7777-7777-7777-777777777777" "$(supadrive_notary_issuer_id)"

reset_env
printf 'supadriveAppStoreConnectEnv=ready\n'
