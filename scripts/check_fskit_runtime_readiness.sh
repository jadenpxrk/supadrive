#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

failures=()
warnings=()

require_file() {
  local path="$1"
  local label="$2"

  if [[ -e "$path" ]]; then
    echo "ok: $label: $path"
  else
    echo "missing: $label: $path"
    failures+=("$label")
  fi
}

require_command() {
  local command_name="$1"
  local label="$2"

  local path
  if path="$(command -v "$command_name" 2>/dev/null)"; then
    echo "ok: $label: $path"
  else
    echo "missing: $label: $command_name"
    failures+=("$label")
  fi
}

check_launch_service() {
  local domain="$1"
  local label="$2"

  if output="$(launchctl print "$domain" 2>&1)"; then
    local state
    state="$(printf "%s\n" "$output" | awk -F'= ' '/state = / { print $2; exit }')"
    echo "ok: $label: $domain state=${state:-unknown}"
  else
    echo "warning: $label not currently visible through launchctl: $domain"
    warnings+=("$label")
  fi
}

version_at_least() {
  local version="$1"
  local minimum="$2"

  awk -v version="$version" -v minimum="$minimum" '
    BEGIN {
      split(version, v, ".")
      split(minimum, m, ".")
      for (i = 1; i <= 3; i++) {
        vi = (v[i] == "" ? 0 : v[i]) + 0
        mi = (m[i] == "" ? 0 : m[i]) + 0
        if (vi > mi) exit 0
        if (vi < mi) exit 1
      }
      exit 0
    }
  '
}

echo "== macOS =="
product_version="$(sw_vers -productVersion)"
build_version="$(sw_vers -buildVersion)"
echo "productVersion=$product_version"
echo "buildVersion=$build_version"
if version_at_least "$product_version" "26.0"; then
  echo "ok: macOS version supports the current Supadrive FSKit build target"
else
  echo "missing: macOS 26.0 or newer required for the current Supadrive FSKit build"
  failures+=("macOS-version")
fi

echo "== FSKit SDK preflight =="
scripts/check_fskit_sdk.sh

echo "== System FSKit files =="
require_file "/System/Library/Frameworks/FSKit.framework" "system FSKit.framework"
require_file "/System/Library/ExtensionKit/ExtensionPoints/com.apple.fskit.fsmodule.appexpt" "FSKit ExtensionKit point"
require_file "/usr/libexec/fskitd" "fskitd executable"
require_file "/usr/libexec/fskit_helper" "fskit_helper executable"
require_file "/usr/libexec/fskit_agent" "fskit_agent executable"
require_file "/System/Library/LaunchDaemons/com.apple.filesystems.fskitd.plist" "fskitd launch daemon"
require_file "/System/Library/LaunchDaemons/com.apple.fskit.fskit_helper.plist" "fskit_helper launch daemon"
require_file "/System/Library/LaunchAgents/com.apple.fskit.fskit_agent.plist" "fskit_agent launch agent"

echo "== System FSKit commands =="
require_command "newfs_fskit" "newfs_fskit tool"
require_command "fsck_fskit" "fsck_fskit tool"
require_command "mount" "mount tool"
if man mount 2>/dev/null | col -b | grep -q "FSKit"; then
  echo "ok: mount(8) documents FSKit module flag"
else
  echo "warning: mount(8) FSKit documentation not found"
  warnings+=("mount-FSKit-doc")
fi

echo "== Launch services =="
check_launch_service "system/com.apple.filesystems.fskitd" "fskitd launch service"
check_launch_service "system/com.apple.fskit.fskit_helper" "fskit_helper launch service"
check_launch_service "gui/$(id -u)/com.apple.fskit.fskit_agent" "fskit_agent per-user launch service"

echo "== Result =="
if [[ "${#warnings[@]}" -gt 0 ]]; then
  printf "warnings=%s\n" "$(IFS=,; echo "${warnings[*]}")"
fi
if [[ "${#failures[@]}" -gt 0 ]]; then
  printf "gate=fail:%s\n" "$(IFS=,; echo "${failures[*]}")"
  exit 1
fi

echo "gate=pass"
echo "FSKit system readiness checks passed"
