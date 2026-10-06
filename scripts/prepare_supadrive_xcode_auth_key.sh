#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env

ASC_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
KEY_SOURCE="$(supadrive_first_non_empty "${SUPADRIVE_XCODE_AUTH_KEY_SOURCE:-}" "$ASC_KEY_PATH" || true)"
KEY_ID="$(supadrive_xcode_auth_key_id || true)"
ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"
DEST_DIR="${SUPADRIVE_LOCAL_KEY_DIR:-"$HOME/.supadrive/keys"}"
ENV_FILE="${SUPADRIVE_XCODE_AUTH_ENV_FILE:-"$HOME/.supadrive/xcode-provisioning.env"}"

usage() {
  cat <<'USAGE'
usage: scripts/prepare_supadrive_xcode_auth_key.sh --source PATH --issuer UUID [options]
       scripts/prepare_supadrive_xcode_auth_key.sh --choose-source --issuer UUID [options]

Copies an App Store Connect API key to a local Supadrive-owned folder and writes a
sourceable environment file for Xcode provisioning. The private key is never
printed.

Options:
  --source PATH      Source AuthKey_*.p8 file.
  --choose-source    Open a macOS file picker to choose the AuthKey_*.p8 file.
                     Use this when the key is in iCloud Drive or another
                     privacy-protected location that shell tools cannot read.
  --key-id ID        App Store Connect API key ID. Optional when --source is
                     named AuthKey_KEYID.p8.
  --issuer UUID      App Store Connect issuer ID.
  --dest-dir PATH    Destination key directory. Default: ~/.supadrive/keys
  --env-file PATH    Env file to write. Default: ~/.supadrive/xcode-provisioning.env
  --help             Show this help.

After this succeeds, release scripts auto-load the default env file:

  scripts/package_supadrive_macos_release.sh --preflight-only
  scripts/package_supadrive_macos_release.sh --local-dev

If you write a custom --env-file path, set SUPADRIVE_XCODE_AUTH_ENV_FILE to that
path or source it manually before running release scripts.
USAGE
}

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

choose_key_source() {
  /usr/bin/osascript <<'APPLESCRIPT'
set chosenFile to choose file with prompt "Choose your App Store Connect AuthKey .p8 file for Supadrive packaging"
POSIX path of chosenFile
APPLESCRIPT
}

infer_key_id_from_source() {
  local source_path="$1"
  local base
  base="$(basename "$source_path")"
  if [[ "$base" =~ ^AuthKey_([A-Za-z0-9]+)\.p8$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
    return 0
  fi
  return 1
}

fail_unreadable_source() {
  printf 'error: source key is not readable: %s\n' "$KEY_SOURCE" >&2
  if [[ "$KEY_SOURCE" == *"/Mobile Documents/"* ]]; then
    printf 'hint: the key appears to be in iCloud Drive. Download it locally in Finder, or copy it to a normal local folder such as ~/Downloads, then rerun this script.\n' >&2
  fi
  printf 'hint: you can also run scripts/prepare_supadrive_xcode_auth_key.sh --choose-source --key-id %s --issuer %s to select the key with a macOS file picker.\n' "${KEY_ID:-KEY_ID}" "${ISSUER_ID:-ISSUER_UUID}" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --source requires a path\n' >&2; exit 1; }
      KEY_SOURCE="$2"
      shift 2
      ;;
    --choose-source)
      KEY_SOURCE="$(choose_key_source)" || {
        printf 'error: no App Store Connect key file was selected\n' >&2
        exit 1
      }
      shift
      ;;
    --key-id)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --key-id requires a value\n' >&2; exit 1; }
      KEY_ID="$2"
      shift 2
      ;;
    --issuer)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --issuer requires a value\n' >&2; exit 1; }
      ISSUER_ID="$2"
      shift 2
      ;;
    --dest-dir)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --dest-dir requires a path\n' >&2; exit 1; }
      DEST_DIR="$2"
      shift 2
      ;;
    --env-file)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --env-file requires a path\n' >&2; exit 1; }
      ENV_FILE="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

[[ -n "$KEY_SOURCE" ]] || { printf 'error: --source is required\n' >&2; usage >&2; exit 1; }
if [[ -z "$KEY_ID" ]]; then
  KEY_ID="$(infer_key_id_from_source "$KEY_SOURCE" || true)"
fi
[[ -n "$KEY_ID" ]] || { printf 'error: --key-id is required when --source is not named AuthKey_KEYID.p8\n' >&2; usage >&2; exit 1; }
[[ -n "$ISSUER_ID" ]] || { printf 'error: --issuer is required\n' >&2; usage >&2; exit 1; }
[[ -f "$KEY_SOURCE" ]] || { printf 'error: source key does not exist: %s\n' "$KEY_SOURCE" >&2; exit 1; }
/usr/bin/head -c 1 "$KEY_SOURCE" >/dev/null 2>&1 || fail_unreadable_source

mkdir -p "$DEST_DIR" "$(dirname "$ENV_FILE")"
chmod 0700 "$DEST_DIR" "$(dirname "$ENV_FILE")" 2>/dev/null || true

DEST_KEY="$DEST_DIR/AuthKey_${KEY_ID}.p8"
TMP_KEY="$(mktemp "$DEST_DIR/.AuthKey_${KEY_ID}.XXXXXX")"
trap 'rm -f "$TMP_KEY"' EXIT

cp "$KEY_SOURCE" "$TMP_KEY"
chmod 0600 "$TMP_KEY"
if ! /usr/bin/grep -q -- 'BEGIN PRIVATE KEY' "$TMP_KEY"; then
  printf 'error: copied file does not look like an App Store Connect private key: %s\n' "$KEY_SOURCE" >&2
  exit 1
fi
mv "$TMP_KEY" "$DEST_KEY"
trap - EXIT

cat > "$ENV_FILE" <<ENV
export SUPADRIVE_XCODE_AUTH_KEY_PATH=$(shell_quote "$DEST_KEY")
export SUPADRIVE_XCODE_AUTH_KEY_ID=$(shell_quote "$KEY_ID")
export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID=$(shell_quote "$ISSUER_ID")
export APP_STORE_CONNECT_API_KEY_PATH=$(shell_quote "$DEST_KEY")
export APP_STORE_CONNECT_API_KEY_ID=$(shell_quote "$KEY_ID")
export APP_STORE_CONNECT_ISSUER_ID=$(shell_quote "$ISSUER_ID")
ENV
chmod 0600 "$ENV_FILE"

printf 'supadriveXcodeAuthKeyPrepared=yes\n'
printf 'keyPath=%s\n' "$DEST_KEY"
printf 'keyID=%s\n' "$KEY_ID"
printf 'envFile=%s\n' "$ENV_FILE"
if [[ "$ENV_FILE" == "$HOME/.supadrive/xcode-provisioning.env" ]]; then
  printf 'envAutoLoaded=yes\n'
  printf 'preflightCommand=scripts/package_supadrive_macos_release.sh --preflight-only\n'
  printf 'nextCommand=scripts/package_supadrive_macos_release.sh --local-dev\n'
else
  printf 'envAutoLoaded=no\n'
  printf 'preflightCommand=SUPADRIVE_XCODE_AUTH_ENV_FILE=%s scripts/package_supadrive_macos_release.sh --preflight-only\n' "$ENV_FILE"
  printf 'nextCommand=SUPADRIVE_XCODE_AUTH_ENV_FILE=%s scripts/package_supadrive_macos_release.sh --local-dev\n' "$ENV_FILE"
fi
