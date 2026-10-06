#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
API_CONFIG="$ROOT/apps/api/src/config.ts"
API_CONFIG_TEST="$ROOT/apps/api/src/config.test.ts"
RENDER_BLUEPRINT="$ROOT/render.yaml"
MACOS_RELEASE_SCRIPT="$ROOT/scripts/package_supadrive_macos_release.sh"
RELEASE_APP_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_release_app.sh"
INTERNAL_INSTALL_SCRIPT="$ROOT/scripts/package_supadrive_internal_validation_install_app.sh"
INSTALLER_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_pkg.sh"

require_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing user-testing readiness marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'missing user-testing readiness marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'user-testing readiness leaked rejected marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

require_literal 'Bundle.main.object(forInfoDictionaryKey: "SupadriveAPIBaseURL")' "$HOST_SWIFT"
require_literal 'SUPADRIVE_PACKAGED_API_BASE_URL' "$MACOS_RELEASE_SCRIPT"
require_literal 'https://api.supadrive.app' "$MACOS_RELEASE_SCRIPT"
require_literal 'SupadriveAPIBaseURL' "$RELEASE_APP_SCRIPT"
require_literal 'SupadriveAPIBaseURL' "$INTERNAL_INSTALL_SCRIPT"

require_literal 'SUPADRIVE_EMAIL_PROVIDER must be resend or postmark in production.' "$API_CONFIG"
require_literal 'rejects console email in production' "$API_CONFIG_TEST"
require_literal 'SUPADRIVE_EMAIL_PROVIDER' "$RENDER_BLUEPRINT"
require_literal 'value: resend' "$RENDER_BLUEPRINT"
require_literal 'SUPADRIVE_EMAIL_FROM' "$RENDER_BLUEPRINT"
require_literal 'Supadrive <no-reply@supadrive.app>' "$RENDER_BLUEPRINT"
require_literal 'EMAIL_PROVIDER_API_KEY' "$RENDER_BLUEPRINT"
require_literal 'sync: false' "$RENDER_BLUEPRINT"
forbid_literal 'value: console' "$RENDER_BLUEPRINT"

require_literal 'Production API startup rejects console-only email.' "$INSTALLER_SCRIPT"

printf 'supadriveUserTestingReady=hosted-api-real-email-packaged-installer\n'
