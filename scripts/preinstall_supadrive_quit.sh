#!/bin/sh
set -eu

LOG_DIR="${SUPADRIVE_INSTALL_LOG_DIR:-/Library/Logs/Supadrive}"
LOG_FILE="${SUPADRIVE_INSTALL_LOG_FILE:-$LOG_DIR/install.log}"
APP_EXECUTABLE="${SUPADRIVE_INSTALL_APP_EXECUTABLE:-/Applications/Supadrive.app/Contents/MacOS/Electron}"
FOLDER_HELPER="${SUPADRIVE_INSTALL_FOLDER_HELPER:-/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder}"
SYNC_HELPER="${SUPADRIVE_INSTALL_SYNC_HELPER:-/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-sync}"
MOUNTPOINT_SERVICE_LABEL="com.jaehyeongpark.supadrive.mountpoint"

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

prepare_log

/bin/launchctl bootout "system/$MOUNTPOINT_SERVICE_LABEL" >/dev/null 2>&1 || true

console_user="$(/usr/bin/stat -f %Su /dev/console 2>/dev/null || true)"
if [ -n "$console_user" ] && [ "$console_user" != "root" ] && [ "$console_user" != "loginwindow" ] && [ -x "$FOLDER_HELPER" ]; then
  user_home="$(/usr/bin/dscl . -read "/Users/$console_user" NFSHomeDirectory 2>/dev/null | /usr/bin/awk '{print $2}' || true)"
  if [ -n "$user_home" ]; then
    data_root="$user_home/Library/Application Support/supadrive-desktop/SupadriveFolder"
    if /usr/bin/sudo -u "$console_user" "$FOLDER_HELPER" stop --data-root "$data_root" >/dev/null 2>&1; then
      log "stopped Supadrive Folder before install"
    else
      log "Supadrive Folder stop skipped or failed before install"
    fi
    if [ -d "$data_root/Spaces" ]; then
      for space_root in "$data_root"/Spaces/*; do
        [ -d "$space_root" ] || continue
        if /usr/bin/sudo -u "$console_user" "$FOLDER_HELPER" stop --data-root "$space_root" >/dev/null 2>&1; then
          log "stopped Supadrive Folder space before install"
        fi
      done
    fi
  fi
fi

if /usr/bin/pgrep -f "$APP_EXECUTABLE" >/dev/null 2>&1; then
  /usr/bin/pkill -TERM -f "$APP_EXECUTABLE" >/dev/null 2>&1 || true
  log "requested Supadrive process stop before install"
  sleep 1
fi

if /usr/bin/pgrep -f "$APP_EXECUTABLE" >/dev/null 2>&1; then
  /usr/bin/pkill -KILL -f "$APP_EXECUTABLE" >/dev/null 2>&1 || true
  log "force-stopped stale Supadrive process before install"
fi

helpers_stopped=false
for helper in "$FOLDER_HELPER" "$SYNC_HELPER"; do
  if /usr/bin/pgrep -f "$helper" >/dev/null 2>&1; then
    /usr/bin/pkill -TERM -f "$helper" >/dev/null 2>&1 || true
    helpers_stopped=true
  fi
done

if [ "$helpers_stopped" = true ]; then
  sleep 1
  for helper in "$FOLDER_HELPER" "$SYNC_HELPER"; do
    if /usr/bin/pgrep -f "$helper" >/dev/null 2>&1; then
      /usr/bin/pkill -KILL -f "$helper" >/dev/null 2>&1 || true
    fi
  done
  log "stopped Supadrive filesystem helpers before install"
fi

exit 0
