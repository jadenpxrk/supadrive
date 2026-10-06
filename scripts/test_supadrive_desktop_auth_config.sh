#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP_SRC="$ROOT/apps/desktop/src"
ACCOUNT_SERVICE="$ROOT/apps/desktop/src/main/account-service.ts"
MAIN_PROCESS="$ROOT/apps/desktop/src/main/index.ts"
DESKTOP_RUNTIME="$ROOT/apps/desktop/src/main/desktop-runtime.ts"
VITE_CONFIG="$ROOT/apps/desktop/electron.vite.config.ts"
API_ENV_EXAMPLE="$ROOT/apps/api/.env.example"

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
  local path="$2"
  if /usr/bin/grep -R -Fq -- "$literal" "$path"; then
    fail "desktop auth path should not contain ${literal}: ${path#$ROOT/}"
  fi
}

require_literal 'const defaultBaseURL = "http://127.0.0.1:8080";' "$ACCOUNT_SERVICE"
require_literal 'return (process.env.SUPADRIVE_API_BASE_URL ?? defaultBaseURL).replace(/\/+$/, "");' "$ACCOUNT_SERVICE"
require_literal 'isPackagedDesktopApp({' "$MAIN_PROCESS"
require_literal 'execPath: process.execPath,' "$MAIN_PROCESS"
require_literal 'if (isPackagedApp() && !process.env.SUPADRIVE_API_BASE_URL)' "$MAIN_PROCESS"
require_literal 'win32.basename(input.execPath).toLowerCase() === "supadrive.exe"' "$DESKTOP_SRC/main/is-packaged-app.ts"
require_literal 'process.env.SUPADRIVE_PACKAGED_API_BASE_URL ?? "https://api.supadrive.app"' "$DESKTOP_RUNTIME"
require_literal '"process.env.SUPADRIVE_PACKAGED_API_BASE_URL": JSON.stringify(packagedApiBaseURL)' "$VITE_CONFIG"
require_literal 'SUPADRIVE_API_RETURN_LOGIN_CODES=0' "$API_ENV_EXAMPLE"
require_literal 'SUPADRIVE_EMAIL_PROVIDER=resend' "$API_ENV_EXAMPLE"
require_literal 'SUPADRIVE_EMAIL_FROM="Supadrive <no-reply@supadrive.app>"' "$API_ENV_EXAMPLE"

forbid_literal 'SUPADRIVE_ACCOUNT_SERVICE_URL' "$DESKTOP_SRC"
forbid_literal 'SUPADRIVE_ACCOUNT_PATH' "$DESKTOP_SRC"
forbid_literal '--return-login-codes' "$DESKTOP_SRC"
forbid_literal 'devCode' "$DESKTOP_SRC"
forbid_literal 'SUPADRIVE_API_RETURN_LOGIN_CODES' "$DESKTOP_SRC"

printf 'supadriveDesktopAuthConfig=hosted-api-no-dev-code\n'
