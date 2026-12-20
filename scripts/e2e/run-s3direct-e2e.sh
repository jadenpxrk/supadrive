#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/scripts/e2e/docker-compose.s3direct.yml"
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
    docker compose -f "$COMPOSE_FILE" logs --tail=80 s3 >&2 || true
  fi
  if [[ "$KEEP" -eq 0 ]]; then
    docker compose -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

cd "$ROOT"
docker compose -f "$COMPOSE_FILE" up -d s3
docker compose -f "$COMPOSE_FILE" run -T --rm --build fuse-client /bin/bash /scripts/s3direct-e2e-suite.sh
