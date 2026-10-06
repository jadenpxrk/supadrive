#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PKG_PATH="${1:-${SUPADRIVE_PKG_PATH:-"$ROOT/dist/SupadriveMacRelease/Supadrive.pkg"}}"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-pkg-nonrelocatable.XXXXXX")"

cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

[[ -f "$PKG_PATH" ]] || fail "missing package: $PKG_PATH"

/usr/sbin/pkgutil --expand-full "$PKG_PATH" "$TMP_ROOT/pkg" >/dev/null

distribution="$TMP_ROOT/pkg/Distribution"
[[ -f "$distribution" ]] || fail "missing product Distribution metadata"
grep -Fq '<title>Supadrive</title>' "$distribution" || fail "product Distribution title must be Supadrive"
grep -Fq '<welcome file="SupadriveWelcome.html" mime-type="text/html"/>' "$distribution" || fail "product Distribution must include Supadrive welcome logo resource"
grep -Fq '<conclusion file="SupadriveConclusion.html" mime-type="text/html"/>' "$distribution" || fail "product Distribution must include Supadrive installer conclusion"
grep -Fq '<background file="SupadriveInstallerLogo.png" mime-type="image/png" alignment="bottomleft" scaling="none"/>' "$distribution" || fail "product Distribution must include Supadrive installer logo background"
[[ -f "$TMP_ROOT/pkg/Resources/SupadriveWelcome.html" ]] || fail "missing Supadrive installer welcome resource"
[[ -f "$TMP_ROOT/pkg/Resources/SupadriveConclusion.html" ]] || fail "missing Supadrive installer conclusion resource"
grep -Fq 'Congratulations!' "$TMP_ROOT/pkg/Resources/SupadriveConclusion.html" || fail "installer conclusion must congratulate after install"
grep -Fq 'Applications folder' "$TMP_ROOT/pkg/Resources/SupadriveConclusion.html" || fail "installer conclusion must mention Applications"
! grep -Fq 'You can move this installer to the Trash.' "$TMP_ROOT/pkg/Resources/SupadriveConclusion.html" || fail "installer conclusion must not mention Trash before Close; the prompt comes after Close"
[[ -f "$TMP_ROOT/pkg/Resources/SupadriveInstallerLogo.png" ]] || fail "missing Supadrive installer logo resource"
! grep -Fq '<img src="SupadriveInstallerLogo.png" alt="Supadrive">' "$TMP_ROOT/pkg/Resources/SupadriveWelcome.html" || fail "Supadrive installer welcome must not push content with an inline logo"
[[ -f "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Applications/Supadrive.app/Contents/Resources/AppIcon.icns" ]] || fail "Supadrive.app AppIcon resource is missing from package payload"
[[ -f "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Applications/Supadrive.app/Contents/Resources/Assets.car" ]] || fail "Supadrive.app asset catalog is missing from package payload"
[[ -f "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex/Contents/Resources/VolumeIcon.icns" ]] || fail "FSKit appex VolumeIcon resource is missing from package payload"
[[ -x "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Library/PrivilegedHelperTools/SupadriveMountpointKeeper" ]] || fail "Supadrive mountpoint repair helper is missing from package payload"
[[ -f "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Library/LaunchDaemons/com.jaehyeongpark.supadrive.mountpoint.plist" ]] || fail "Supadrive mountpoint repair LaunchDaemon is missing from package payload"
grep -Fq '/Library/PrivilegedHelperTools/SupadriveMountpointKeeper' "$TMP_ROOT/pkg/Supadrive-component.pkg/Payload/Library/LaunchDaemons/com.jaehyeongpark.supadrive.mountpoint.plist" || fail "Supadrive mountpoint LaunchDaemon must run the packaged repair helper"
[[ -x "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" ]] || fail "Supadrive installer must offer to move itself to the Trash after install"
grep -Fq 'Supadrive is in Applications. Move this installer to the Trash?' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" || fail "Trash offer helper must ask to move the installer"
grep -Fq 'waiting for Installer to close before trash offer' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" || fail "Trash offer must wait until the user closes Installer"
! grep -Fq '/bin/sleep 2' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" || fail "Trash offer must not delay the prompt after Close"
! grep -Fq 'tell application "Finder"' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" || fail "Trash offer must not ask Finder for Automation permission"
grep -Fq '.Trash' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/offer-trash" || fail "Trash offer must move the installer into the user Trash folder"
[[ -f "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/preinstall" ]] || fail "Supadrive installer must quit stale app processes before install"
grep -Fq '/Applications/Supadrive.app/Contents/MacOS/Electron' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/preinstall" || fail "Supadrive preinstall must target the installed Supadrive process"
grep -Fq 'SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/preinstall" || fail "Supadrive preinstall must target the mounted folder runtime"
grep -Fq 'stop --data-root' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/preinstall" || fail "Supadrive preinstall must stop the mounted folder runtime before replacing the app"
grep -Fq 'bootout "system/$MOUNTPOINT_SERVICE_LABEL"' "$TMP_ROOT/pkg/Supadrive-component.pkg/Scripts/preinstall" || fail "Supadrive preinstall must stop the old mountpoint service before replacement"

package_infos=()
while IFS= read -r path; do
  package_infos+=("$path")
done < <(find "$TMP_ROOT/pkg" -name PackageInfo -type f)

[[ "${#package_infos[@]}" -gt 0 ]] || fail "no PackageInfo files found in package"

found_supadrive_app=0
for package_info in "${package_infos[@]}"; do
  if grep -Fq 'Applications/Supadrive.app' "$package_info"; then
    found_supadrive_app=1
    if grep -Fq '<relocate>' "$package_info"; then
      fail "Supadrive.app package metadata is relocatable: $package_info"
    fi
    if ! grep -Fq 'path="./Applications/Supadrive.app"' "$package_info"; then
      fail "Supadrive.app package metadata has unexpected install path: $package_info"
    fi
  fi
done

[[ "$found_supadrive_app" -eq 1 ]] || fail "Supadrive.app metadata not found in package"

printf 'supadrivePkgNonrelocatable=pass\n'
