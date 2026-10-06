#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEPER="$ROOT/scripts/supadrive_mountpoint_keeper.sh"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-mountpoint-keeper.XXXXXX")"

cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

mount_path="$TMP_ROOT/Volumes/Supadrive"
log_file="$TMP_ROOT/mountpoint.log"
SUPADRIVE_MOUNTPOINT_KEEPER_TESTING=1 \
  SUPADRIVE_MOUNTPOINT_KEEPER_PATH="$mount_path" \
  SUPADRIVE_MOUNTPOINT_KEEPER_LOG_FILE="$log_file" \
  /bin/sh "$KEEPER"

[[ -d "$mount_path" ]]
[[ ! -L "$mount_path" ]]
grep -Fq "prepared $mount_path" "$log_file"

if SUPADRIVE_MOUNTPOINT_KEEPER_PATH="$TMP_ROOT/not-allowed" \
  SUPADRIVE_MOUNTPOINT_KEEPER_LOG_FILE="$log_file" \
  /bin/sh "$KEEPER"; then
  printf 'FAIL: mountpoint keeper accepted an unexpected production path\n' >&2
  exit 1
fi

printf 'supadriveMountpointKeeper=pass\n'
