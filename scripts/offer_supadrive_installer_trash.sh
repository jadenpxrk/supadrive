#!/bin/sh
set -eu

OFFER_TRASH="${SUPADRIVE_INSTALL_OFFER_TRASH:-1}"
LOG_FILE="${SUPADRIVE_INSTALL_LOG_FILE:-${TMPDIR:-/tmp}/supadrive-install.log}"

log() {
  echo "Supadrive installer: $*" >> "$LOG_FILE" 2>/dev/null || true
}

if [ "$OFFER_TRASH" != "1" ]; then
  log "installer trash offer skipped by SUPADRIVE_INSTALL_OFFER_TRASH=$OFFER_TRASH"
  exit 0
fi

if ! /usr/bin/pgrep -qx Installer >/dev/null 2>&1; then
  log "installer trash offer skipped; Installer is not running"
  exit 0
fi

console_user="$(/usr/bin/stat -f %Su /dev/console 2>/dev/null || true)"
if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
  console_user="${SUDO_USER:-${SUPADRIVE_INSTALL_CONSOLE_USER:-}}"
fi
if [ -z "$console_user" ] || [ "$console_user" = "root" ] || [ "$console_user" = "loginwindow" ]; then
  log "installer trash offer skipped; no console user"
  exit 0
fi

user_home="$(/usr/bin/dscl . -read "/Users/$console_user" NFSHomeDirectory 2>/dev/null | /usr/bin/awk '{print $2}' || true)"
if [ -z "$user_home" ]; then
  log "installer trash offer skipped; no home directory"
  exit 0
fi

find_pkg() {
  found="$(/usr/sbin/lsof -Fn -c Installer 2>/dev/null | /usr/bin/sed -n 's/^n//p' | /usr/bin/grep -E '/(Supadrive|Supadrive)[^/]*\.pkg$' | /usr/bin/grep -v '/private/var/folders/' | /usr/bin/sort -u || true)"
  case "$found" in
    "$user_home/Downloads/"*|"$user_home/Desktop/"*)
      if [ -f "$found" ]; then
        printf '%s' "$found"
        return 0
      fi
      ;;
  esac
  return 1
}

pkg_path="$(find_pkg || true)"
if [ -z "$pkg_path" ] || [ ! -f "$pkg_path" ]; then
  log "installer trash offer skipped; could not identify one open installer package"
  exit 0
fi

uid="$(/usr/bin/id -u "$console_user" 2>/dev/null || true)"
if [ -z "$uid" ]; then
  log "installer trash offer skipped; cannot resolve uid for $console_user"
  exit 0
fi

log "waiting for Installer to close before trash offer: $pkg_path"
while /usr/bin/pgrep -qx Installer >/dev/null 2>&1; do
  /bin/sleep 0.2
done

log "offering to move installer to Trash: $pkg_path"
answer="$(
  /bin/launchctl asuser "$uid" /usr/bin/osascript <<OSA 2>/dev/null || true
try
  return button returned of (display dialog "Supadrive is in Applications. Move this installer to the Trash?" buttons {"Keep", "Move to Trash"} default button "Move to Trash" with title "Supadrive")
on error
  return "Keep"
end try
OSA
)"
answer="$(printf '%s' "$answer" | /usr/bin/tr -d '\r')"
if [ "$answer" != "Move to Trash" ]; then
  log "installer trash offer declined"
  exit 0
fi

tries=0
while [ "$tries" -lt 30 ]; do
  if /usr/sbin/lsof "$pkg_path" >/dev/null 2>&1; then
    /bin/sleep 1
    tries=$((tries + 1))
    continue
  fi
  break
done

trash_dir="$user_home/.Trash"
/bin/mkdir -p "$trash_dir"
base="$(/usr/bin/basename "$pkg_path")"
dest="$trash_dir/$base"
if [ -e "$dest" ]; then
  dest="$trash_dir/${base%.pkg}-$(/bin/date +%s).pkg"
fi
if /bin/launchctl asuser "$uid" /bin/mv "$pkg_path" "$dest"; then
  log "moved installer to Trash: $dest"
else
  log "could not move installer to Trash: $pkg_path"
fi
exit 0
