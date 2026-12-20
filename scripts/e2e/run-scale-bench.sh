#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/scripts/e2e/docker-compose.scale.yml"
KEEP=0

for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    -h|--help)
      echo "usage: $0 [--keep]"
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
    docker compose -f "$COMPOSE_FILE" logs --tail=80 api-1 api-2 pgbouncer >&2 || true
  fi
  if [[ "$KEEP" -eq 0 ]]; then
    docker compose -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

cd "$ROOT"
docker compose -f "$COMPOSE_FILE" up -d --build postgres pgbouncer s3 api-1 api-2 lb

for url in http://127.0.0.1:18081/readyz http://127.0.0.1:18082/readyz http://127.0.0.1:18083/readyz; do
  deadline=$(( $(date +%s) + 60 ))
  until curl -sf "$url" >/dev/null 2>&1; do
    if (( $(date +%s) >= deadline )); then
      echo "timed out waiting for ${url}" >&2
      exit 1
    fi
    sleep 1
  done
done

COMPOSE_FILE="$COMPOSE_FILE" node "${ROOT}/scripts/e2e/scale-bench.mjs"
