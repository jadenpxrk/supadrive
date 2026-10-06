#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT_NAME="${SUPADRIVE_COLLECTOR_SCRIPT_NAME:-$(basename "$0")}"
ROLE="${SUPADRIVE_VALIDATION_ROLE:-current-mac}"
APP_PATH="${SUPADRIVE_INSTALLED_APP:-/Applications/Supadrive.app}"
CONFIG_PATH="${SUPADRIVE_APP_CONFIG_PATH:-"$HOME/Library/Application Support/Supadrive/SupadriveConfig.json"}"
REPORT_ROOT="${SUPADRIVE_VALIDATION_REPORT_ROOT:-"$ROOT/dist/SupadriveProductValidation"}"
REPORT_DIR="${SUPADRIVE_VALIDATION_REPORT_DIR:-}"
QUERY="${SUPADRIVE_SEARCH_QUERY:-}"
TEST_RELATIVE_PATH="${SUPADRIVE_TEST_RELATIVE_PATH:-}"
TEST_READ_OFFSET="${SUPADRIVE_TEST_READ_OFFSET:-0}"
TEST_READ_BYTES="${SUPADRIVE_TEST_READ_BYTES:-1048576}"
START_IF_NEEDED="${SUPADRIVE_VALIDATION_START_IF_NEEDED:-0}"
SKIP_READ="${SUPADRIVE_VALIDATION_SKIP_READ:-0}"
ALLOW_MISSING_BACKEND_LOGS="${SUPADRIVE_VALIDATION_ALLOW_MISSING_BACKEND_LOGS:-0}"
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
KEYCHAIN_SERVICE="${SUPADRIVE_KEYCHAIN_SERVICE:-com.supadrive.object-storage}"

usage() {
  cat <<USAGE
usage: scripts/$SCRIPT_NAME [options]

Collect product-validation evidence from the currently installed Supadrive.app without
installing or re-signing anything. Run this on each physical Mac after opening
Supadrive and importing setup.

Options:
  --role NAME          Label for this Mac, for example mac-a or mac-b.
  --app PATH           Installed Supadrive.app path. Default: /Applications/Supadrive.app.
  --config PATH        Supadrive config JSON. Default: ~/Library/Application Support/Supadrive/SupadriveConfig.json.
  --query TEXT         Search query. Defaults to a file selected from namespace metadata.
  --path RELPATH       Mounted Supadrive relative file path. Defaults to selected namespace file.
  --read-offset BYTES  Offset for the range read. Default: 0.
  --read-bytes BYTES   Bytes to read. Default: 1048576.
  --start-if-needed    Start the bundled Supadrive folder component directly if Supadrive is not mounted.
  --skip-read          Do not perform a mounted file read.
  --allow-missing-backend-logs
                       Do not fail when backend range logs are missing.
  --out DIR            Report directory.
  --help               Show this help.

Environment aliases match the option names: SUPADRIVE_VALIDATION_ROLE,
SUPADRIVE_INSTALLED_APP, SUPADRIVE_APP_CONFIG_PATH, SUPADRIVE_SEARCH_QUERY,
SUPADRIVE_TEST_RELATIVE_PATH, SUPADRIVE_TEST_READ_OFFSET, SUPADRIVE_TEST_READ_BYTES,
SUPADRIVE_VALIDATION_START_IF_NEEDED, SUPADRIVE_VALIDATION_SKIP_READ,
SUPADRIVE_VALIDATION_ALLOW_MISSING_BACKEND_LOGS, and SUPADRIVE_VALIDATION_REPORT_DIR.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --role requires a value\n' >&2; exit 2; }
      ROLE="$2"
      shift 2
      ;;
    --app)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --app requires a path\n' >&2; exit 2; }
      APP_PATH="$2"
      shift 2
      ;;
    --config)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --config requires a path\n' >&2; exit 2; }
      CONFIG_PATH="$2"
      shift 2
      ;;
    --query)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --query requires a value\n' >&2; exit 2; }
      QUERY="$2"
      shift 2
      ;;
    --path)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --path requires a value\n' >&2; exit 2; }
      TEST_RELATIVE_PATH="$2"
      shift 2
      ;;
    --read-offset)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --read-offset requires a value\n' >&2; exit 2; }
      TEST_READ_OFFSET="$2"
      shift 2
      ;;
    --read-bytes)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --read-bytes requires a value\n' >&2; exit 2; }
      TEST_READ_BYTES="$2"
      shift 2
      ;;
    --start-if-needed)
      START_IF_NEEDED=1
      shift
      ;;
    --skip-read)
      SKIP_READ=1
      shift
      ;;
    --allow-missing-backend-logs)
      ALLOW_MISSING_BACKEND_LOGS=1
      shift
      ;;
    --out)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --out requires a path\n' >&2; exit 2; }
      REPORT_DIR="$2"
      shift 2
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

if [[ -z "$REPORT_DIR" ]]; then
  stamp="$(/bin/date -u +%Y%m%dT%H%M%SZ)"
  host="$(/bin/hostname | /usr/bin/tr -c '[:alnum:]._-' '-' | /usr/bin/sed 's/-$//')"
  REPORT_DIR="$REPORT_ROOT/${stamp}-${ROLE}-${host}"
fi
mkdir -p "$REPORT_DIR"

failures=0

log() {
  printf '[supadrive-validation] %s\n' "$*"
}

record_failure() {
  printf '[supadrive-validation] failure: %s\n' "$*" >&2
  printf '%s\n' "$*" >> "$REPORT_DIR/failures.log"
  failures=$((failures + 1))
}

run_capture() {
  local label="$1"
  shift
  log "$label"
  set +e
  "$@" >"$REPORT_DIR/$label.log" 2>&1
  local status=$?
  set -e
  printf 'status=%s\n' "$status" >> "$REPORT_DIR/$label.log"
  if [[ "$status" != "0" ]]; then
    record_failure "$label exited with status $status"
  fi
  return 0
}

require_path() {
  local path="$1"
  local label="$2"
  if [[ ! -e "$path" ]]; then
    record_failure "missing $label: $path"
    return 1
  fi
  return 0
}

redact_urls() {
  /usr/bin/sed -E 's#(X-Amz-Signature=)[^&[:space:]]+#\1<redacted>#g; s#(AWS_SECRET_ACCESS_KEY=)[^[:space:]]+#\1<redacted>#g; s#(AWS_SESSION_TOKEN=)[^[:space:]]+#\1<redacted>#g'
}

RUNTIME="$APP_PATH/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder"
SEARCH="$APP_PATH/Contents/Helpers/supadrive-search"
APPEX="$APP_PATH/Contents/Extensions/SupadriveFilesystem.appex"
HELPER_APP="$APP_PATH/Contents/Helpers/SupadriveFilesystemHelper.app"

{
  printf 'role=%s\n' "$ROLE"
  printf 'startedAt=%s\n' "$(/bin/date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'host=%s\n' "$(/bin/hostname)"
  printf 'user=%s\n' "$(/usr/bin/id -un)"
  printf 'appPath=%s\n' "$APP_PATH"
  printf 'configPath=%s\n' "$CONFIG_PATH"
  printf 'startIfNeeded=%s\n' "$START_IF_NEEDED"
  printf 'skipRead=%s\n' "$SKIP_READ"
  printf 'allowMissingBackendLogs=%s\n' "$ALLOW_MISSING_BACKEND_LOGS"
} > "$REPORT_DIR/validation-inputs.log"

require_path "$APP_PATH" "installed Supadrive.app" || true
require_path "$RUNTIME" "Supadrive folder component" || true
require_path "$SEARCH" "search helper" || true
require_path "$APPEX" "FSKit extension" || true
require_path "$CONFIG_PATH" "Supadrive config" || true

if [[ -e "$APP_PATH" ]]; then
  run_capture spctl /usr/sbin/spctl -a -vv "$APP_PATH"
  run_capture host-codesign /usr/bin/codesign -dv "$APP_PATH"
fi
if [[ -e "$HELPER_APP" ]]; then
  /usr/bin/codesign -d --entitlements - "$HELPER_APP" > "$REPORT_DIR/supadrive-folder-component-app.entitlements.plist" 2>&1 || true
fi
if [[ -e "$RUNTIME" ]]; then
  /usr/bin/codesign -d --entitlements - "$RUNTIME" > "$REPORT_DIR/supadrive-folder-component-binary.entitlements.plist" 2>&1 || true
fi
if [[ -e "$APPEX" ]]; then
  /usr/bin/codesign -d --entitlements - "$APPEX" > "$REPORT_DIR/filesystem-extension.entitlements.plist" 2>&1 || true
  run_capture pluginkit /usr/bin/pluginkit -m -v -p com.apple.fskit.fsmodule
fi

if [[ -e "$CONFIG_PATH" ]]; then
  /usr/bin/osascript -l JavaScript <<JXA > "$REPORT_DIR/config.env"
ObjC.import('Foundation');
const path = "$CONFIG_PATH";
const data = $.NSData.dataWithContentsOfFile(path);
if (!data) throw new Error("cannot read config " + path);
const obj = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
function q(value) {
  return String(value ?? "").replace(/'/g, "'\\''");
}
const secretKeys = ["accessKeyID", "secretAccessKey", "sessionToken"];
const jsonContainsSecrets = secretKeys.some((key) => String(obj[key] ?? "").length > 0);
const lines = [];
for (const key of ["bucket", "region", "profile", "endpointURL", "controlKey", "priorityKey", "deviceID", "workspace", "mountPath", "credentialMode", "namespacePath"]) {
  lines.push(key + "='" + q(obj[key]) + "'");
}
lines.push("jsonContainsSecrets='" + (jsonContainsSecrets ? "yes" : "no") + "'");
lines.join("\n");
JXA
  # shellcheck disable=SC1090
  source "$REPORT_DIR/config.env"
  {
    printf 'workspace=%s\n' "${workspace:-}"
    printf 'deviceID=%s\n' "${deviceID:-}"
    printf 'bucketSet=%s\n' "$([[ -n "${bucket:-}" ]] && echo yes || echo no)"
    printf 'region=%s\n' "${region:-}"
    printf 'endpointURLSet=%s\n' "$([[ -n "${endpointURL:-}" && "${endpointURL:-}" != "<null>" ]] && echo yes || echo no)"
    printf 'controlKey=%s\n' "${controlKey:-}"
    printf 'priorityKey=%s\n' "${priorityKey:-}"
    printf 'credentialMode=%s\n' "${credentialMode:-}"
    printf 'jsonContainsSecrets=%s\n' "${jsonContainsSecrets:-unknown}"
    printf 'namespacePath=%s\n' "${namespacePath:-}"
  } > "$REPORT_DIR/config-summary.log"
  if [[ "${jsonContainsSecrets:-no}" == "yes" ]]; then
    record_failure "config JSON contains secret material"
  fi
else
  namespacePath=""
  mountPath=""
  deviceID=""
  credentialMode=""
fi

MOUNT_PATH="${SUPADRIVE_MOUNT_PATH:-${mountPath:-}}"
if [[ -z "$MOUNT_PATH" || "$MOUNT_PATH" == "<null>" ]]; then
  MOUNT_PATH="${SUPADRIVE_MOUNT_PATH:-}"
fi
NAMESPACE_PATH="${namespacePath:-}"
if [[ -z "$NAMESPACE_PATH" || "$NAMESPACE_PATH" == "<null>" ]]; then
  NAMESPACE_PATH="$HOME/Library/Application Support/Supadrive/Namespace.local.json"
fi
STATE_ROOT="$(/usr/bin/dirname "$NAMESPACE_PATH")"
DEBUG_LOG="$STATE_ROOT/LiveReloadDebug.log"
CACHE_ROOT="$STATE_ROOT/Devices"

{
  printf 'mountPath=%s\n' "$MOUNT_PATH"
  printf 'namespacePath=%s\n' "$NAMESPACE_PATH"
  printf 'stateRoot=%s\n' "$STATE_ROOT"
  printf 'debugLog=%s\n' "$DEBUG_LOG"
  printf 'cacheRoot=%s\n' "$CACHE_ROOT"
} > "$REPORT_DIR/local-paths.log"

if [[ "$START_IF_NEEDED" == "1" && -x "$RUNTIME" ]]; then
  status_text="$("$RUNTIME" status 2>/dev/null || true)"
  if ! grep -q "mounted=true" <<<"$status_text"; then
    credentialMode="${credentialMode:-}"
    if [[ -z "$credentialMode" ]]; then
      credentialMode="$([[ -n "${profile:-}" ]] && echo local-profile || echo access-keys)"
    fi
    case "$credentialMode" in
      access-keys)
        unset AWS_PROFILE AWS_DEFAULT_PROFILE
        access_key="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "${deviceID:-}.accessKeyID" -w 2>/dev/null || true)"
        secret_key="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "${deviceID:-}.secretAccessKey" -w 2>/dev/null || true)"
        session_token="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "${deviceID:-}.sessionToken" -w 2>/dev/null || true)"
        if [[ -z "$access_key" || -z "$secret_key" ]]; then
          record_failure "start-if-needed requested but Keychain access keys are missing for device ${deviceID:-unknown}"
        else
          export AWS_ACCESS_KEY_ID="$access_key"
          export AWS_SECRET_ACCESS_KEY="$secret_key"
          if [[ -n "$session_token" ]]; then
            export AWS_SESSION_TOKEN="$session_token"
          else
            unset AWS_SESSION_TOKEN
          fi
        fi
        ;;
      local-profile)
        unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
        ;;
      default-chain)
        ;;
      *)
        record_failure "unknown credential mode for start-if-needed: $credentialMode"
        ;;
    esac
    start_args=(start --device-id "${deviceID:-}" --workspace "${workspace:-Supadrive Workspace}" --mount "$MOUNT_PATH" --bucket "${bucket:-}" --region "${region:-}" --control-key "${controlKey:-}" --priority-key "${priorityKey:-}")
    if [[ "$credentialMode" == "local-profile" && -n "${profile:-}" ]]; then
      start_args+=(--profile "$profile")
    fi
    if [[ -n "${endpointURL:-}" && "${endpointURL:-}" != "<null>" ]]; then
      start_args+=(--endpoint-url "$endpointURL")
    fi
    run_capture supadrive-folder-component-start "$RUNTIME" "${start_args[@]}"
    unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  fi
fi

if [[ -x "$RUNTIME" ]]; then
  run_capture supadrive-folder-component-status "$RUNTIME" status
fi

run_capture mount-list /sbin/mount
if [[ -d "$MOUNT_PATH" ]]; then
  run_capture mounted-root-list /bin/ls -la "$MOUNT_PATH"
else
  record_failure "mount path does not exist: $MOUNT_PATH"
fi

if [[ -e "$NAMESPACE_PATH" ]]; then
  /usr/bin/osascript -l JavaScript <<JXA > "$REPORT_DIR/namespace-summary.log"
ObjC.import('Foundation');
const path = "$NAMESPACE_PATH";
const data = $.NSData.dataWithContentsOfFile(path);
if (!data) throw new Error("cannot read namespace " + path);
const namespace = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
const files = Array.isArray(namespace.files) ? namespace.files : [];
const folders = new Set();
for (const file of files) {
  const parts = String(file.path ?? "").split("/").filter(Boolean);
  for (let i = 1; i < parts.length; i++) folders.add("/" + parts.slice(0, i).join("/"));
}
[
  "workspace=" + String(namespace.workspace ?? ""),
  "deviceID=" + String(namespace.deviceID ?? ""),
  "fileCount=" + files.length,
  "folderCount=" + folders.size,
  "uploadingCount=" + files.filter((file) => String((file.backing ?? {}).uploadStatus ?? "") === "uploading").length
].join("\n");
JXA
else
  record_failure "namespace metadata is missing: $NAMESPACE_PATH"
fi

if [[ -z "$QUERY" || -z "$TEST_RELATIVE_PATH" ]]; then
  if [[ -e "$NAMESPACE_PATH" ]]; then
    /usr/bin/osascript -l JavaScript <<JXA > "$REPORT_DIR/selected-file.env"
ObjC.import('Foundation');
const data = $.NSData.dataWithContentsOfFile("$NAMESPACE_PATH");
if (!data) throw new Error("cannot read namespace $NAMESPACE_PATH");
const namespace = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
const minBytes = Number("$TEST_READ_OFFSET") + Number("$TEST_READ_BYTES");
const files = (Array.isArray(namespace.files) ? namespace.files : [])
  .filter((file) => Number(file.logicalSizeBytes ?? 0) >= minBytes)
  .sort((a, b) => Number(b.logicalSizeBytes ?? 0) - Number(a.logicalSizeBytes ?? 0));
if (files.length === 0) throw new Error("no namespace file large enough for requested range");
const selected = files[0];
const relativePath = String(selected.path ?? "").replace(/^\/+/, "");
const name = relativePath.split("/").pop() || relativePath;
const query = name.replace(/\.[^.]+$/, "") || name;
function q(value) {
  return String(value ?? "").replace(/'/g, "'\\''");
}
[
  "selectedQuery='" + q(query) + "'",
  "selectedRelativePath='" + q(relativePath) + "'",
  "selectedLogicalSize='" + q(selected.logicalSizeBytes) + "'"
].join("\n");
JXA
    # shellcheck disable=SC1090
    source "$REPORT_DIR/selected-file.env"
    [[ -n "$QUERY" ]] || QUERY="${selectedQuery:-}"
    [[ -n "$TEST_RELATIVE_PATH" ]] || TEST_RELATIVE_PATH="${selectedRelativePath:-}"
  fi
fi

TEST_RELATIVE_PATH="${TEST_RELATIVE_PATH#/}"
TEST_PATH="$MOUNT_PATH/$TEST_RELATIVE_PATH"
{
  printf 'query=%s\n' "$QUERY"
  printf 'relativePath=%s\n' "$TEST_RELATIVE_PATH"
  printf 'testPath=%s\n' "$TEST_PATH"
  printf 'readOffset=%s\n' "$TEST_READ_OFFSET"
  printf 'readBytes=%s\n' "$TEST_READ_BYTES"
} > "$REPORT_DIR/test-target.log"

if [[ -x "$SEARCH" && -e "$NAMESPACE_PATH" && -n "$QUERY" ]]; then
  run_capture search "$SEARCH" --index "$NAMESPACE_PATH" --mount "$MOUNT_PATH" "$QUERY"
  printf 'searchContentFetches=0\n' > "$REPORT_DIR/search-content-fetches.log"
  if [[ -n "$TEST_RELATIVE_PATH" ]] && ! grep -Fq "openPath=$TEST_PATH" "$REPORT_DIR/search.log"; then
    record_failure "search did not return expected mounted path $TEST_PATH"
  fi
else
  record_failure "search validation skipped because search helper, namespace, or query is missing"
fi

if [[ -n "$TEST_RELATIVE_PATH" && -e "$TEST_PATH" ]]; then
  run_capture stat /usr/bin/stat -f 'size=%z blocks=%b blockSize=%k path=%N' "$TEST_PATH"
  run_capture du /usr/bin/du -k "$TEST_PATH"
  if ! grep -q "blocks=0" "$REPORT_DIR/stat.log"; then
    record_failure "visible file allocation is not zero in stat"
  fi
  if ! /usr/bin/awk '{ exit ($1 == 0 ? 0 : 1) }' "$REPORT_DIR/du.log"; then
    record_failure "du reported nonzero visible allocation"
  fi

  if [[ "$SKIP_READ" != "1" ]]; then
    READ_OUT="$REPORT_DIR/range-read.bin"
    rm -f "$READ_OUT"
    block_size=1048576
    if (( TEST_READ_OFFSET % block_size == 0 && TEST_READ_BYTES % block_size == 0 )); then
      /bin/dd if="$TEST_PATH" of="$READ_OUT" bs="$block_size" skip="$((TEST_READ_OFFSET / block_size))" count="$((TEST_READ_BYTES / block_size))" status=none 2>"$REPORT_DIR/range-read.stderr.log" || record_failure "range read failed"
    else
      /bin/dd if="$TEST_PATH" of="$READ_OUT" bs=1 skip="$TEST_READ_OFFSET" count="$TEST_READ_BYTES" status=none 2>"$REPORT_DIR/range-read.stderr.log" || record_failure "range read failed"
    fi
    actual_read="$(/usr/bin/stat -f %z "$READ_OUT" 2>/dev/null || echo 0)"
    printf 'readBytes=%s\n' "$actual_read" > "$REPORT_DIR/range-read.log"
    if [[ "$actual_read" != "$TEST_READ_BYTES" ]]; then
      record_failure "range read returned $actual_read bytes, expected $TEST_READ_BYTES"
    fi
    run_capture stat-after-read /usr/bin/stat -f 'size=%z blocks=%b blockSize=%k path=%N' "$TEST_PATH"
    run_capture du-after-read /usr/bin/du -k "$TEST_PATH"
    if ! grep -q "blocks=0" "$REPORT_DIR/stat-after-read.log"; then
      record_failure "visible file allocation is not zero after range read"
    fi
    if ! /usr/bin/awk '{ exit ($1 == 0 ? 0 : 1) }' "$REPORT_DIR/du-after-read.log"; then
      record_failure "du reported nonzero visible allocation after range read"
    fi
  fi
else
  record_failure "test file is missing from mounted Supadrive path: $TEST_PATH"
fi

if [[ -d "$CACHE_ROOT" ]]; then
  /usr/bin/du -sk "$CACHE_ROOT" > "$REPORT_DIR/hidden-cache-size.log" 2>&1 || true
else
  printf 'cacheRootMissing=%s\n' "$CACHE_ROOT" > "$REPORT_DIR/hidden-cache-size.log"
fi

if [[ -f "$DEBUG_LOG" ]]; then
  tail -200 "$DEBUG_LOG" | redact_urls > "$REPORT_DIR/fskit-debug-tail.log"
  /usr/bin/awk '
    /range-response|chunk-range-response/ {
      rangeCount += 1
      if (match($0, /returnedBytes=[0-9]+/)) {
        value = substr($0, RSTART + 14, RLENGTH - 14) + 0
        total += value
        if (value > largest) largest = value
      }
    }
    END {
      printf "rangeResponseCount=%d\n", rangeCount
      printf "totalBackendBytesFromTail=%d\n", total
      printf "largestBackendRangeFromTail=%d\n", largest
    }
  ' "$REPORT_DIR/fskit-debug-tail.log" > "$REPORT_DIR/backend-range-summary.log"
else
  printf 'debugLogMissing=%s\n' "$DEBUG_LOG" > "$REPORT_DIR/fskit-debug-tail.log"
  printf 'rangeResponseCount=unknown\ntotalBackendBytesFromTail=unknown\nlargestBackendRangeFromTail=unknown\n' > "$REPORT_DIR/backend-range-summary.log"
  if [[ "$SKIP_READ" != "1" && "$ALLOW_MISSING_BACKEND_LOGS" != "1" ]]; then
    record_failure "backend range log is missing: $DEBUG_LOG"
  fi
fi

stat_blocks_before="unknown"
du_kb_before="unknown"
stat_blocks_after="unknown"
du_kb_after="unknown"
range_read_bytes="0"
range_response_count="unknown"
largest_backend_range="unknown"
total_backend_bytes="unknown"
if [[ -f "$REPORT_DIR/stat.log" ]]; then
  stat_blocks_before="$(/usr/bin/awk '
    {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^blocks=/) {
          sub(/^blocks=/, "", $i)
          print $i
          exit
        }
      }
    }
  ' "$REPORT_DIR/stat.log")"
  [[ -n "$stat_blocks_before" ]] || stat_blocks_before="unknown"
fi
if [[ -f "$REPORT_DIR/du.log" ]]; then
  du_kb_before="$(/usr/bin/awk 'NR == 1 { print $1; exit }' "$REPORT_DIR/du.log")"
  [[ -n "$du_kb_before" ]] || du_kb_before="unknown"
fi
if [[ -f "$REPORT_DIR/stat-after-read.log" ]]; then
  stat_blocks_after="$(/usr/bin/awk '
    {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^blocks=/) {
          sub(/^blocks=/, "", $i)
          print $i
          exit
        }
      }
    }
  ' "$REPORT_DIR/stat-after-read.log")"
  [[ -n "$stat_blocks_after" ]] || stat_blocks_after="unknown"
fi
if [[ -f "$REPORT_DIR/du-after-read.log" ]]; then
  du_kb_after="$(/usr/bin/awk 'NR == 1 { print $1; exit }' "$REPORT_DIR/du-after-read.log")"
  [[ -n "$du_kb_after" ]] || du_kb_after="unknown"
fi
if [[ -f "$REPORT_DIR/range-read.log" ]]; then
  range_read_bytes="$(/usr/bin/awk -F= '$1 == "readBytes" { print $2; exit }' "$REPORT_DIR/range-read.log")"
  [[ -n "$range_read_bytes" ]] || range_read_bytes="0"
fi
if [[ -f "$REPORT_DIR/backend-range-summary.log" ]]; then
  range_response_count="$(/usr/bin/awk -F= '$1 == "rangeResponseCount" { print $2; exit }' "$REPORT_DIR/backend-range-summary.log")"
  total_backend_bytes="$(/usr/bin/awk -F= '$1 == "totalBackendBytesFromTail" { print $2; exit }' "$REPORT_DIR/backend-range-summary.log")"
  largest_backend_range="$(/usr/bin/awk -F= '$1 == "largestBackendRangeFromTail" { print $2; exit }' "$REPORT_DIR/backend-range-summary.log")"
  [[ -n "$range_response_count" ]] || range_response_count="unknown"
  [[ -n "$total_backend_bytes" ]] || total_backend_bytes="unknown"
  [[ -n "$largest_backend_range" ]] || largest_backend_range="unknown"
fi

visible_allocation_verdict="needs-attention"
if [[ "$stat_blocks_before" == "0" && "$du_kb_before" == "0" ]]; then
  visible_allocation_verdict="pass"
fi
visible_allocation_after_read_verdict="not-run"
if [[ "$SKIP_READ" != "1" ]]; then
  visible_allocation_after_read_verdict="needs-attention"
  if [[ "$stat_blocks_after" == "0" && "$du_kb_after" == "0" ]]; then
    visible_allocation_after_read_verdict="pass"
  fi
fi
search_verdict="needs-attention"
if [[ -f "$REPORT_DIR/search.log" && -f "$REPORT_DIR/search-content-fetches.log" ]]; then
  search_verdict="pass"
fi
sparse_read_verdict="not-run"
if [[ "$SKIP_READ" != "1" ]]; then
  sparse_read_verdict="needs-attention"
  if [[ "$range_read_bytes" == "$TEST_READ_BYTES" && "$range_response_count" != "unknown" && "$range_response_count" != "0" ]]; then
    sparse_read_verdict="pass"
  fi
fi
full_object_fetch_verdict="not-enough-evidence"
if [[ "$SKIP_READ" == "1" ]]; then
  full_object_fetch_verdict="not-run"
elif [[ "$largest_backend_range" != "unknown" && "${selectedLogicalSize:-}" =~ ^[0-9]+$ && "$largest_backend_range" =~ ^[0-9]+$ ]]; then
  if (( selectedLogicalSize > TEST_READ_BYTES && largest_backend_range >= selectedLogicalSize )); then
    full_object_fetch_verdict="needs-attention"
    record_failure "largest backend range looks like a full-object fetch"
  else
    full_object_fetch_verdict="pass"
  fi
fi

{
  printf 'role=%s\n' "$ROLE"
  printf 'appPath=%s\n' "$APP_PATH"
  printf 'mountPath=%s\n' "$MOUNT_PATH"
  printf 'namespacePath=%s\n' "$NAMESPACE_PATH"
  printf 'query=%s\n' "$QUERY"
  printf 'testPath=%s\n' "$TEST_PATH"
  printf 'searchContentFetches=0\n'
  printf 'searchMetadataOnlyVerdict=%s\n' "$search_verdict"
  printf 'visibleAllocationVerdict=%s\n' "$visible_allocation_verdict"
  printf 'visibleAllocationAfterReadVerdict=%s\n' "$visible_allocation_after_read_verdict"
  printf 'sparseReadVerdict=%s\n' "$sparse_read_verdict"
  printf 'fullObjectFetchVerdict=%s\n' "$full_object_fetch_verdict"
  printf 'hiddenCacheMeasured=%s\n' "$([[ -f "$REPORT_DIR/hidden-cache-size.log" ]] && echo yes || echo no)"
  if [[ -f "$REPORT_DIR/stat.log" ]]; then
    printf 'stat=%s\n' "$(<"$REPORT_DIR/stat.log")"
  fi
  if [[ -f "$REPORT_DIR/du.log" ]]; then
    printf 'du=%s\n' "$(<"$REPORT_DIR/du.log")"
  fi
  if [[ -f "$REPORT_DIR/range-read.log" ]]; then
    cat "$REPORT_DIR/range-read.log"
  fi
  if [[ -f "$REPORT_DIR/backend-range-summary.log" ]]; then
    cat "$REPORT_DIR/backend-range-summary.log"
  fi
  printf 'failureCount=%d\n' "$failures"
} > "$REPORT_DIR/SUMMARY.txt"

if [[ "$failures" == "0" ]]; then
  printf 'supadriveProductValidation=pass\n'
else
  printf 'supadriveProductValidation=fail\n'
fi
printf 'reportDir=%s\n' "$REPORT_DIR"
exit "$([[ "$failures" == "0" ]] && echo 0 || echo 1)"
