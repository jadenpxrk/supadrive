#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_APP="${SUPADRIVE_DEVELOPER_ID_APP:-"$ROOT/dist/SupadriveDeveloperIDApp/Supadrive.app"}"
DIST_PKG="${SUPADRIVE_DEVELOPER_ID_PKG:-}"
INSTALLED_APP="${SUPADRIVE_INSTALLED_APP:-/Applications/Supadrive.app}"
APP_ID="com.jaehyeongpark.supadrive"
FSKIT_ID="com.jaehyeongpark.supadrive.filesystem"
FSKIT_POINT="com.apple.fskit.fsmodule"
LEGACY_FSKIT_IDS=(
  "dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe"
  "dev.supadrive.fskit.runtime-probe"
)
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
CONFIG_PATH="${SUPADRIVE_APP_CONFIG_PATH:-"$HOME/Library/Application Support/Supadrive/SupadriveConfig.json"}"
MOUNT_PATH="${SUPADRIVE_MOUNT_PATH:-}"
QUERY="${SUPADRIVE_SEARCH_QUERY:-}"
TEST_RELATIVE_PATH="${SUPADRIVE_TEST_RELATIVE_PATH:-}"
TEST_READ_OFFSET="${SUPADRIVE_TEST_READ_OFFSET:-0}"
TEST_READ_BYTES="${SUPADRIVE_TEST_READ_BYTES:-1048576}"
RUNTIME_DATA_ROOT="${SUPADRIVE_RUNTIME_DATA_ROOT:-"$HOME/Library/Containers/$FSKIT_ID/Data/Library/Application Support/Supadrive"}"
STATE_PATH="$RUNTIME_DATA_ROOT/RuntimeState.json"
NAMESPACE_PATH="$RUNTIME_DATA_ROOT/Namespace.local.json"
CACHE_ROOT="$RUNTIME_DATA_ROOT/Devices"
REPORT_DIR="${SUPADRIVE_VALIDATION_REPORT_DIR:-"$ROOT/dist/SupadriveDeveloperIDValidation"}"
ALLOW_UNNOTARIZED="${SUPADRIVE_ALLOW_UNNOTARIZED:-0}"
SKIP_INSTALL="${SUPADRIVE_SKIP_INSTALL:-0}"
ALLOW_REPO_HELPER_PATHS="${SUPADRIVE_ALLOW_REPO_HELPER_PATHS:-0}"

mkdir -p "$REPORT_DIR"

log() {
  printf '[supadrive-validate] %s\n' "$*"
}

fail() {
  printf '[supadrive-validate] error: %s\n' "$*" >&2
  exit 1
}

run_capture() {
  local label="$1"
  shift
  log "$label"
  "$@" 2>&1 | tee "$REPORT_DIR/$label.log"
}

run_admin_installer() {
  local pkg="$1"
  local log_file="$REPORT_DIR/installer.log"
  local timeout_seconds="${SUPADRIVE_ADMIN_INSTALLER_TIMEOUT:-120}"
  : > "$log_file"
  /usr/bin/osascript - "$pkg" >"$log_file" 2>&1 <<'APPLESCRIPT' &
on run argv
  do shell script "/usr/sbin/installer -pkg " & quoted form of item 1 of argv & " -target /" with administrator privileges
end run
APPLESCRIPT
  local installer_pid="$!"
  local elapsed=0
  while /bin/kill -0 "$installer_pid" 2>/dev/null; do
    if (( elapsed >= timeout_seconds )); then
      /bin/kill "$installer_pid" 2>/dev/null || true
      sleep 1
      /bin/kill -9 "$installer_pid" 2>/dev/null || true
      fail "admin installer did not complete within ${timeout_seconds}s. Approve the macOS installer authorization prompt, or rerun from Terminal with SUPADRIVE_USE_SUDO_INSTALLER=1. Log: $log_file"
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  if ! wait "$installer_pid"; then
    /bin/cat "$log_file"
    fail "admin installer failed. Approve the macOS installer authorization prompt, or rerun from Terminal with SUPADRIVE_USE_SUDO_INSTALLER=1. Log: $log_file"
  fi
  /bin/cat "$log_file"
}

require_file() {
  [[ -e "$1" ]] || fail "missing $2: $1"
}

plist_has() {
  local file="$1"
  local pattern="$2"
  grep -q "$pattern" "$file"
}

require_file "$DIST_APP" "Developer ID app"
if [[ -n "$DIST_PKG" ]]; then
  require_file "$DIST_PKG" "Developer ID pkg"
fi
require_file "$DIST_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder" "Supadrive folder component"
require_file "$DIST_APP/Contents/Helpers/supadrive-sync" "sync helper"
require_file "$DIST_APP/Contents/Helpers/supadrive-search" "search helper"
require_file "$DIST_APP/Contents/Helpers/supadrive-ingest-namespace" "metadata helper"
require_file "$DIST_APP/Contents/Extensions/SupadriveFilesystem.appex" "FSKit extension"
require_file "$DIST_APP/Contents/PlugIns/SupadriveFinderSync.appex" "Finder Sync extension"
require_file "$CONFIG_PATH" "local Supadrive config"
if [[ -e "$DIST_APP/Contents/Helpers/supadrive-fskit-runtime" ]]; then
  fail "packaged app still contains ambiguous top-level supadrive-fskit-runtime; Supadrive folder component must live inside SupadriveFilesystemHelper.app"
fi
if [[ -e "$DIST_APP/Contents/Helpers/SupadriveFolder" ]]; then
  fail "packaged app still contains ambiguous top-level SupadriveFolder; Supadrive folder component must be SupadriveFilesystemHelper.app"
fi
for proof_helper in \
  "$DIST_APP/Contents/Helpers/supadrive-fskit-sync-proof" \
  "$DIST_APP/Contents/Helpers/supadrive-fskit-search-proof" \
  "$DIST_APP/Contents/Helpers/supadrive-fskit-ingest-namespace" \
  "$DIST_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-fskit-sync-proof"
do
  if [[ -e "$proof_helper" ]]; then
    fail "packaged app still contains proof-named helper: $proof_helper"
  fi
done
if [[ -e "$DIST_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-fskit-runtime" ]]; then
  fail "packaged app still contains legacy filesystem alias: SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-fskit-runtime"
fi

RUNTIME="$INSTALLED_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder"
RUNTIME_AGENT="$INSTALLED_APP/Contents/Helpers/SupadriveFilesystemHelper.app"
SEARCH="$INSTALLED_APP/Contents/Helpers/supadrive-search"
APPEX="$INSTALLED_APP/Contents/Extensions/SupadriveFilesystem.appex"
TEST_PATH="$MOUNT_PATH/$TEST_RELATIVE_PATH"

log "stopping any existing Supadrive folder component before install"
if [[ -x "$RUNTIME" ]]; then
  "$RUNTIME" stop >/tmp/supadrive-folder-component-stop.log 2>&1 || true
  cp /tmp/supadrive-folder-component-stop.log "$REPORT_DIR/preinstall-supadrive-folder-component-stop.log" || true
fi
log "stopping stale Supadrive sync watchers"
/usr/bin/killall supadrive-sync >> "$REPORT_DIR/preinstall-sync-watchers-stop.log" 2>&1 || true

log "quitting Supadrive app if running"
/usr/bin/osascript -e 'tell application id "com.jaehyeongpark.supadrive" to quit' >/tmp/supadrive-app-quit.log 2>&1 || true
cp /tmp/supadrive-app-quit.log "$REPORT_DIR/preinstall-app-quit.log" || true
sleep 1

if [[ "$SKIP_INSTALL" == "1" ]]; then
  log "skipping install; validating already installed Supadrive.app at $INSTALLED_APP"
elif [[ -n "$DIST_PKG" ]]; then
  log "installing packaged Supadrive.pkg to /"
  if [[ "${SUPADRIVE_USE_ADMIN_INSTALLER:-0}" == "1" ]]; then
    log "installer"
    run_admin_installer "$DIST_PKG"
  elif [[ "${SUPADRIVE_USE_SUDO_INSTALLER:-0}" == "1" ]]; then
    run_capture installer /usr/bin/sudo /usr/sbin/installer -pkg "$DIST_PKG" -target /
  else
    if [[ "$(/usr/bin/id -u)" != "0" ]]; then
      fail "package install requires root. Rerun with SUPADRIVE_USE_ADMIN_INSTALLER=1 for a macOS authorization prompt, SUPADRIVE_USE_SUDO_INSTALLER=1 from Terminal, or run the script as root."
    fi
    run_capture installer /usr/sbin/installer -pkg "$DIST_PKG" -target /
  fi
else
  log "installing packaged Supadrive.app to $INSTALLED_APP"
  rm -rf "$INSTALLED_APP"
  /usr/bin/ditto "$DIST_APP" "$INSTALLED_APP"
  /usr/bin/xattr -dr com.apple.quarantine "$INSTALLED_APP" 2>/dev/null || true
fi

require_file "$RUNTIME" "installed Supadrive folder component"
require_file "$SEARCH" "installed search helper"
require_file "$APPEX" "installed FSKit extension"

if [[ -n "$DIST_PKG" ]]; then
  {
    printf 'path=/Volumes\n'
    printf 'exists=%s\n' "$([[ -e /Volumes ]] && echo yes || echo no)"
    printf 'directory=%s\n' "$([[ -d /Volumes ]] && echo yes || echo no)"
    printf 'policy=dynamic-/Volumes/<filespace>\n'
    if [[ -n "${MOUNT_PATH}" ]]; then
      printf 'configuredMountPath=%s\n' "$MOUNT_PATH"
      printf 'configuredExists=%s\n' "$([[ -e "$MOUNT_PATH" ]] && echo yes || echo no)"
    fi
  } > "$REPORT_DIR/volumes-supadrive.log"
  [[ -d /Volumes ]] || fail "/Volumes is unavailable for Supadrive filespace mounts"
  if [[ -n "${MOUNT_PATH}" ]]; then
    [[ -d "$MOUNT_PATH" ]] || fail "configured mount path $MOUNT_PATH is not a directory"
    [[ ! -L "$MOUNT_PATH" ]] || fail "configured mount path $MOUNT_PATH is a symlink; expected a real mount directory"
  fi
fi

log "spctl"
set +e
/usr/sbin/spctl -a -vv "$INSTALLED_APP" 2>&1 | tee "$REPORT_DIR/spctl.log"
spctl_status="${PIPESTATUS[0]}"
set -e
if [[ "$spctl_status" != "0" ]]; then
  if [[ "$ALLOW_UNNOTARIZED" == "1" ]] && grep -q "Unnotarized Developer ID" "$REPORT_DIR/spctl.log"; then
    log "allowing unnotarized Developer ID app for local validation only"
  else
    fail "Gatekeeper assessment failed for $INSTALLED_APP. See $REPORT_DIR/spctl.log"
  fi
fi
run_capture host-codesign /usr/bin/codesign -dv "$INSTALLED_APP"
for entitlements_file in "$REPORT_DIR/host.entitlements.plist" "$REPORT_DIR/runtime.entitlements.plist" "$REPORT_DIR/appex.entitlements.plist"; do
  rm -f "$entitlements_file"
  touch "$entitlements_file"
done
/usr/bin/codesign -d --entitlements - "$INSTALLED_APP" > "$REPORT_DIR/host.entitlements.plist" 2>&1 || true
/usr/bin/codesign -d --entitlements - "$RUNTIME_AGENT" > "$REPORT_DIR/runtime.entitlements.plist" 2>&1 || true
/usr/bin/codesign -d --entitlements - "$RUNTIME" > "$REPORT_DIR/runtime-binary.entitlements.plist" 2>&1 || true
if [[ -e "$INSTALLED_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-fskit-runtime" ]]; then
  fail "installed app still contains legacy filesystem alias"
fi
/usr/bin/codesign -d --entitlements - "$APPEX" > "$REPORT_DIR/appex.entitlements.plist" 2>&1 || true

if plist_has "$REPORT_DIR/host.entitlements.plist" "com.apple.application-identifier"; then
  require_file "$INSTALLED_APP/Contents/embedded.provisionprofile" "host app embedded provisioning profile"
  strings "$INSTALLED_APP/Contents/embedded.provisionprofile" > "$REPORT_DIR/host-profile-strings.log"
  if ! grep -q "ProvisionsAllDevices" "$REPORT_DIR/host-profile-strings.log"; then
    fail "host app has application-identifier but its embedded profile is not a Developer ID all-devices profile"
  fi
fi
plist_has "$REPORT_DIR/runtime.entitlements.plist" "$TEAM_ID" || fail "Supadrive folder component app missing team identifier"
plist_has "$REPORT_DIR/runtime.entitlements.plist" "com.apple.application-identifier" || fail "Supadrive folder component app missing application identifier"
plist_has "$REPORT_DIR/runtime-binary.entitlements.plist" "$TEAM_ID" || fail "Supadrive folder component executable missing team identifier"
plist_has "$REPORT_DIR/runtime-binary.entitlements.plist" "com.apple.application-identifier" || fail "Supadrive folder component executable missing application identifier"
plist_has "$REPORT_DIR/appex.entitlements.plist" "$TEAM_ID" || fail "FSKit appex missing team identifier"
plist_has "$REPORT_DIR/appex.entitlements.plist" "com.apple.developer.fskit.fsmodule" || fail "FSKit appex missing public FSKit entitlement"
if plist_has "$REPORT_DIR/appex.entitlements.plist" "com.apple.application-identifier"; then
  require_file "$APPEX/Contents/embedded.provisionprofile" "FSKit appex embedded provisioning profile"
  strings "$APPEX/Contents/embedded.provisionprofile" > "$REPORT_DIR/appex-profile-strings.log"
  if ! grep -q "ProvisionsAllDevices" "$REPORT_DIR/appex-profile-strings.log"; then
    fail "FSKit appex has application-identifier but its embedded profile is not a Developer ID all-devices profile"
  fi
fi

log "resetting local FSKit/ExtensionKit dev-loop state before PluginKit registration"
/usr/bin/killall -9 pkd pluginkit fskit_agent fskitd extensionkitservice >> "$REPORT_DIR/fskit-reset.log" 2>&1 || true
sleep 1

log "registering installed FSKit extension with PluginKit"
/usr/bin/pluginkit -a "$APPEX" >/tmp/supadrive-pluginkit-register.log 2>&1 || true
/usr/bin/pluginkit -e use -i "$FSKIT_ID" -p "$FSKIT_POINT" >>/tmp/supadrive-pluginkit-register.log 2>&1 || true
cp /tmp/supadrive-pluginkit-register.log "$REPORT_DIR/pluginkit-register.log" || true
run_capture pluginkit /usr/bin/pluginkit -m -v -p "$FSKIT_POINT"
{
  grep -F "$FSKIT_ID" "$REPORT_DIR/pluginkit.log" | grep -Fv "$INSTALLED_APP/Contents/Extensions/SupadriveFilesystem.appex" || true
  for legacy_id in "${LEGACY_FSKIT_IDS[@]}"; do
    grep -F "$legacy_id" "$REPORT_DIR/pluginkit.log" || true
  done
} > "$REPORT_DIR/stale-pluginkit-lines.log"
if [[ -s "$REPORT_DIR/stale-pluginkit-lines.log" ]]; then
  log "unregistering stale Supadrive FSKit registrations"
  while IFS= read -r stale_line; do
    stale_path="${stale_line##*$'\t'}"
    if [[ -n "$stale_path" && "$stale_path" != "$stale_line" ]]; then
      printf '%s\n' "$stale_path" >> "$REPORT_DIR/stale-pluginkit-unregistered.log"
      /usr/bin/pluginkit -r "$stale_path" >> "$REPORT_DIR/stale-pluginkit-unregistered.log" 2>&1 || true
    fi
  done < "$REPORT_DIR/stale-pluginkit-lines.log"
  /usr/bin/pluginkit -a "$APPEX" >> "$REPORT_DIR/pluginkit-register.log" 2>&1 || true
  /usr/bin/pluginkit -e use -i "$FSKIT_ID" -p "$FSKIT_POINT" >> "$REPORT_DIR/pluginkit-register.log" 2>&1 || true
  run_capture pluginkit-after-stale-cleanup /usr/bin/pluginkit -m -v -p "$FSKIT_POINT"
  cp "$REPORT_DIR/pluginkit-after-stale-cleanup.log" "$REPORT_DIR/pluginkit.log"
fi
if ! grep -q "$INSTALLED_APP/Contents/Extensions/SupadriveFilesystem.appex" "$REPORT_DIR/pluginkit.log"; then
  fail "PluginKit does not point at installed Supadrive FSKit extension: $INSTALLED_APP"
fi

log "launching installed Supadrive.app"
MENU_LOG="$HOME/Library/Application Support/Supadrive/MenuApp.log"
if [[ -f "$MENU_LOG" ]]; then
  cp "$MENU_LOG" "$REPORT_DIR/MenuApp.before-validation.log" || true
  : > "$MENU_LOG"
fi
/usr/bin/open -a "$INSTALLED_APP"
sleep 4
if ! /bin/ps -axo args | grep -F "$INSTALLED_APP/Contents/MacOS/Supadrive" | grep -v grep >"$REPORT_DIR/app-process.log"; then
  fail "installed Supadrive.app did not stay running"
fi

if [[ -f "$MENU_LOG" ]]; then
  tail -80 "$MENU_LOG" > "$REPORT_DIR/menu-app-tail.log"
  if [[ "$ALLOW_REPO_HELPER_PATHS" != "1" ]] && grep -q "/Programming/supadrive/" "$REPORT_DIR/menu-app-tail.log"; then
    fail "MenuApp log still references repo helper paths"
  fi
fi

log "starting installed Supadrive folder component directly with saved config values"
CONFIG_EXPORTS="$REPORT_DIR/config.env"
/usr/bin/osascript -l JavaScript <<JXA > "$CONFIG_EXPORTS"
ObjC.import('Foundation');
const app = Application.currentApplication();
app.includeStandardAdditions = true;
const path = "$CONFIG_PATH";
const data = $.NSData.dataWithContentsOfFile(path);
if (!data) throw new Error("cannot read config " + path);
const obj = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
function q(value) {
  return String(value ?? "").replace(/'/g, "'\\''");
}
const lines = [];
for (const key of ["bucket", "region", "profile", "endpointURL", "controlKey", "priorityKey", "deviceID", "workspace", "mountPath", "credentialMode"]) {
  lines.push(key + "='" + q(obj[key]) + "'");
}
const secretKeys = ["accessKeyID", "secretAccessKey", "sessionToken"];
const jsonContainsSecrets = secretKeys.some((key) => String(obj[key] ?? "").length > 0);
lines.push("jsonContainsSecrets='" + (jsonContainsSecrets ? "yes" : "no") + "'");
lines.join("\n");
JXA
# shellcheck disable=SC1090
source "$CONFIG_EXPORTS"
if [[ "${jsonContainsSecrets:-no}" == "yes" ]]; then
  fail "config JSON contains secret material; credentials must be stored in Keychain or an external credential chain"
fi
[[ -n "${bucket:-}" ]] || fail "config bucket is empty"
[[ -n "${region:-}" ]] || fail "config region is empty"
[[ -n "${controlKey:-}" ]] || fail "config controlKey is empty"
[[ -n "${priorityKey:-}" ]] || fail "config priorityKey is empty"
[[ -n "${deviceID:-}" ]] || fail "config deviceID is empty"
[[ -n "${workspace:-}" ]] || workspace="supadrive-workspace"
[[ -n "${mountPath:-}" ]] || mountPath="$MOUNT_PATH"
MOUNT_PATH="$mountPath"
TEST_PATH="$MOUNT_PATH/$TEST_RELATIVE_PATH"

credentialMode="${credentialMode:-}"
if [[ -z "$credentialMode" ]]; then
  if [[ -n "${profile:-}" ]]; then
    credentialMode="local-profile"
  else
    credentialMode="access-keys"
  fi
fi
KEYCHAIN_SERVICE="${SUPADRIVE_KEYCHAIN_SERVICE:-com.supadrive.object-storage}"
case "$credentialMode" in
  access-keys)
    log "using Keychain-backed object storage credentials"
    unset AWS_PROFILE AWS_DEFAULT_PROFILE
    keychain_access_key="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$deviceID.accessKeyID" -w 2>/dev/null || true)"
    keychain_secret_key="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$deviceID.secretAccessKey" -w 2>/dev/null || true)"
    keychain_session_token="$(/usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$deviceID.sessionToken" -w 2>/dev/null || true)"
    [[ -n "$keychain_access_key" ]] || fail "missing Keychain access key for device $deviceID"
    [[ -n "$keychain_secret_key" ]] || fail "missing Keychain secret key for device $deviceID"
    export AWS_ACCESS_KEY_ID="$keychain_access_key"
    export AWS_SECRET_ACCESS_KEY="$keychain_secret_key"
    if [[ -n "$keychain_session_token" ]]; then
      export AWS_SESSION_TOKEN="$keychain_session_token"
    else
      unset AWS_SESSION_TOKEN
    fi
    profile=""
    ;;
  local-profile)
    log "using local AWS profile from config"
    [[ -n "${profile:-}" ]] || fail "credentialMode is local-profile but config profile is empty"
    unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
    ;;
  default-chain)
    log "using default AWS credential chain"
    profile=""
    ;;
  *)
    fail "unknown credentialMode: $credentialMode"
    ;;
esac
{
  printf 'credentialMode=%s\n' "$credentialMode"
  printf 'jsonContainsSecrets=%s\n' "$jsonContainsSecrets"
  printf 'keychainService=%s\n' "$KEYCHAIN_SERVICE"
  printf 'profileSet=%s\n' "$([[ -n "${profile:-}" ]] && echo yes || echo no)"
} > "$REPORT_DIR/credential-mode.log"

"$RUNTIME" stop >/tmp/supadrive-installed-folder-component-stop.log 2>&1 || true
cp /tmp/supadrive-installed-folder-component-stop.log "$REPORT_DIR/installed-supadrive-folder-component-stop-before-start.log" || true

start_args=(
  start
  --device-id "$deviceID"
  --workspace "$workspace"
  --mount "$MOUNT_PATH"
  --bucket "$bucket"
  --region "$region"
  --control-key "$controlKey"
  --priority-key "$priorityKey"
)
if [[ "$credentialMode" == "local-profile" && -n "${profile:-}" ]]; then
  start_args+=(--profile "$profile")
fi
if [[ -n "${endpointURL:-}" && "$endpointURL" != "<null>" ]]; then
  start_args+=(--endpoint-url "$endpointURL")
fi
log "supadrive-folder-component-start"
set +e
"$RUNTIME" "${start_args[@]}" 2>&1 | tee "$REPORT_DIR/supadrive-folder-component-start.log"
start_status="${PIPESTATUS[0]}"
set -e
if [[ "$start_status" != "0" ]]; then
  if grep -q "Module $FSKIT_ID is disabled" "$REPORT_DIR/supadrive-folder-component-start.log"; then
    fail "Supadrive Folder is installed but its FSKit module is disabled. Enable Supadrive in System Settings → General → Login Items & Extensions → File System Extensions, then rerun validation."
  fi
  fail "Supadrive folder component failed to start. See $REPORT_DIR/supadrive-folder-component-start.log"
fi

run_capture supadrive-folder-component-status "$RUNTIME" status
if ! grep -q "mounted=true" "$REPORT_DIR/supadrive-folder-component-status.log"; then
  fail "Supadrive folder component status did not report mounted=true"
fi
if ! grep -q "$INSTALLED_APP/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-sync" "$REPORT_DIR/supadrive-folder-component-status.log"; then
  fail "Supadrive folder component watcher command is not using installed app component"
fi

run_capture mounted-files /bin/ls -la "$MOUNT_PATH"
if [[ -z "$QUERY" || -z "$TEST_RELATIVE_PATH" ]]; then
  log "selecting validation file from local namespace metadata"
  SELECTED_TARGET="$REPORT_DIR/selected-validation-file.env"
  /usr/bin/osascript -l JavaScript <<JXA > "$SELECTED_TARGET"
ObjC.import('Foundation');
const data = $.NSData.dataWithContentsOfFile("$NAMESPACE_PATH");
if (!data) throw new Error("cannot read namespace $NAMESPACE_PATH");
const namespace = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
const minBytes = Number("$TEST_READ_OFFSET") + Number("$TEST_READ_BYTES");
const files = Array.isArray(namespace.files) ? namespace.files : [];
let selected = files.find((file) => Number(file.logicalSizeBytes ?? 0) >= minBytes);
if (!selected) throw new Error("namespace has no file large enough for the requested range read; set SUPADRIVE_SEARCH_QUERY/SUPADRIVE_TEST_RELATIVE_PATH or lower SUPADRIVE_TEST_READ_BYTES");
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
  source "$SELECTED_TARGET"
  if [[ -z "$QUERY" ]]; then
    QUERY="$selectedQuery"
  fi
  if [[ -z "$TEST_RELATIVE_PATH" ]]; then
    TEST_RELATIVE_PATH="$selectedRelativePath"
  fi
  TEST_PATH="$MOUNT_PATH/$TEST_RELATIVE_PATH"
  {
    printf 'query=%s\n' "$QUERY"
    printf 'relativePath=%s\n' "$TEST_RELATIVE_PATH"
    printf 'logicalSize=%s\n' "${selectedLogicalSize:-unknown}"
  } > "$REPORT_DIR/selected-validation-file.log"
fi
[[ -n "$QUERY" ]] || fail "search query is empty and no validation file could be selected"
[[ -n "$TEST_RELATIVE_PATH" ]] || fail "test path is empty and no validation file could be selected"
run_capture search "$SEARCH" --index "$NAMESPACE_PATH" --mount "$MOUNT_PATH" "$QUERY"
if ! grep -q "openPath=$TEST_PATH" "$REPORT_DIR/search.log"; then
  fail "search did not return expected mounted path $TEST_PATH"
fi

run_capture stat /usr/bin/stat -f 'size=%z blocks=%b blockSize=%k path=%N' "$TEST_PATH"
run_capture du /usr/bin/du -k "$TEST_PATH"
if ! grep -q "blocks=0" "$REPORT_DIR/stat.log"; then
  fail "visible file allocation is not zero in stat"
fi
if ! awk '{ exit ($1 == 0 ? 0 : 1) }' "$REPORT_DIR/du.log"; then
  fail "du reported nonzero visible allocation"
fi

READ_OUT="$REPORT_DIR/range-read.bin"
/bin/rm -f "$READ_OUT"
log "reading $TEST_READ_BYTES bytes at offset $TEST_READ_OFFSET from mounted file"
/bin/dd if="$TEST_PATH" of="$READ_OUT" bs=1 skip="$TEST_READ_OFFSET" count="$TEST_READ_BYTES" status=none
actual_read="$(/usr/bin/stat -f %z "$READ_OUT")"
printf 'readBytes=%s\n' "$actual_read" | tee "$REPORT_DIR/range-read.log"
[[ "$actual_read" == "$TEST_READ_BYTES" ]] || fail "range read returned $actual_read bytes, expected $TEST_READ_BYTES"

if [[ -f "$STATE_PATH" ]]; then
  cp "$STATE_PATH" "$REPORT_DIR/RuntimeState.json"
fi
if [[ -d "$CACHE_ROOT" ]]; then
  /usr/bin/du -sk "$CACHE_ROOT" | tee "$REPORT_DIR/cache-size.log"
fi

run_capture supadrive-folder-component-stop "$RUNTIME" stop
sleep 1
run_capture supadrive-folder-component-restart "$RUNTIME" "${start_args[@]}"
run_capture supadrive-folder-component-status-after-restart "$RUNTIME" status
if ! grep -q "mounted=true" "$REPORT_DIR/supadrive-folder-component-status-after-restart.log"; then
  fail "Supadrive folder component did not remount after restart"
fi

run_capture stat-after-restart /usr/bin/stat -f 'size=%z blocks=%b blockSize=%k path=%N' "$TEST_PATH"
if ! grep -q "blocks=0" "$REPORT_DIR/stat-after-restart.log"; then
  fail "visible file allocation is not zero after restart"
fi

log "validation passed"
printf 'installedApp=%s\n' "$INSTALLED_APP"
printf 'mountPath=%s\n' "$MOUNT_PATH"
printf 'query=%s\n' "$QUERY"
printf 'testPath=%s\n' "$TEST_PATH"
printf 'reportDir=%s\n' "$REPORT_DIR"
