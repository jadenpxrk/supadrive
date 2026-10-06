#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

scripts/build_fskit_runtime_probe_host_app.sh >/dev/null

warnings=()

run_mount_dry_run() {
  local label="$1"
  local fstype="$2"
  local resource="$3"
  local mount_point="${TMPDIR:-/tmp}/supadrive-fskit-dry-run-${label}"

  mkdir -p "$mount_point"

  local output
  local status=0
  output="$(mount -d -v -F -t "$fstype" "$resource" "$mount_point" 2>&1)" || status=$?

  printf "%s.status=%s\n" "$label" "$status"
  printf "%s.fstype=%s\n" "$label" "$fstype"
  printf "%s.resource=%s\n" "$label" "$resource"
  printf "%s.mountPoint=%s\n" "$label" "$mount_point"
  if [[ "$output" != "" ]]; then
    printf "%s.output<<EOF\n%s\nEOF\n" "$label" "$output"
  fi

  if [[ "$status" -ne 0 || "$output" == *"Unable to invoke task"* ]]; then
    warnings+=("$label")
  fi
}

echo "== FSKit mount dry-run =="
echo "actualMountAttempted=no"
run_mount_dry_run "supadriveGenericURL" "supadrive" "supadrive://space/test"
run_mount_dry_run "appleFTPGenericURL" "ftp" "ftp://example.com"
run_mount_dry_run "appleMSDOSBlock" "msdos" "/dev/disk999"

echo "== Result =="
if [[ "${#warnings[@]}" -gt 0 ]]; then
  printf "warnings=%s\n" "$(IFS=,; echo "${warnings[*]}")"
  echo "mountDryRun=unproven"
else
  echo "mountDryRun=queryable"
fi

echo "realMountProofStillRequired=yes"
echo "mediaSparseReadProofStillRequired=yes"
echo "gate=pass"
echo "FSKit mount dry-run diagnostic completed"
