#!/bin/sh
set -eu

APP_PATH="${SUPADRIVE_INSTALL_APP_PATH:-/Applications/Supadrive.app}"
OPEN_APP="${SUPADRIVE_INSTALL_OPEN_APP:-1}"
OFFER_TRASH="${SUPADRIVE_INSTALL_OFFER_TRASH:-1}"
OFFER_TRASH_HELPER="${SUPADRIVE_INSTALL_OFFER_TRASH_HELPER:-}"
LOG_DIR="${SUPADRIVE_INSTALL_LOG_DIR:-/Library/Logs/Supadrive}"
LOG_FILE="${SUPADRIVE_INSTALL_LOG_FILE:-$LOG_DIR/install.log}"
VOLUMES_ROOT="${SUPADRIVE_INSTALL_VOLUMES_ROOT:-/Volumes}"
MOUNT_PATH="${SUPADRIVE_INSTALL_MOUNT_PATH:-$VOLUMES_ROOT/Supadrive}"
MOUNTPOINT_SERVICE_LABEL="com.jaehyeongpark.supadrive.mountpoint"
MOUNTPOINT_SERVICE_PLIST="/Library/LaunchDaemons/$MOUNTPOINT_SERVICE_LABEL.plist"

prepare_log() {
  if mkdir -p "$LOG_DIR" 2>/dev/null; then
    touch "$LOG_FILE" 2>/dev/null || LOG_FILE="${TMPDIR:-/tmp}/supadrive-install.log"
  else
    LOG_FILE="${TMPDIR:-/tmp}/supadrive-install.log"
  fi
  touch "$LOG_FILE" 2>/dev/null || LOG_FILE="/tmp/supadrive-install.log"
  chmod 0755 "$LOG_DIR" 2>/dev/null || true
  chmod 0644 "$LOG_FILE" 2>/dev/null || true
}

log() {
  echo "Supadrive installer: $*" >> "$LOG_FILE"
}

mkdir_p() {
  "${SUPADRIVE_INSTALL_MKDIR:-mkdir}" -p "$1"
}

unmount_path() {
  path="$1"
  "${SUPADRIVE_INSTALL_UMOUNT:-/sbin/umount}" "$path" >/dev/null 2>&1 ||
    "${SUPADRIVE_INSTALL_DISKUTIL:-/usr/sbin/diskutil}" unmount force "$path" >/dev/null 2>&1
}

prepare_mount_directory() {
  if mkdir_p "$MOUNT_PATH" 2>/dev/null; then
    chmod 0777 "$MOUNT_PATH" 2>/dev/null || true
    return 0
  fi

  log "could not create $MOUNT_PATH; attempting to clear stale Supadrive mount"
  unmount_path "$MOUNT_PATH" || true

  if mkdir_p "$MOUNT_PATH" 2>/dev/null; then
    chmod 0777 "$MOUNT_PATH" 2>/dev/null || true
    log "recovered $MOUNT_PATH after clearing stale mount"
    return 0
  fi

  log "could not prepare $MOUNT_PATH; leaving it unavailable until first app setup"
  return 1
}

console_user_from_system() {
  user="$(/usr/bin/stat -f %Su /dev/console 2>/dev/null || true)"
  if [ -z "$user" ] || [ "$user" = "root" ] || [ "$user" = "loginwindow" ]; then
    user="${SUDO_USER:-}"
  fi
  printf '%s' "$user"
}

offer_move_installer_to_trash() {
  if [ "$OFFER_TRASH" != "1" ]; then
    log "installer trash offer skipped by SUPADRIVE_INSTALL_OFFER_TRASH=$OFFER_TRASH"
    return 0
  fi
  script_dir="$(CDPATH= cd -- "$(dirname "$0")" && pwd)"
  helper="$OFFER_TRASH_HELPER"
  if [ -z "$helper" ]; then
    if [ -x "$script_dir/offer-trash" ]; then
      helper="$script_dir/offer-trash"
    elif [ -x "$script_dir/offer_supadrive_installer_trash.sh" ]; then
      helper="$script_dir/offer_supadrive_installer_trash.sh"
    fi
  fi
  if [ -z "$helper" ] || [ ! -x "$helper" ]; then
    log "installer trash offer skipped; helper is missing"
    return 0
  fi
  log "starting installer trash offer $helper"
  SUPADRIVE_INSTALL_OFFER_TRASH="$OFFER_TRASH" \
    SUPADRIVE_INSTALL_LOG_FILE="$LOG_FILE" \
    SUPADRIVE_INSTALL_CONSOLE_USER="$console_user" \
    "$helper" >/dev/null 2>&1 &
  return 0
}

open_supadrive_for_console_user() {
  if [ "$OPEN_APP" != "1" ]; then
    log "app launch skipped by SUPADRIVE_INSTALL_OPEN_APP=$OPEN_APP"
    return 0
  fi
  if [ ! -d "$APP_PATH" ]; then
    log "app launch skipped; missing $APP_PATH"
    return 0
  fi
  if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
    log "app launch skipped; no console user"
    return 0
  fi
  uid="$(/usr/bin/id -u "$console_user" 2>/dev/null || true)"
  if [ -z "$uid" ]; then
    log "app launch skipped; cannot resolve uid for $console_user"
    return 0
  fi
  if /bin/launchctl asuser "$uid" /usr/bin/open "$APP_PATH" >/dev/null 2>&1; then
    log "opened $APP_PATH for $console_user after install"
    return 0
  fi
  log "app launch failed for $console_user; user can open $APP_PATH manually"
  return 0
}

run_for_console_user() {
  if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
    return 1
  fi
  uid="$(/usr/bin/id -u "$console_user" 2>/dev/null || true)"
  if [ -z "$uid" ]; then
    return 1
  fi
  /bin/launchctl asuser "$uid" "$@"
}

remove_enabled_module_value() {
  plist_path="$1"
  module_value="$2"
  if [ ! -f "$plist_path" ]; then
    return 0
  fi
  indexes="$(/usr/libexec/PlistBuddy -c Print "$plist_path" 2>/dev/null | /usr/bin/awk -v wanted="$module_value" '
    /^    / {
      value=$0
      sub(/^    /, "", value)
      if (value == wanted) {
        print idx
      }
      idx++
    }
  ' | /usr/bin/sort -rn)"
  for index in $indexes; do
    /usr/libexec/PlistBuddy -c "Delete :$index" "$plist_path" >/dev/null 2>&1 || true
  done
}

refresh_supadrive_filesystem_registration() {
  appex_path="$APP_PATH/Contents/Extensions/SupadriveFilesystem.appex"
  if [ ! -d "$appex_path" ]; then
    log "Supadrive Folder registration skipped; missing $appex_path"
    return 0
  fi

  modules="$(run_for_console_user /usr/bin/pluginkit -m -v -p com.apple.fskit.fsmodule 2>/dev/null || true)"
  echo "$modules" | while IFS= read -r line; do
    case "$line" in
      *"dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe"*|*"dev.supadrive.fskit.runtime-probe"*|*"com.jaehyeongpark.supadrive.filesystem"*)
        stale_path="$(printf '%s\n' "$line" | /usr/bin/awk '{print $NF}')"
        if [ -n "$stale_path" ] && [ "$stale_path" != "$appex_path" ] && [ "${stale_path#/}" != "$stale_path" ]; then
          if run_for_console_user /usr/bin/pluginkit -r "$stale_path" >/dev/null 2>&1; then
            log "removed stale Supadrive Folder registration $stale_path"
          else
            log "could not remove stale Supadrive Folder registration $stale_path"
          fi
        fi
        ;;
    esac
  done

  enabled_modules="$HOME/Library/Group Containers/group.com.apple.fskit.settings/enabledModules.plist"
  if [ -n "$console_user" ] && [ "$console_user" != "root" ]; then
    user_home="$(/usr/bin/dscl . -read "/Users/$console_user" NFSHomeDirectory 2>/dev/null | /usr/bin/awk '{print $2}' || true)"
    if [ -n "$user_home" ]; then
      enabled_modules="$user_home/Library/Group Containers/group.com.apple.fskit.settings/enabledModules.plist"
    fi
  fi
  if [ -f "$enabled_modules" ]; then
    remove_enabled_module_value "$enabled_modules" "dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe"
    remove_enabled_module_value "$enabled_modules" "dev.supadrive.fskit.runtime-probe"
    /usr/sbin/chown "$console_user:$console_group" "$enabled_modules" 2>/dev/null || true
    log "removed old Supadrive Folder approval entries when present"
  fi

  if run_for_console_user /usr/bin/pluginkit -a "$appex_path" >/dev/null 2>&1; then
    log "registered Supadrive Folder extension $appex_path"
  else
    log "could not register Supadrive Folder extension $appex_path"
  fi
  if run_for_console_user /usr/bin/pluginkit -e use -i "com.jaehyeongpark.supadrive.filesystem" -p "com.apple.fskit.fsmodule" >/dev/null 2>&1; then
    log "enabled Supadrive Folder extension"
  else
    log "could not enable Supadrive Folder extension; macOS may require user approval"
  fi

  finder_appex_path="$APP_PATH/Contents/PlugIns/SupadriveFinderSync.appex"
  if [ -d "$finder_appex_path" ]; then
    finder_plugins="$(run_for_console_user /usr/bin/pluginkit -m -v -p com.apple.FinderSync 2>/dev/null || true)"
    echo "$finder_plugins" | while IFS= read -r line; do
      case "$line" in
        *"com.jaehyeongpark.supadrive.finder"*)
          stale_path="$(printf '%s\n' "$line" | /usr/bin/awk '{print $NF}')"
          if [ -n "$stale_path" ] && [ "$stale_path" != "$finder_appex_path" ] && [ "${stale_path#/}" != "$stale_path" ]; then
            if run_for_console_user /usr/bin/pluginkit -r "$stale_path" >/dev/null 2>&1; then
              log "removed stale Supadrive Finder registration $stale_path"
            else
              log "could not remove stale Supadrive Finder registration $stale_path"
            fi
          fi
          ;;
      esac
    done
    if run_for_console_user /usr/bin/pluginkit -a "$finder_appex_path" >/dev/null 2>&1; then
      log "registered Supadrive Finder extension $finder_appex_path"
    else
      log "could not register Supadrive Finder extension $finder_appex_path"
    fi
    if run_for_console_user /usr/bin/pluginkit -e use -i "com.jaehyeongpark.supadrive.finder" >/dev/null 2>&1; then
      log "enabled Supadrive Finder extension"
    else
      log "could not enable Supadrive Finder extension; macOS may require user approval"
    fi
  else
    log "Supadrive Finder registration skipped; missing $finder_appex_path"
  fi
}

is_stale_supadrive_app_copy() {
  candidate="$1"
  if [ ! -d "$candidate" ]; then
    return 1
  fi
  if [ -d "$candidate/Contents/Extensions/SupadriveFSKitRuntimeProbe.appex" ]; then
    return 0
  fi
  if [ ! -x "$candidate/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder" ]; then
    return 0
  fi
  if [ ! -d "$candidate/Contents/Extensions/SupadriveFilesystem.appex" ]; then
    return 0
  fi
  return 1
}

remove_stale_user_supadrive_apps() {
  if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
    return 0
  fi
  user_home="$(/usr/bin/dscl . -read "/Users/$console_user" NFSHomeDirectory 2>/dev/null | /usr/bin/awk '{print $2}' || true)"
  if [ -z "$user_home" ]; then
    return 0
  fi
  for candidate in "$user_home/Applications/Supadrive.app" "$user_home/Applications/Supadrive.localized/Supadrive.app"; do
    if [ "$candidate" = "$APP_PATH" ]; then
      continue
    fi
    if is_stale_supadrive_app_copy "$candidate"; then
      if rm -rf "$candidate" >/dev/null 2>&1; then
        log "removed stale per-user Supadrive app copy $candidate"
      else
        log "could not remove stale per-user Supadrive app copy $candidate"
      fi
    fi
  done
}

prepare_log

if [ "${SUPADRIVE_INSTALL_CONSOLE_USER+x}" = "x" ]; then
  console_user="$SUPADRIVE_INSTALL_CONSOLE_USER"
else
  console_user="$(console_user_from_system)"
fi
console_group="$(/usr/bin/id -gn "$console_user" 2>/dev/null || echo staff)"

case "$MOUNT_PATH" in
  /*) ;;
  *)
    log "invalid mount path '$MOUNT_PATH'; expected an absolute path"
    exit 1
    ;;
esac

case "$MOUNT_PATH" in
  "$VOLUMES_ROOT"/*) ;;
  *)
    log "invalid mount path '$MOUNT_PATH'; expected a path under $VOLUMES_ROOT"
    exit 1
    ;;
esac

if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
  log "no console user found; leaving $MOUNT_PATH unavailable until first app setup"
  exit 0
fi

if [ -L "$MOUNT_PATH" ]; then
  log "replacing old symlink at $MOUNT_PATH with a real mount directory"
  rm -f "$MOUNT_PATH"
elif [ -e "$MOUNT_PATH" ]; then
  if [ -d "$MOUNT_PATH" ]; then
    :
  else
    log "$MOUNT_PATH exists and is not a directory; keeping existing path"
    exit 0
  fi
fi

if ! prepare_mount_directory; then
  exit 0
fi
/usr/sbin/chown "$console_user:$console_group" "$MOUNT_PATH" 2>/dev/null || /usr/sbin/chown "$console_user:staff" "$MOUNT_PATH" 2>/dev/null || true
chmod 0755 "$MOUNT_PATH" 2>/dev/null || true

log "prepared real mount directory $MOUNT_PATH for $console_user:$console_group"
if [ -f "$MOUNTPOINT_SERVICE_PLIST" ]; then
  /bin/launchctl bootout "system/$MOUNTPOINT_SERVICE_LABEL" >/dev/null 2>&1 || true
  if /bin/launchctl bootstrap system "$MOUNTPOINT_SERVICE_PLIST" >/dev/null 2>&1; then
    /bin/launchctl kickstart -k "system/$MOUNTPOINT_SERVICE_LABEL" >/dev/null 2>&1 || true
    log "started mountpoint repair service $MOUNTPOINT_SERVICE_LABEL"
  else
    log "could not start mountpoint repair service $MOUNTPOINT_SERVICE_LABEL"
  fi
else
  log "mountpoint repair service is missing at $MOUNTPOINT_SERVICE_PLIST"
fi
remove_stale_user_supadrive_apps
refresh_supadrive_filesystem_registration
open_supadrive_for_console_user
offer_move_installer_to_trash
exit 0
