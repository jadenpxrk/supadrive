#!/usr/bin/env bash
# Local-dev macOS pkg pointed at the staging API. Unsigned, not notarized.
set -euo pipefail
cd "$(dirname "$0")/.."
SUPADRIVE_API_BASE_URL=https://api.staging.supadrive.app \
SUPADRIVE_SKIP_PKG_NOTARY=1 \
exec ./scripts/package_supadrive_macos_release.sh --local-dev "$@"
