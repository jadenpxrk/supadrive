#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PHASE="full"
SKIP_MAC=0
REINSTALL=0
SKIP_RESET=""
ARTIFACT_DIR="${SUPADRIVE_WINDOWS_ARTIFACT_DIR:-}"
COMMIT_SHA="${SUPADRIVE_WINDOWS_COMMIT_SHA:-$(git -C "$ROOT" rev-parse HEAD)}"
RUN_ID="$(python3 - <<'PY'
import uuid
print(uuid.uuid4().hex)
PY
)"
INSTANCE_ID="${SUPADRIVE_WINDOWS_BENCH_INSTANCE_ID:-}"
BUCKET="${SUPADRIVE_WINDOWS_BENCH_BUCKET:-}"
AWS_REGION="${SUPADRIVE_WINDOWS_BENCH_REGION:-${AWS_REGION:-us-east-1}}"
LOCAL_REPORT_DIR="${SUPADRIVE_WINDOWS_BENCH_LOCAL_REPORT_DIR:-$ROOT/dist/SupadriveWindowsStagingBench}"
MAC_MOUNT_PATH="${SUPADRIVE_MAC_MOUNT_PATH:-}"
SSH_TARGET="${SUPADRIVE_MAC_MINI_SSH_TARGET:-}"
SSH_PORT="${SUPADRIVE_MAC_MINI_SSH_PORT:-}"
SSH_IDENTITY="${SUPADRIVE_MAC_MINI_SSH_IDENTITY:-}"
STOP_AFTER_SECONDS="${SUPADRIVE_WINDOWS_BENCH_MAX_SECONDS:-7200}"
S3_PREFIX=""
EXPECTED_FILE=""
EXPECTED_CONTENT=""
STARTED_MS=""
STOP_INSTANCE_ON_EXIT=1
PROBE_WRITTEN=0

usage() {
  cat <<'USAGE'
usage: scripts/test_supadrive_windows_staging_bench.sh [options]

Agent path. Starts the Windows bench host, reuses the signed-in Supadrive
install, waits until Windows is watching, writes a Mac mini probe, measures
appearance, then stops the host. A 15-minute Lambda stops the host if the
supadrive:stop-after lease is missing or older than two hours.

Options:
  --phase prepare|collect|reset|full   Bench phase. Default: full
  --reinstall                          Download the SHA-labeled CI artifact and reinstall
  --artifact-dir DIR                   Local directory containing Supadrive.exe (implies --reinstall)
  --commit SHA                         Git commit whose Windows CI artifact to download
  --skip-mac                           Do not write a Mac mini probe file
  --skip-reset                         Leave Supadrive installed after collect
  --leave-running                      Do not stop the instance on exit
  --help                               Show this help

Required environment:
  SUPADRIVE_WINDOWS_BENCH_INSTANCE_ID
  SUPADRIVE_WINDOWS_BENCH_BUCKET

Cross-device also needs:
  SUPADRIVE_MAC_MINI_SSH_TARGET
  SUPADRIVE_MAC_MOUNT_PATH
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --phase)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --phase requires a value\n' >&2; exit 1; }
      PHASE="$2"
      shift 2
      ;;
    --reinstall)
      REINSTALL=1
      shift
      ;;
    --artifact-dir)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --artifact-dir requires a path\n' >&2; exit 1; }
      ARTIFACT_DIR="$2"
      REINSTALL=1
      shift 2
      ;;
    --commit)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --commit requires a SHA\n' >&2; exit 1; }
      COMMIT_SHA="$2"
      shift 2
      ;;
    --skip-mac)
      SKIP_MAC=1
      shift
      ;;
    --skip-reset)
      SKIP_RESET=1
      shift
      ;;
    --leave-running)
      STOP_INSTANCE_ON_EXIT=0
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$SKIP_RESET" ]]; then
  if [[ "$REINSTALL" == "1" ]]; then
    SKIP_RESET=0
  else
    SKIP_RESET=1
  fi
fi

fail() {
  printf '[supadrive-windows-bench] error: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[supadrive-windows-bench] %s\n' "$*"
}

aws_cmd() {
  if [[ -n "${AWS_PROFILE:-}" ]]; then
    aws --profile "$AWS_PROFILE" --region "$AWS_REGION" "$@"
  else
    aws --region "$AWS_REGION" "$@"
  fi
}

mac_ssh() {
  local ssh_args=()
  if [[ -n "$SSH_PORT" ]]; then
    ssh_args+=(-p "$SSH_PORT")
  fi
  if [[ -n "$SSH_IDENTITY" ]]; then
    ssh_args+=(-i "$SSH_IDENTITY")
  fi
  /usr/bin/ssh "${ssh_args[@]}" "$SSH_TARGET" "$@"
}

refresh_stop_lease() {
  local until
  until="$(( $(date +%s) + STOP_AFTER_SECONDS ))"
  aws_cmd ec2 create-tags --resources "$INSTANCE_ID" --tags "Key=supadrive:stop-after,Value=$until"
  log "stop-after lease until $until"
}

ensure_instance_running() {
  local state
  state="$(aws_cmd ec2 describe-instances --instance-ids "$INSTANCE_ID" --query 'Reservations[0].Instances[0].State.Name' --output text)"
  if [[ "$state" != "running" ]]; then
    log "starting $INSTANCE_ID from $state"
    aws_cmd ec2 start-instances --instance-ids "$INSTANCE_ID" >/dev/null
  fi
  refresh_stop_lease
  aws_cmd ec2 wait instance-running --instance-ids "$INSTANCE_ID"
  local i ping
  for i in $(seq 1 48); do
    ping="$(aws_cmd ssm describe-instance-information --filters "Key=InstanceIds,Values=$INSTANCE_ID" --query 'InstanceInformationList[0].PingStatus' --output text 2>/dev/null || true)"
    if [[ "$ping" == "Online" ]]; then
      log "ssm online"
      return
    fi
    sleep 5
  done
  fail "SSM did not come online for $INSTANCE_ID"
}

stop_instance() {
  if [[ "$STOP_INSTANCE_ON_EXIT" != "1" ]]; then
    return
  fi
  log "stopping $INSTANCE_ID"
  aws_cmd ec2 stop-instances --instance-ids "$INSTANCE_ID" >/dev/null || true
  aws_cmd ec2 delete-tags --resources "$INSTANCE_ID" --tags Key=supadrive:stop-after >/dev/null || true
}

remove_mac_probe() {
  if [[ "$PROBE_WRITTEN" != "1" || -z "$SSH_TARGET" || -z "$MAC_MOUNT_PATH" || -z "$EXPECTED_FILE" ]]; then
    return
  fi
  log "removing $EXPECTED_FILE from $MAC_MOUNT_PATH"
  mac_ssh "rm -f -- $(printf '%q' "$MAC_MOUNT_PATH/$EXPECTED_FILE")" || true
  PROBE_WRITTEN=0
}

cleanup() {
  remove_mac_probe
  stop_instance
}

download_artifact() {
  if [[ -n "$ARTIFACT_DIR" ]]; then
    [[ -f "$ARTIFACT_DIR/Supadrive.exe" ]] || fail "missing installer: $ARTIFACT_DIR/Supadrive.exe"
    return
  fi
  command -v gh >/dev/null || fail "gh CLI is required to download the Windows CI artifact"
  ARTIFACT_DIR="$ROOT/dist/SupadriveWindowsArtifact"
  rm -rf "$ARTIFACT_DIR"
  mkdir -p "$ARTIFACT_DIR"
  log "downloading Supadrive-Windows-$COMMIT_SHA"
  local run_id
  run_id="$(gh run list --workflow windows-ci.yml --commit "$COMMIT_SHA" --json databaseId,conclusion --jq '.[] | select(.conclusion=="success") | .databaseId' | /usr/bin/head -n1)"
  [[ -n "$run_id" && "$run_id" != "null" ]] || fail "no successful Windows CI run for $COMMIT_SHA"
  gh run download "$run_id" -n "Supadrive-Windows-$COMMIT_SHA" -D "$ARTIFACT_DIR"
  if [[ -f "$ARTIFACT_DIR/Supadrive-Windows-$COMMIT_SHA/Supadrive.exe" ]]; then
    ARTIFACT_DIR="$ARTIFACT_DIR/Supadrive-Windows-$COMMIT_SHA"
  fi
  [[ -f "$ARTIFACT_DIR/Supadrive.exe" ]] || fail "Windows CI artifact did not contain Supadrive.exe"
}

check_artifact() {
  [[ -f "$ARTIFACT_DIR/commit.txt" ]] || fail "missing commit.txt next to Supadrive.exe"
  /usr/bin/grep -Fq "commit=$COMMIT_SHA" "$ARTIFACT_DIR/commit.txt" || fail "commit.txt does not match $COMMIT_SHA"
  /usr/bin/grep -Fq "apiBaseURL=https://api.staging.supadrive.app" "$ARTIFACT_DIR/commit.txt" || fail "Windows artifact is not packaged for staging"
}

write_mac_probe() {
  [[ -n "$SSH_TARGET" ]] || fail "set SUPADRIVE_MAC_MINI_SSH_TARGET for Mac-to-Windows propagation"
  [[ -n "$MAC_MOUNT_PATH" ]] || fail "set SUPADRIVE_MAC_MOUNT_PATH to the signed-in Mac mini filespace mount"
  STARTED_MS="$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)"
  log "writing $EXPECTED_FILE on $SSH_TARGET:$MAC_MOUNT_PATH"
  mac_ssh "printf '%s' $(printf '%q' "$EXPECTED_CONTENT") > $(printf '%q' "$MAC_MOUNT_PATH/$EXPECTED_FILE")"
  PROBE_WRITTEN=1
}

upload_payload() {
  log "uploading bench scripts to $S3_PREFIX"
  aws_cmd s3 cp "$ROOT/scripts/windows/Run-SupadriveStagingBench.ps1" "$S3_PREFIX/Run-SupadriveStagingBench.ps1"
  aws_cmd s3 cp "$ROOT/scripts/windows/Collect-SupadriveWindowsProductValidation.ps1" "$S3_PREFIX/Collect-SupadriveWindowsProductValidation.ps1"
  if [[ "$REINSTALL" == "1" ]]; then
    aws_cmd s3 cp "$ARTIFACT_DIR/Supadrive.exe" "$S3_PREFIX/Supadrive.exe"
    aws_cmd s3 cp "$ARTIFACT_DIR/commit.txt" "$S3_PREFIX/commit.txt"
  fi
}

start_remote() {
  local title="$1"
  local phase="$2"
  local extra="$3"
  local remote_script payload
  remote_script="$(mktemp)"
  cat >"$remote_script" <<EOF
\$ErrorActionPreference = 'Stop'
\$aws = 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe'
if (-not (Test-Path \$aws)) { \$aws = 'aws' }
Remove-Item -Recurse -Force 'D:\\SupadriveBench\\current' -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path 'D:\\SupadriveBench\\current' | Out-Null
& \$aws s3 cp '$S3_PREFIX/' 'D:\\SupadriveBench\\current' --recursive
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\\SupadriveBench\\current\\Run-SupadriveStagingBench.ps1' -Phase $phase -InstallerPath 'D:\\SupadriveBench\\current\\Supadrive.exe' -ReportDir 'D:\\SupadriveBench\\current\\report' -ReportS3Uri '$S3_PREFIX/report' -WaitSeconds 180$extra
EOF
  log "$title"
  payload="$(python3 - "$remote_script" <<'PY'
import json, sys
print(json.dumps({"commands": [open(sys.argv[1], encoding="utf-8").read()]}))
PY
)"
  rm -f "$remote_script"
  aws_cmd ssm send-command \
    --instance-ids "$INSTANCE_ID" \
    --document-name AWS-RunPowerShellScript \
    --comment "$title" \
    --parameters "$payload" \
    --query 'Command.CommandId' \
    --output text
}

wait_remote() {
  local title="$1"
  local command_id="$2"
  if ! aws_cmd ssm wait command-executed --command-id "$command_id" --instance-id "$INSTANCE_ID"; then
    aws_cmd ssm get-command-invocation --command-id "$command_id" --instance-id "$INSTANCE_ID" --query '[Status,StandardErrorContent]' --output text >&2 || true
    fail "$title failed"
  fi
  aws_cmd ssm get-command-invocation --command-id "$command_id" --instance-id "$INSTANCE_ID" --query 'StandardOutputContent' --output text
}

invoke_remote() {
  local title="$1"
  local command_id
  command_id="$(start_remote "$@")"
  wait_remote "$title" "$command_id"
}

wait_watching() {
  local i
  for i in $(seq 1 60); do
    if aws_cmd s3 cp "$S3_PREFIX/report/watching.log" /tmp/supadrive-windows-watching.log >/dev/null 2>&1; then
      if /usr/bin/grep -Fq 'watching=true' /tmp/supadrive-windows-watching.log; then
        log "windows watcher ready"
        return
      fi
    fi
    sleep 2
  done
  fail "Windows watcher did not publish watching.log"
}

download_report() {
  mkdir -p "$LOCAL_REPORT_DIR"
  log "copying Windows report to $LOCAL_REPORT_DIR"
  aws_cmd s3 cp "$S3_PREFIX/report" "$LOCAL_REPORT_DIR/$COMMIT_SHA/$RUN_ID" --recursive
  printf 'supadriveWindowsStagingBenchReport=%s/%s/%s\n' "$LOCAL_REPORT_DIR" "$COMMIT_SHA" "$RUN_ID"
}

[[ -n "$INSTANCE_ID" ]] || fail "set SUPADRIVE_WINDOWS_BENCH_INSTANCE_ID"
[[ -n "$BUCKET" ]] || fail "set SUPADRIVE_WINDOWS_BENCH_BUCKET"
command -v aws >/dev/null || fail "aws CLI is required"

S3_PREFIX="s3://$BUCKET/runs/$COMMIT_SHA/$RUN_ID"
EXPECTED_FILE="supadrive-windows-bench-$COMMIT_SHA-$RUN_ID.txt"
EXPECTED_CONTENT="supadrive windows bench $COMMIT_SHA $RUN_ID"

trap cleanup EXIT
ensure_instance_running

if [[ "$REINSTALL" == "1" ]]; then
  download_artifact
  check_artifact
fi
upload_payload

prepare_extra=""
collect_extra=""
if [[ "$REINSTALL" != "1" ]]; then
  prepare_extra+=" -SkipInstall"
fi
if [[ "$SKIP_RESET" == "1" ]]; then
  collect_extra+=" -SkipReset"
  prepare_extra+=" -SkipReset"
fi

run_collect() {
  local extra="$1"
  local command_id
  if [[ "$SKIP_MAC" == "1" ]]; then
    invoke_remote "Supadrive Windows collect" "Collect" "$extra"
    return
  fi
  extra+=" -ExpectedFileName '$EXPECTED_FILE' -ExpectedContent '$EXPECTED_CONTENT'"
  command_id="$(start_remote "Supadrive Windows collect" "Collect" "$extra")"
  wait_watching
  write_mac_probe
  wait_remote "Supadrive Windows collect" "$command_id"
}

case "$PHASE" in
  prepare)
    invoke_remote "Supadrive Windows prepare" "Prepare" "$prepare_extra"
    ;;
  collect)
    run_collect "$collect_extra"
    ;;
  reset)
    invoke_remote "Supadrive Windows reset" "Reset" ""
    ;;
  full)
    invoke_remote "Supadrive Windows prepare" "Prepare" "$prepare_extra"
    run_collect "$collect_extra"
    if [[ "$SKIP_RESET" != "1" ]]; then
      invoke_remote "Supadrive Windows reset" "Reset" ""
    fi
    ;;
  *)
    fail "unknown phase: $PHASE"
    ;;
esac

download_report
