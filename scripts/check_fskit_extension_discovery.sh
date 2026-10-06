#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

register=false
if [[ "${1:-}" == "--register" ]]; then
  register=true
elif [[ "${1:-}" != "" ]]; then
  echo "usage: $0 [--register]" >&2
  exit 2
fi

scripts/build_fskit_runtime_probe_host_app.sh

build_root="${SUPADRIVE_FSKIT_BUILD_DIR:-$ROOT/.build/fskit-runtime-probe}"
app_path="$build_root/SupadriveFSKitRuntimeProbeHost.app"
extension_path="$app_path/Contents/PlugIns/SupadriveFSKitRuntimeProbe.appex"
lsregister_path="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

warnings=()

run_query() {
  local label="$1"
  local require_match="$2"
  shift
  shift

  local output
  local status=0
  output="$("$@" 2>&1)" || status=$?
  printf "%s.status=%s\n" "$label" "$status"
  if [[ "$output" != "" ]]; then
    printf "%s.output<<EOF\n%s\nEOF\n" "$label" "$output"
  fi

  if [[ "$status" -ne 0 || "$output" == *"Connection invalid"* ]]; then
    warnings+=("$label")
  elif [[ "$require_match" == "require-match" && "$output" == *"(no matches)"* ]]; then
    warnings+=("$label-no-matches")
  fi
}

run_registration() {
  local label="$1"
  shift

  local output
  local status=0
  output="$("$@" 2>&1)" || status=$?
  printf "%s.status=%s\n" "$label" "$status"
  if [[ "$output" != "" ]]; then
    printf "%s.output<<EOF\n%s\nEOF\n" "$label" "$output"
  fi

  if [[ "$status" -ne 0 ]]; then
    warnings+=("$label")
  fi
}

echo "== Built app =="
echo "appPath=$app_path"
echo "extensionPath=$extension_path"
codesign --verify --deep --strict --verbose=2 "$app_path"
plutil -lint "$app_path/Contents/Info.plist"
plutil -lint "$extension_path/Contents/Info.plist"

echo "== Discovery tools =="
if command -v pluginkit >/dev/null 2>&1; then
  echo "pluginkit=$(command -v pluginkit)"
else
  echo "missing: pluginkit"
  warnings+=("pluginkit")
fi

if [[ -x "$lsregister_path" ]]; then
  echo "lsregister=$lsregister_path"
else
  echo "missing: lsregister"
  warnings+=("lsregister")
fi

if [[ "$register" == true ]]; then
  echo "== Registration attempt =="
  echo "registrationMutatesUserLaunchServicesAndPluginState=yes"
  run_registration "lsregister.registerHost" "$lsregister_path" -f "$app_path"
  run_registration "pluginkit.addExtension" pluginkit -a "$extension_path"
else
  echo "registrationAttempted=no"
fi

echo "== ExtensionKit queries =="
run_query "pluginkit.fskitModule" "require-match" pluginkit -m -v -p com.apple.fskit.fsmodule
run_query "pluginkit.supadriveExtension" "require-match" pluginkit -m -v -i dev.supadrive.fskit.runtime-probe
run_query "pluginkit.appleFTP" "require-match" pluginkit -m -v -i com.apple.fskit.ftp

echo "== ExtensionFoundation query =="
scripts/check_fskit_extensionfoundation_discovery.sh

echo "== Result =="
if [[ "${#warnings[@]}" -gt 0 ]]; then
  printf "warnings=%s\n" "$(IFS=,; echo "${warnings[*]}")"
  echo "extensionDiscovery=unproven"
else
  echo "extensionDiscovery=queryable"
fi

echo "mountProofStillRequired=yes"
echo "mediaSparseReadProofStillRequired=yes"
echo "gate=pass"
echo "FSKit extension discovery diagnostic completed"
