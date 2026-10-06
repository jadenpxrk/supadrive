#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
PKG_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_pkg.sh"
RELEASE_APP_SCRIPT="$ROOT/scripts/package_supadrive_developer_id_release_app.sh"
INTERNAL_INSTALL_SCRIPT="$ROOT/scripts/package_supadrive_internal_validation_install_app.sh"
PREINSTALL_SCRIPT="$ROOT/scripts/preinstall_supadrive_quit.sh"
POSTINSTALL_SCRIPT="$ROOT/scripts/install_supadrive_mountpoint.sh"
TRASH_OFFER_SCRIPT="$ROOT/scripts/offer_supadrive_installer_trash.sh"

require_literal() {
  local literal="$1"
  local file="${2:-$HOST_SWIFT}"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing Mac install instructions UX marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'missing Mac install instructions UX marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  local file="$2"
  if /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'stale Mac install instruction leaked in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

require_literal 'func requestCopyMacInstallInstructions()'
require_literal 'SupadriveMacInstallInstructions.make('
require_literal 'Button("Copy Install Instructions")'
require_literal 'Copied Mac install instructions. They include no secrets.'
require_literal 'enum SupadriveMacInstallInstructions'
require_literal 'Supadrive Mac Install Instructions'
require_literal 'opens Supadrive after installation so the user lands in Supadrive Home' "$PKG_SCRIPT"
require_literal 'Supadrive opens to Supadrive Home.' "$PKG_SCRIPT"
require_literal 'Normal setup uses Supadrive Home: account, workspace, filespace, Supadrive Folder.' "$PKG_SCRIPT"
require_literal '/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/supadrive-sync' "$PREINSTALL_SCRIPT"
require_literal 'stopped Supadrive filesystem helpers before install' "$PREINSTALL_SCRIPT"
require_literal 'PKG_ID="${SUPADRIVE_PKG_ID:-com.jaehyeongpark.supadrive.installer}"' "$PKG_SCRIPT"
require_literal 'INSTALLER_LOGO_SOURCE="${SUPADRIVE_INSTALLER_LOGO_SOURCE:-"$ROOT/apps/desktop/resources/icon.png"}"' "$PKG_SCRIPT"
require_literal '"$PKG_ROOT/Applications" \' "$PKG_SCRIPT"
require_literal '"$PKG_ROOT/Library/LaunchDaemons" \' "$PKG_SCRIPT"
require_literal '"$PKG_ROOT/Library/PrivilegedHelperTools" \' "$PKG_SCRIPT"
require_literal '<welcome file=\"SupadriveWelcome.html\" mime-type=\"text/html\"/>' "$PKG_SCRIPT"
require_literal '<conclusion file=\"SupadriveConclusion.html\" mime-type=\"text/html\"/>' "$PKG_SCRIPT"
require_literal 'Congratulations!' "$PKG_SCRIPT"
forbid_literal 'You can move this installer to the Trash.' "$PKG_SCRIPT"
require_literal 'waiting for Installer to close before trash offer' "$TRASH_OFFER_SCRIPT"
forbid_literal '/bin/sleep 2' "$TRASH_OFFER_SCRIPT"
require_literal 'offer_move_installer_to_trash' "$POSTINSTALL_SCRIPT"
require_literal 'offer-trash' "$POSTINSTALL_SCRIPT"
require_literal 'Supadrive is in Applications. Move this installer to the Trash?' "$TRASH_OFFER_SCRIPT"
forbid_literal 'tell application "Finder"' "$TRASH_OFFER_SCRIPT"
require_literal '.Trash' "$TRASH_OFFER_SCRIPT"
require_literal '<background file=\"SupadriveInstallerLogo.png\" mime-type=\"image/png\" alignment=\"bottomleft\" scaling=\"none\"/>' "$PKG_SCRIPT"
require_literal '--resources "$PKG_RESOURCES"' "$PKG_SCRIPT"
require_literal 'Supadrive connects the selected Space under Finder Locations automatically after the workspace, filespace, file list refresh, and Supadrive Folder access are ready.' "$RELEASE_APP_SCRIPT"
require_literal 'Supadrive connects the selected Space under Finder Locations automatically after the workspace, filespace, file list refresh, and Supadrive Folder access are ready.' "$INTERNAL_INSTALL_SCRIPT"
require_literal 'private var shouldRegisterSupadriveFolderPermission: Bool'
require_literal 'return appPath == "/Applications/Supadrive.app" || appPath.hasPrefix("/Applications/")'
require_literal 'Supadrive Folder permission registration skipped reason=\(reason) app is outside /Applications'
forbid_literal 'Start Supadrive' "$RELEASE_APP_SCRIPT"
forbid_literal 'Start Supadrive' "$INTERNAL_INSTALL_SCRIPT"
forbid_literal 'connection check' "$RELEASE_APP_SCRIPT"
forbid_literal 'connection check' "$INTERNAL_INSTALL_SCRIPT"
forbid_literal 'setup file' "$RELEASE_APP_SCRIPT"
forbid_literal 'setup file' "$INTERNAL_INSTALL_SCRIPT"
forbid_literal 'Supadrive Space' "$PKG_SCRIPT"
forbid_literal 'Supadrive Space' "$RELEASE_APP_SCRIPT"
forbid_literal 'Supadrive Space' "$INTERNAL_INSTALL_SCRIPT"
require_literal 'secretValuesIncluded=no'
require_literal 'setupLinkIncluded=no'
require_literal 'credentialsIncluded=no'
require_literal '[What To Send]'
require_literal '[Normal User Flow]'
require_literal '[Do Not Ask The User To Type]'
require_literal 'bucketNames=no'
require_literal 'awsProfiles=no'
require_literal 'endpointURLs=no'
require_literal 'controlKeys=no'
require_literal 'terminalCommands=no'
require_literal '[Supadrive Folder Permission Guidance]'
require_literal 'switchFailureMeaning='
require_literal 'visibleAllocation=0 bytes on disk'
require_literal 'backendReads=sparse byte ranges only'
require_literal 'sameLanRequired=no'
require_literal 'macBMountsMacA=no'

printf 'supadriveMacInstallInstructionsUX=ready\n'
