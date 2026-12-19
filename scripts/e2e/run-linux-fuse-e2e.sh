#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/scripts/e2e/docker-compose.yml"
KEEP=0
SKIP_PG_TESTS=0

for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    --skip-pg-tests) SKIP_PG_TESTS=1 ;;
    -h|--help)
      echo "usage: $0 [--keep] [--skip-pg-tests]"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

cleanup() {
  local rc=$?
  if [[ "$rc" -ne 0 ]]; then
    docker compose -f "$COMPOSE_FILE" logs --tail=80 api >&2 || true
  fi
  if [[ "$KEEP" -eq 0 ]]; then
    docker compose -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

cd "$ROOT"
docker compose -f "$COMPOSE_FILE" up -d --build postgres s3 api

deadline=$(( $(date +%s) + 60 ))
until curl -sf http://127.0.0.1:18080/readyz >/dev/null 2>&1; do
  if (( $(date +%s) >= deadline )); then
    docker compose -f "$COMPOSE_FILE" logs api >&2 || true
    echo "timed out waiting for API /readyz" >&2
    exit 1
  fi
  sleep 1
done

if [[ "$SKIP_PG_TESTS" -eq 0 ]]; then
  docker compose -f "$COMPOSE_FILE" exec -T postgres psql -U supadrive -d postgres -c "DROP DATABASE IF EXISTS supadrive_test" -c "CREATE DATABASE supadrive_test" >/dev/null
  SUPADRIVE_TEST_DATABASE_URL="postgres://supadrive:supadrive@127.0.0.1:55432/supadrive_test" \
    pnpm --filter @supadrive/api test
fi

docker compose -f "$COMPOSE_FILE" run -T --rm --build fuse-client /usr/local/bin/fuse-e2e-suite.sh
