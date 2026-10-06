#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PNPM="${PNPM:-pnpm}"
WITH_PACKAGE=0
REQUIRE_API=0

usage() {
  cat <<'USAGE'
usage: scripts/validate_supadrive_desktop_product.sh [options]

Runs the desktop product validation tier agents should use before handing off
customer-facing desktop work.

Options:
  --package-local-dev  Also build the local-dev macOS package and run package checks.
  --require-api        Fail unless http://127.0.0.1:8080/healthz is reachable.
  --help              Show this help.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --package-local-dev)
      WITH_PACKAGE=1
      shift
      ;;
    --require-api)
      REQUIRE_API=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

run() {
  printf '\n==> %s\n' "$*"
  "$@"
}

run ./scripts/test_supadrive_desktop_frontend_stack.sh
run ./scripts/test_supadrive_windows_artifact_contract.sh
run ./scripts/test_supadrive_windows_staging_bench_contract.sh
run ./scripts/test_supadrive_desktop_auth_config.sh
run ./scripts/test_supadrive_bundle_metadata.sh
run "$PNPM" --filter @supadrive/ui typecheck
run "$PNPM" --filter @supadrive/api typecheck
run "$PNPM" --filter @supadrive/api test
run "$PNPM" --filter supadrive-desktop typecheck
run "$PNPM" --filter supadrive-desktop test
run "$PNPM" --filter supadrive-desktop build

if /usr/bin/curl -fsS http://127.0.0.1:8080/healthz >/dev/null 2>&1; then
  printf '\nsupadriveApiHealth=ready\n'
elif [[ "$REQUIRE_API" == "1" ]]; then
  printf 'error: Supadrive API is not reachable at http://127.0.0.1:8080/healthz\n' >&2
  exit 1
else
  printf '\nsupadriveApiHealth=skipped-not-running\n'
fi

if [[ "$WITH_PACKAGE" == "1" ]]; then
  [[ "$(uname -s)" == "Darwin" ]] || {
    printf 'error: --package-local-dev requires macOS\n' >&2
    exit 1
  }
  run ./scripts/package_supadrive_macos_release.sh --local-dev
  run ./scripts/test_supadrive_pkg_nonrelocatable.sh
  run ./scripts/test_supadrive_packaged_first_launch_home.sh
fi

printf '\nsupadriveDesktopProductValidation=ready\n'
