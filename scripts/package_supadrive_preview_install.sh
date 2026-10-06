#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -z "${SUPADRIVE_TWO_MAC_DIST_DIR:-}" ]]; then
  export SUPADRIVE_TWO_MAC_DIST_DIR="$ROOT/dist/SupadriveInternalValidationInstall"
fi

exec "$ROOT/scripts/package_supadrive_internal_validation_install_app.sh" "$@"
