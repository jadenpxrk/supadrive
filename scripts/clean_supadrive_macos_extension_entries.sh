#!/usr/bin/env bash
# Remove stale Supadrive/Cove macOS extension rows from System Settings.
#
# System Settings -> Login Items & Extensions lists one row per discovered
# parent .app that advertises File Provider / FSKit / Finder Sync. Unregistering
# with pluginkit is not enough if leftover Supadrive.app copies still exist
# under dist/, iCloud Drive mirrors, DerivedData, or /tmp.
#
# Default is dry-run. Pass --apply to unregister and delete leftovers.
# Keeps /Applications/Supadrive.app unless --keep is set.
set -euo pipefail

KEEP_APP="${SUPADRIVE_KEEP_APP:-/Applications/Supadrive.app}"
APPLY=0
DELETE_LEFTOVER_APPS=1

PLUGIN_IDS=(
  com.jaehyeongpark.supadrive.filesystem
  com.jaehyeongpark.cove.filesystem
  com.jaehyeongpark.supadrive.finder
  com.jaehyeongpark.supadrive.FileProviderRuntime.FileProviderExtension
  com.jaehyeongpark.supadrive.FileProviderRuntime
  dev.supadrive.fskit.runtime-probe
  dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe
)

usage() {
  cat <<'EOF'
Usage: scripts/clean_supadrive_macos_extension_entries.sh [--apply] [--keep /path/to/Supadrive.app] [--plugins-only]

  --apply         Unregister stale plugins and delete leftover apps.
                  Default is dry-run (print only).
  --keep PATH     App to keep. Default: /Applications/Supadrive.app
  --plugins-only  Only unregister PluginKit entries. Do not delete apps.
  -h, --help      Show this help.

After --apply, quit and reopen System Settings. If rows remain, log out/in once.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply)
      APPLY=1
      shift
      ;;
    --keep)
      KEEP_APP="$2"
      shift 2
      ;;
    --plugins-only)
      DELETE_LEFTOVER_APPS=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$APPLY" -eq 1 && ! -d "$KEEP_APP" ]]; then
  printf 'error: keep app does not exist: %s\n' "$KEEP_APP" >&2
  exit 1
fi

log() {
  printf '%s\n' "$*"
}

run_or_print() {
  if [[ "$APPLY" -eq 1 ]]; then
    "$@"
  else
    printf 'dry-run:'
    printf ' %q' "$@"
    printf '\n'
  fi
}

plugin_paths_for_id() {
  local id="$1"
  /usr/bin/pluginkit -mAvvv -i "$id" 2>/dev/null | /usr/bin/awk '
    /^[[:space:]]*Path = / {
      sub(/^[[:space:]]*Path = /, "")
      print
    }
  '
}

unregister_stale_plugins() {
  local id path
  for id in "${PLUGIN_IDS[@]}"; do
    while IFS= read -r path; do
      [[ -n "$path" ]] || continue
      case "$path" in
        "$KEEP_APP"/*)
          log "keep plugin $path"
          ;;
        *)
          log "unregister plugin $path"
          run_or_print /usr/bin/pluginkit -r "$path" || true
          ;;
      esac
    done < <(plugin_paths_for_id "$id")
  done
}

candidate_apps() {
  /usr/bin/mdfind \
    'kMDItemCFBundleIdentifier == "com.jaehyeongpark.supadrive"c || kMDItemCFBundleIdentifier == "com.jaehyeongpark.cove"c || kMDItemCFBundleIdentifier == "*FileProviderRuntime*"c || kMDItemCFBundleIdentifier == "*FSKitRuntimeProbe*"c' \
    2>/dev/null \
    | /usr/bin/grep -E '\.app$' \
    | /usr/bin/grep -v '\.appex$' \
    | /usr/bin/sort -u || true

  # Spotlight can lag; also scan known build locations.
  /usr/bin/find \
    /Applications \
    "$HOME/Applications" \
    "$HOME/Programming/supadrive/dist" \
    "$HOME/Programming/supadrive/.build" \
    "$HOME/Library/Mobile Documents/com~apple~CloudDocs/Programming/supadrive" \
    "$HOME/Library/Developer/Xcode/DerivedData" \
    /private/tmp \
    \( \
      -name 'Supadrive.app' -o \
      -name 'Supadrive.app.stale-*' -o \
      -name 'SupadriveFileProviderRuntime.app' -o \
      -name 'SupadriveFSKitRuntimeProbeHost.app' \
    \) \
    2>/dev/null | /usr/bin/sort -u || true
}

delete_leftover_apps() {
  local app
  while IFS= read -r app; do
    [[ -n "$app" ]] || continue
    [[ -e "$app" ]] || continue
    if [[ "$app" == "$KEEP_APP" ]]; then
      log "keep app $app"
      continue
    fi
    case "$app" in
      "$KEEP_APP"/*)
        log "keep nested $app"
        continue
        ;;
    esac
    log "delete app $app"
    run_or_print /bin/rm -rf "$app"
  done < <(candidate_apps | /usr/bin/awk '!seen[$0]++')
}

reregister_keep_app() {
  local fs_appex="$KEEP_APP/Contents/Extensions/SupadriveFilesystem.appex"
  local finder_appex="$KEEP_APP/Contents/PlugIns/SupadriveFinderSync.appex"
  if [[ -d "$fs_appex" ]]; then
    log "register keep FSKit $fs_appex"
    run_or_print /usr/bin/pluginkit -a "$fs_appex" || true
  fi
  if [[ -d "$finder_appex" ]]; then
    log "register keep FinderSync $finder_appex"
    run_or_print /usr/bin/pluginkit -a "$finder_appex" || true
  fi
}

refresh_extension_daemons() {
  if [[ "$APPLY" -eq 1 ]]; then
    /usr/bin/killall -9 pkd pluginkit fskit_agent fskitd extensionkitservice 2>/dev/null || true
    /usr/bin/killall "System Settings" 2>/dev/null || true
    log "restarted extension discovery services"
  else
    log "dry-run: would restart pkd/pluginkit/fskit/extensionkitservice and System Settings"
  fi
}

log "keep app: $KEEP_APP"
if [[ "$APPLY" -eq 1 ]]; then
  log "mode: apply"
else
  log "mode: dry-run (pass --apply to make changes)"
fi

unregister_stale_plugins
if [[ "$DELETE_LEFTOVER_APPS" -eq 1 ]]; then
  delete_leftover_apps
else
  log "skipping leftover app deletion (--plugins-only)"
fi
reregister_keep_app
refresh_extension_daemons

log
log "Verify:"
log "  pluginkit -mAvvv -i com.jaehyeongpark.supadrive.filesystem | grep 'Path ='"
log "  System Settings -> General -> Login Items & Extensions"
log "If duplicate Supadrive rows remain after --apply, log out/in once."
