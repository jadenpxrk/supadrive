#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/test_supadrive_windows_staging_bench.sh"
COLLECTOR="$ROOT/scripts/windows/Collect-SupadriveWindowsProductValidation.ps1"
RUNNER="$ROOT/scripts/windows/Run-SupadriveStagingBench.ps1"
WORKFLOW="$ROOT/.github/workflows/windows-ci.yml"
STACK="$ROOT/infra/lib/supadrive-windows-bench-stack.ts"

require_literal() {
  local literal="$1"
  local file="$2"
  if ! /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'missing Windows bench marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'rejected Windows bench marker leaked in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

bash -n "$SCRIPT"

require_literal 'SUPADRIVE_WINDOWS_BENCH_INSTANCE_ID' "$SCRIPT"
require_literal 'SUPADRIVE_WINDOWS_BENCH_BUCKET' "$SCRIPT"
require_literal 'Supadrive-Windows-$COMMIT_SHA' "$SCRIPT"
require_literal 'apiBaseURL=https://api.staging.supadrive.app' "$SCRIPT"
require_literal 'AWS-RunPowerShellScript' "$SCRIPT"
require_literal 'ec2 start-instances' "$SCRIPT"
require_literal 'ec2 stop-instances' "$SCRIPT"
require_literal 'supadrive:stop-after' "$SCRIPT"
require_literal 'RUN_ID' "$SCRIPT"
require_literal 'remove_mac_probe' "$SCRIPT"
require_literal 'uuid4' "$SCRIPT"
require_literal 'SkipInstall' "$SCRIPT"
require_literal 'write_mac_probe' "$SCRIPT"
require_literal 'dist/SupadriveWindowsStagingBench' "$SCRIPT"
forbid_literal 'http://127.0.0.1:8080' "$SCRIPT"
forbid_literal 'pnpm --filter supadrive-desktop dev' "$SCRIPT"

require_literal 'hiddenCache=not-present' "$COLLECTOR"
require_literal 'windowsWrites=skipped' "$COLLECTOR"
require_literal 's3 range response' "$COLLECTOR"
require_literal 'stream.Seek' "$COLLECTOR"
require_literal 'already existed in the Space before this run' "$COLLECTOR"

require_literal 'watching.log' "$RUNNER"
require_literal 'SkipInstall' "$RUNNER"
require_literal '/VERYSILENT' "$RUNNER"
require_literal 'restore a staging session' "$RUNNER"
require_literal 'live WinFsp mount' "$RUNNER"
require_literal 'sessionPreserved=true' "$RUNNER"

require_literal 'Supadrive-Windows-${{ github.sha }}' "$WORKFLOW"
require_literal 'supadrive:stop-after' "$STACK"
require_literal 'Duration.minutes(15)' "$STACK"
require_literal 'AmazonSSMManagedInstanceCore' "$STACK"
forbid_literal '10.20.0.0/16' "$STACK"

printf 'supadriveWindowsStagingBench=scripted\n'
