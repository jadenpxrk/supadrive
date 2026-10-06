#!/bin/sh
set -eu

MOUNT_PATH="${SUPADRIVE_MOUNTPOINT_KEEPER_PATH:-/Volumes/Supadrive}"
LOG_FILE="${SUPADRIVE_MOUNTPOINT_KEEPER_LOG_FILE:-/Library/Logs/Supadrive/mountpoint.log}"

log() {
  printf 'Supadrive mountpoint: %s\n' "$*" >> "$LOG_FILE" 2>/dev/null || true
}

case "$MOUNT_PATH" in
  /Volumes/Supadrive) ;;
  *)
    if [ "${SUPADRIVE_MOUNTPOINT_KEEPER_TESTING:-0}" != "1" ]; then
      log "refused unexpected path $MOUNT_PATH"
      exit 1
    fi
    ;;
esac

if /sbin/mount | /usr/bin/grep -Fq " on $MOUNT_PATH ("; then
  exit 0
fi

if [ -L "$MOUNT_PATH" ]; then
  log "refused symlink at $MOUNT_PATH"
  exit 1
fi
if [ -e "$MOUNT_PATH" ] && [ ! -d "$MOUNT_PATH" ]; then
  log "refused non-directory at $MOUNT_PATH"
  exit 1
fi

/bin/mkdir -p "$MOUNT_PATH"

console_user="$(/usr/bin/stat -f %Su /dev/console 2>/dev/null || true)"
if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
  log "no console user available for $MOUNT_PATH"
  exit 0
fi
console_group="$(/usr/bin/id -gn "$console_user" 2>/dev/null || echo staff)"
/usr/sbin/chown "$console_user:$console_group" "$MOUNT_PATH"
/bin/chmod 0755 "$MOUNT_PATH"
log "prepared $MOUNT_PATH for $console_user:$console_group"
