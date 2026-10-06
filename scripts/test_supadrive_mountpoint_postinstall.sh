#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/install_supadrive_mountpoint.sh"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-mountpoint-test.XXXXXX")"

cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

run_postinstall() {
  local target="$1"
  SUPADRIVE_INSTALL_MOUNT_PATH="$target" \
    SUPADRIVE_INSTALL_VOLUMES_ROOT="$TMP_ROOT/Volumes" \
    SUPADRIVE_INSTALL_OPEN_APP=0 \
    SUPADRIVE_INSTALL_OFFER_TRASH=0 \
    SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/logs" \
    SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
    "$SCRIPT"
}

assert_real_directory() {
  local target="$1"
  [[ -d "$target" ]] || fail "expected directory: $target"
  [[ ! -L "$target" ]] || fail "expected real directory, got symlink: $target"
  [[ -w "$target" ]] || fail "expected writable directory: $target"
}

mkdir -p "$TMP_ROOT/Volumes"
SUPADRIVE_INSTALL_VOLUMES_ROOT="$TMP_ROOT/Volumes" \
  SUPADRIVE_INSTALL_OPEN_APP=0 \
  SUPADRIVE_INSTALL_OFFER_TRASH=0 \
  SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/logs" \
  SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
  "$SCRIPT"
assert_real_directory "$TMP_ROOT/Volumes/Supadrive"
grep -q "prepared real mount directory $TMP_ROOT/Volumes/Supadrive" "$TMP_ROOT/logs/install.log" || fail "missing fixed mount policy log entry"

target="$TMP_ROOT/Volumes/Home"
run_postinstall "$target"
assert_real_directory "$target"
grep -q "prepared real mount directory $target" "$TMP_ROOT/logs/install.log" || fail "missing prepared log entry"

rm -rf "$target"
mkdir -p "$TMP_ROOT/old-home-supadrive"
ln -s "$TMP_ROOT/old-home-supadrive" "$target"
run_postinstall "$target"
assert_real_directory "$target"
grep -q "replacing old symlink at $target" "$TMP_ROOT/logs/install.log" || fail "missing symlink replacement log entry"

rm -rf "$target"
printf 'not a directory\n' > "$target"
run_postinstall "$target"
[[ -f "$target" ]] || fail "expected non-directory path to be preserved"
grep -q "$target exists and is not a directory" "$TMP_ROOT/logs/install.log" || fail "missing non-directory preservation log entry"

retry_target="$TMP_ROOT/retry/Supadrive"
fake_mkdir="$TMP_ROOT/fake-mkdir"
fake_umount="$TMP_ROOT/fake-umount"
mkdir_stamp="$TMP_ROOT/fake-mkdir-ran"
umount_stamp="$TMP_ROOT/fake-umount-ran"
cat > "$fake_mkdir" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
stamp="${SUPADRIVE_FAKE_MKDIR_STAMP:?}"
if [[ ! -e "$stamp" ]]; then
  touch "$stamp"
  exit 1
fi
exec /bin/mkdir "$@"
SH
cat > "$fake_umount" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
touch "${SUPADRIVE_FAKE_UMOUNT_STAMP:?}"
SH
chmod +x "$fake_mkdir" "$fake_umount"
SUPADRIVE_INSTALL_MOUNT_PATH="$retry_target" \
  SUPADRIVE_INSTALL_VOLUMES_ROOT="$TMP_ROOT/retry" \
  SUPADRIVE_INSTALL_OPEN_APP=0 \
  SUPADRIVE_INSTALL_OFFER_TRASH=0 \
  SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/retry-logs" \
  SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
  SUPADRIVE_INSTALL_MKDIR="$fake_mkdir" \
  SUPADRIVE_INSTALL_UMOUNT="$fake_umount" \
  SUPADRIVE_FAKE_MKDIR_STAMP="$mkdir_stamp" \
  SUPADRIVE_FAKE_UMOUNT_STAMP="$umount_stamp" \
  "$SCRIPT"
assert_real_directory "$retry_target"
[[ -e "$umount_stamp" ]] || fail "expected stale mount unmount attempt"
grep -q "recovered $retry_target after clearing stale mount" "$TMP_ROOT/retry-logs/install.log" || fail "missing stale mount recovery log"

if SUPADRIVE_INSTALL_MOUNT_PATH="relative/Supadrive" \
  SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/bad-logs" \
  SUPADRIVE_INSTALL_OPEN_APP=0 \
  SUPADRIVE_INSTALL_OFFER_TRASH=0 \
  SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
  "$SCRIPT" >/dev/null 2>&1; then
  fail "relative mount path should fail"
fi
grep -q "invalid mount path 'relative/Supadrive'" "$TMP_ROOT/bad-logs/install.log" || fail "missing invalid-path log entry"

app_target="$TMP_ROOT/Volumes/Supadrive"
fake_app="$TMP_ROOT/Applications/Supadrive.app"
rm -rf "$app_target"
mkdir -p "$fake_app"
SUPADRIVE_INSTALL_MOUNT_PATH="$app_target" \
  SUPADRIVE_INSTALL_VOLUMES_ROOT="$TMP_ROOT/Volumes" \
  SUPADRIVE_INSTALL_APP_PATH="$fake_app" \
  SUPADRIVE_INSTALL_OPEN_APP=1 \
  SUPADRIVE_INSTALL_OFFER_TRASH=0 \
  SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/open-logs" \
  SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
  "$SCRIPT"
grep -q "opened $fake_app" "$TMP_ROOT/open-logs/install.log" ||
  grep -q "app launch failed" "$TMP_ROOT/open-logs/install.log" ||
  fail "missing postinstall app launch log entry"

user_apps="$HOME/Applications"
stale_user_app="$user_apps/Supadrive.localized/Supadrive.app"
valid_user_app="$user_apps/Supadrive.app"
backup_root="$TMP_ROOT/home-app-backups"
mkdir -p "$backup_root"
restore_paths=""
if [[ -e "$stale_user_app" ]]; then
  mkdir -p "$backup_root/Supadrive.localized"
  mv "$stale_user_app" "$backup_root/Supadrive.localized/Supadrive.app"
  restore_paths="$restore_paths stale-localized"
fi
if [[ -e "$valid_user_app" ]]; then
  mv "$valid_user_app" "$backup_root/Supadrive.app"
  restore_paths="$restore_paths valid-root"
fi
cleanup_user_apps() {
  rm -rf "$stale_user_app" "$valid_user_app"
  case " $restore_paths " in
    *" stale-localized "*)
      mkdir -p "$user_apps/Supadrive.localized"
      mv "$backup_root/Supadrive.localized/Supadrive.app" "$stale_user_app" 2>/dev/null || true
      ;;
  esac
  case " $restore_paths " in
    *" valid-root "*)
      mv "$backup_root/Supadrive.app" "$valid_user_app" 2>/dev/null || true
      ;;
  esac
}
trap 'cleanup_user_apps; cleanup' EXIT

mkdir -p "$stale_user_app/Contents/Extensions/SupadriveFSKitRuntimeProbe.appex"
mkdir -p "$valid_user_app/Contents/Extensions/SupadriveFilesystem.appex"
mkdir -p "$valid_user_app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS"
touch "$valid_user_app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder"
chmod +x "$valid_user_app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder"

rm -rf "$TMP_ROOT/stale-cleanup-target"
SUPADRIVE_INSTALL_MOUNT_PATH="$TMP_ROOT/Volumes/stale-cleanup-target" \
  SUPADRIVE_INSTALL_VOLUMES_ROOT="$TMP_ROOT/Volumes" \
  SUPADRIVE_INSTALL_APP_PATH="$fake_app" \
  SUPADRIVE_INSTALL_OPEN_APP=0 \
  SUPADRIVE_INSTALL_OFFER_TRASH=0 \
  SUPADRIVE_INSTALL_LOG_DIR="$TMP_ROOT/stale-cleanup-logs" \
  SUPADRIVE_INSTALL_CONSOLE_USER="$(id -un)" \
  "$SCRIPT"
[[ ! -e "$stale_user_app" ]] || fail "expected stale localized Supadrive.app copy to be removed"
[[ -e "$valid_user_app" ]] || fail "expected current per-user Supadrive.app copy to be preserved"
grep -q "removed stale per-user Supadrive app copy" "$TMP_ROOT/stale-cleanup-logs/install.log" || fail "missing stale per-user app cleanup log"

printf 'mountpointPostinstall=pass\n'
