#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env

NOTARY_PROFILE="${SUPADRIVE_NOTARY_PROFILE:-supadrive-notary}"
NOTARY_KEY_PATH="$(supadrive_notary_key_path || true)"
NOTARY_KEY_ID="$(supadrive_notary_key_id || true)"
NOTARY_ISSUER="$(supadrive_notary_issuer_id || true)"
CHECK_NOTARY_SERVICE=0
XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"
CHECK_XCODE_PROVISIONING_AUTH="${SUPADRIVE_CHECK_XCODE_PROVISIONING_AUTH:-1}"
LOCAL_DEV=0

usage() {
  cat <<'USAGE'
usage: scripts/check_supadrive_release_prereqs.sh [options]

Checks the local Mac prerequisites for a buyer-grade Supadrive macOS package before
running the long archive/sign/notarize build.

Options:
  --notary-profile NAME  Use a notarytool keychain profile. Default: supadrive-notary.
  --notary-key PATH      Use an App Store Connect API key file.
  --notary-key-id ID     API key ID for --notary-key.
  --notary-issuer UUID   API issuer UUID for --notary-key.
  --check-notary-service Run a live notarytool history check. Requires network.
  --xcode-auth-key PATH  App Store Connect API key for Xcode provisioning.
  --xcode-auth-key-id ID API key ID for --xcode-auth-key.
  --xcode-auth-issuer UUID
                         API issuer UUID for --xcode-auth-key.
                         Environment aliases are also accepted:
                         SUPADRIVE_XCODE_AUTH_*, APP_STORE_CONNECT_API_*,
                         APP_STORE_CONNECT_*, or ASC_*.
  --check-xcode-provisioning-auth
                         Fail unless Xcode can provision profiles via a local
                         account or a readable App Store Connect API key.
                         This check is on by default because Supadrive's FSKit
                         package cannot use a generic Mac Team profile.
  --local-dev            Warn, instead of failing, on Developer ID identities
                         and on checks that need login-keychain or GUI helpers.
                         Unsigned/ad-hoc local packages still need Xcode
                         provisioning authorization for the FSKit appex.
  --help                 Show this help.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --notary-profile)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --notary-profile requires a value\n' >&2; exit 1; }
      NOTARY_PROFILE="$2"
      shift 2
      ;;
    --notary-key)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --notary-key requires a path\n' >&2; exit 1; }
      NOTARY_KEY_PATH="$2"
      shift 2
      ;;
    --notary-key-id)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --notary-key-id requires a value\n' >&2; exit 1; }
      NOTARY_KEY_ID="$2"
      shift 2
      ;;
    --notary-issuer)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --notary-issuer requires a value\n' >&2; exit 1; }
      NOTARY_ISSUER="$2"
      shift 2
      ;;
    --check-notary-service)
      CHECK_NOTARY_SERVICE=1
      shift
      ;;
    --xcode-auth-key)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --xcode-auth-key requires a path\n' >&2; exit 1; }
      XCODE_AUTH_KEY_PATH="$2"
      shift 2
      ;;
    --xcode-auth-key-id)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --xcode-auth-key-id requires a value\n' >&2; exit 1; }
      XCODE_AUTH_KEY_ID="$2"
      shift 2
      ;;
    --xcode-auth-issuer)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --xcode-auth-issuer requires a value\n' >&2; exit 1; }
      XCODE_AUTH_KEY_ISSUER_ID="$2"
      shift 2
      ;;
    --check-xcode-provisioning-auth)
      CHECK_XCODE_PROVISIONING_AUTH=1
      shift
      ;;
    --local-dev)
      LOCAL_DEV=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'error: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

failures=0

check() {
  local name="$1"
  shift
  if "$@"; then
    printf '%s=ready\n' "$name"
  else
    printf '%s=missing\n' "$name"
    failures=$((failures + 1))
  fi
}

warn() {
  local name="$1"
  shift
  if "$@"; then
    printf '%s=ready\n' "$name"
  else
    printf '%s=missing\n' "$name"
    printf '%sHint=optional for --local-dev; continuing without it\n' "$name"
  fi
}

has_developer_id_application() {
  /usr/bin/security find-identity -v -p codesigning 2>/dev/null | /usr/bin/grep -q 'Developer ID Application:'
}

has_developer_id_installer() {
  /usr/bin/security find-identity -v -p basic 2>/dev/null | /usr/bin/grep -q 'Developer ID Installer:'
}

has_xcode() {
  /usr/bin/xcodebuild -version >/dev/null 2>&1
}

product_bundle_ids_ready() {
  "$ROOT/scripts/test_supadrive_bundle_metadata.sh" >/dev/null 2>&1
}

fskit_runtime_surface_ready() {
  "$ROOT/scripts/validate_supadrive_filesystem_surface.sh" >/dev/null 2>&1
}

setup_import_ready() {
  local host_plist="$ROOT/apps/macos/App/HostInfo.plist"
  "$ROOT/scripts/test_supadrive_setup_link_handling.sh" >/dev/null 2>&1 || return 1
  /usr/bin/python3 - "$host_plist" <<'PY'
import plistlib
import sys

with open(sys.argv[1], "rb") as fh:
    info = plistlib.load(fh)

document_types = info.get("CFBundleDocumentTypes", [])
exported_types = info.get("UTExportedTypeDeclarations", [])
url_types = info.get("CFBundleURLTypes", [])

def handles_uti(uti):
    return any(uti in doc.get("LSItemContentTypes", []) for doc in document_types)

def exports_extension(uti, ext):
    for decl in exported_types:
        if decl.get("UTTypeIdentifier") != uti:
            continue
        tags = decl.get("UTTypeTagSpecification", {})
        exts = tags.get("public.filename-extension", [])
        if isinstance(exts, str):
            exts = [exts]
        if ext in exts:
            return True
    return False

def handles_scheme(scheme):
    scheme = scheme.lower()
    for url_type in url_types:
        if any(str(item).lower() == scheme for item in url_type.get("CFBundleURLSchemes", [])):
            return True
    return False

def document_type_named(uti, expected_name):
    for doc in document_types:
        if uti in doc.get("LSItemContentTypes", []) and doc.get("CFBundleTypeName") == expected_name:
            return True
    return False

def exported_type_named(uti, expected_description):
    return any(
        decl.get("UTTypeIdentifier") == uti and decl.get("UTTypeDescription") == expected_description
        for decl in exported_types
    )

def url_type_named(scheme, expected_name):
    scheme = scheme.lower()
    for url_type in url_types:
        if url_type.get("CFBundleURLName") != expected_name:
            continue
        if any(str(item).lower() == scheme for item in url_type.get("CFBundleURLSchemes", [])):
            return True
    return False

if (
    handles_uti("dev.supadrive.setup")
    and handles_uti("dev.supadrive.workspace")
    and exports_extension("dev.supadrive.setup", "supadrive-setup")
    and exports_extension("dev.supadrive.workspace", "supadrive-workspace")
    and handles_scheme("supadrive")
    and document_type_named("dev.supadrive.setup", "Supadrive Invite")
    and document_type_named("dev.supadrive.workspace", "Supadrive Workspace")
    and exported_type_named("dev.supadrive.setup", "Supadrive Invite")
    and exported_type_named("dev.supadrive.workspace", "Supadrive Workspace")
    and url_type_named("supadrive", "Supadrive Invite Link")
):
    sys.exit(0)
sys.exit(1)
PY
}

diagnostics_redaction_ready() {
  local host_swift="$ROOT/apps/macos/App"
  [[ -d "$host_swift" ]] || return 1
  /usr/bin/grep -RFq --include='*.swift' -- 'secretValuesIncluded=no' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'SUPADRIVE-SETUP-1:<redacted>' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'supadrive://setup?<redacted>' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'AWS_SECRET_ACCESS_KEY' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'AWS_SESSION_TOKEN' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'secretAccessKey' "$host_swift" &&
    /usr/bin/grep -RFq --include='*.swift' -- 'sessionToken' "$host_swift"
}

mountpoint_postinstall_ready() {
  "$ROOT/scripts/test_supadrive_mountpoint_postinstall.sh" >/dev/null 2>&1
}

product_mount_path_ready() {
  "$ROOT/scripts/test_supadrive_product_mount_path.sh" >/dev/null 2>&1
}

runtime_binary_names_ready() {
  "$ROOT/scripts/test_supadrive_runtime_binary_names.sh" >/dev/null 2>&1
}

product_validation_collector_ready() {
  "$ROOT/scripts/test_supadrive_product_validation_collector.sh" >/dev/null 2>&1
}

setup_artifact_inspector_ready() {
  "$ROOT/scripts/test_supadrive_setup_artifact_inspector.sh" >/dev/null 2>&1
}

support_playback_reports_ready() {
  "$ROOT/scripts/test_supadrive_app_product_check.sh" >/dev/null 2>&1
}

spotlight_ux_ready() {
  "$ROOT/scripts/test_supadrive_spotlight_ux.sh" >/dev/null 2>&1
}

stop_busy_ux_ready() {
  "$ROOT/scripts/test_supadrive_stop_busy_ux.sh" >/dev/null 2>&1
}

product_language_ready() {
  "$ROOT/scripts/test_supadrive_product_language.sh" >/dev/null 2>&1
}

product_menu_ux_ready() {
  "$ROOT/scripts/test_supadrive_product_menu_ux.sh" >/dev/null 2>&1
}

account_surface_ux_ready() {
  "$ROOT/scripts/test_supadrive_account_surface_ux.sh" >/dev/null 2>&1
}

product_account_filespace_flow_ready() {
  "$ROOT/scripts/test_supadrive_product_account_filespace_flow.sh" >/dev/null 2>&1
}

clean_first_launch_product_flow_ready() {
  "$ROOT/scripts/test_supadrive_clean_first_launch_product_flow.sh" >/dev/null 2>&1
}

first_file_upload_flow_ready() {
  "$ROOT/scripts/test_supadrive_first_file_upload_flow.sh" >/dev/null 2>&1
}

account_usage_ux_ready() {
  "$ROOT/scripts/test_supadrive_account_usage_ux.sh" >/dev/null 2>&1
}

status_refresh_ux_ready() {
  "$ROOT/scripts/test_supadrive_status_refresh_ux.sh" >/dev/null 2>&1
}

onboarding_setup_ux_ready() {
  "$ROOT/scripts/test_supadrive_onboarding_setup_ux.sh" >/dev/null 2>&1
}

filesystem_approval_ux_ready() {
  "$ROOT/scripts/test_supadrive_filesystem_approval_ux.sh" >/dev/null 2>&1
}

setup_request_ux_ready() {
  "$ROOT/scripts/test_supadrive_setup_request_ux.sh" >/dev/null 2>&1
}

release_prereq_guidance_ready() {
  "$ROOT/scripts/test_supadrive_release_prereq_guidance.sh" >/dev/null 2>&1
}

two_mac_validation_ux_ready() {
  "$ROOT/scripts/test_supadrive_two_mac_validation_ux.sh" >/dev/null 2>&1
}

mac_install_instructions_ux_ready() {
  "$ROOT/scripts/test_supadrive_mac_install_handoff_ux.sh" >/dev/null 2>&1
}

support_summary_ux_ready() {
  "$ROOT/scripts/test_supadrive_support_summary_ux.sh" >/dev/null 2>&1
}

support_folder_ux_ready() {
  "$ROOT/scripts/test_supadrive_support_folder_ux.sh" >/dev/null 2>&1
}

media_validation_checklist_ux_ready() {
  "$ROOT/scripts/test_supadrive_media_validation_checklist_ux.sh" >/dev/null 2>&1
}

xcode_provisioning_api_key_ready() {
  [[ -n "$XCODE_AUTH_KEY_PATH" && -n "$XCODE_AUTH_KEY_ID" && -n "$XCODE_AUTH_KEY_ISSUER_ID" ]] || return 1
  [[ -f "$XCODE_AUTH_KEY_PATH" ]] || return 1
  /usr/bin/head -c 1 "$XCODE_AUTH_KEY_PATH" >/dev/null 2>&1
}

xcode_provisioning_api_key_problem() {
  if [[ -z "$XCODE_AUTH_KEY_PATH" && -z "$XCODE_AUTH_KEY_ID" && -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'missing App Store Connect API key environment. Supadrive auto-loads %s when readable. Accepted env names: SUPADRIVE_XCODE_AUTH_*, APP_STORE_CONNECT_API_*, APP_STORE_CONNECT_*, or ASC_*.\n' "$(supadrive_local_xcode_auth_env_file)"
    return 0
  fi
  if [[ -z "$XCODE_AUTH_KEY_PATH" || -z "$XCODE_AUTH_KEY_ID" || -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'Xcode provisioning API key path, key ID, and issuer ID must be set together. Accepted env names: SUPADRIVE_XCODE_AUTH_*, APP_STORE_CONNECT_API_*, APP_STORE_CONNECT_*, or ASC_*.\n'
    return 0
  fi
  if [[ ! -f "$XCODE_AUTH_KEY_PATH" ]]; then
    printf 'API key file does not exist: %s\n' "$XCODE_AUTH_KEY_PATH"
    return 0
  fi
  if ! /usr/bin/head -c 1 "$XCODE_AUTH_KEY_PATH" >/dev/null 2>&1; then
    printf 'API key file exists but is not readable by this process: %s. If it is in iCloud Drive, download/copy it to a local folder, then run scripts/prepare_supadrive_xcode_auth_key.sh --source LOCAL_KEY --key-id %s --issuer %s.\n' "$XCODE_AUTH_KEY_PATH" "$XCODE_AUTH_KEY_ID" "$XCODE_AUTH_KEY_ISSUER_ID"
    return 0
  fi
  printf 'unknown API key problem\n'
}

xcode_account_ready() {
  local accounts
  accounts="$(/usr/bin/defaults read com.apple.dt.Xcode DVTDeveloperAccountManagerAppleIDLists 2>/dev/null || true)"
  printf '%s\n' "$accounts" | /usr/bin/grep -Eiq 'Account|AppleID|username|email|DSID'
}

xcode_cached_team_id() {
  local team
  team="$(/usr/bin/defaults read com.apple.dt.Xcode IDEProvisioningTeamManagerLastSelectedTeamID 2>/dev/null || true)"
  if [[ -n "$team" ]]; then
    printf '%s\n' "$team"
    return 0
  fi
  /usr/bin/defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2>/dev/null |
    /usr/bin/awk -F= '/teamID/ { gsub(/[ ;"]/, "", $2); print $2; exit }'
}

xcode_cached_team_summary() {
  local team
  team="$(xcode_cached_team_id || true)"
  if [[ -n "$team" ]]; then
    printf 'cached team %s is present, but Xcode has no active account/API key for provisioning updates. xcodebuild will fail with "No Accounts" and may fall back to a generic Mac Team profile that lacks the FSKit entitlement.\n' "$team"
  else
    printf 'no active Xcode account/API key was found.\n'
  fi
}

xcode_provisioning_auth_ready() {
  xcode_provisioning_api_key_ready || xcode_account_ready
}

notary_key_ready() {
  [[ -n "$NOTARY_KEY_PATH" && -n "$NOTARY_KEY_ID" && -n "$NOTARY_ISSUER" ]] || return 1
  [[ -f "$NOTARY_KEY_PATH" ]] || return 1
  /usr/bin/head -c 1 "$NOTARY_KEY_PATH" >/dev/null 2>&1
}

notary_profile_ready() {
  [[ -n "$NOTARY_PROFILE" ]] || return 1
  [[ "$CHECK_NOTARY_SERVICE" == "1" ]] || return 0
  /usr/bin/xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" --output-format json --no-progress >/dev/null 2>&1
}

printf 'supadriveReleasePrereqCheck=started\n'
check xcode has_xcode
if [[ "$LOCAL_DEV" == "1" ]]; then
  warn developerIDApplication has_developer_id_application
  warn developerIDInstaller has_developer_id_installer
else
  check developerIDApplication has_developer_id_application
  check developerIDInstaller has_developer_id_installer
fi
if ! has_developer_id_application; then
  printf 'developerIDApplicationHint=Install a Developer ID Application certificate with its private key in this Mac login keychain, then verify `security find-identity -v -p codesigning` shows it as valid. If Keychain Access shows the certificate but this check says missing, unlock the login keychain or rerun this preflight from a non-sandboxed terminal/Codex approval that can access the login keychain.\n'
fi
if ! has_developer_id_installer; then
  printf 'developerIDInstallerHint=Install a Developer ID Installer certificate with its private key in this Mac login keychain, then verify `security find-identity -v -p basic` shows it as valid. If Keychain Access shows the certificate but this check says missing, unlock the login keychain or rerun this preflight from a non-sandboxed terminal/Codex approval that can access the login keychain. The pkg installer cannot be signed without this identity.\n'
fi
if [[ "$LOCAL_DEV" == "1" ]]; then
  warn productBundleIDs product_bundle_ids_ready
else
  check productBundleIDs product_bundle_ids_ready
fi
check filesystemSurface fskit_runtime_surface_ready
check setupImport setup_import_ready
check diagnosticsRedaction diagnostics_redaction_ready
if [[ "$LOCAL_DEV" == "1" ]]; then
  warn mountpointPostinstall mountpoint_postinstall_ready
else
  check mountpointPostinstall mountpoint_postinstall_ready
fi
check productMountPath product_mount_path_ready
check runtimeBinaryNames runtime_binary_names_ready
check productValidationCollector product_validation_collector_ready
check setupArtifactInspector setup_artifact_inspector_ready
check supportPlaybackReports support_playback_reports_ready
check spotlightUX spotlight_ux_ready
check stopBusyUX stop_busy_ux_ready
check productLanguage product_language_ready
check productMenuUX product_menu_ux_ready
check accountSurfaceUX account_surface_ux_ready
check productAccountFilespaceFlow product_account_filespace_flow_ready
check cleanFirstLaunchProductFlow clean_first_launch_product_flow_ready
check firstFileUploadFlow first_file_upload_flow_ready
check accountUsageUX account_usage_ux_ready
check statusRefreshUX status_refresh_ux_ready
check onboardingSetupUX onboarding_setup_ux_ready
check filesystemApprovalUX filesystem_approval_ux_ready
check setupRequestUX setup_request_ux_ready
check releasePrereqGuidance release_prereq_guidance_ready
check twoMacValidationUX two_mac_validation_ux_ready
check macInstallInstructionsUX mac_install_instructions_ux_ready
check supportSummaryUX support_summary_ux_ready
check supportFolderUX support_folder_ux_ready
check mediaValidationChecklistUX media_validation_checklist_ux_ready
if [[ "$CHECK_XCODE_PROVISIONING_AUTH" == "1" ]]; then
  check xcodeProvisioningAuth xcode_provisioning_auth_ready
  if xcode_provisioning_api_key_ready; then
    printf 'xcodeProvisioningAuthMode=api-key\n'
    printf 'xcodeAuthKeyPath=%s\n' "$XCODE_AUTH_KEY_PATH"
  elif xcode_account_ready; then
    printf 'xcodeProvisioningAuthMode=xcode-account\n'
  else
    printf 'xcodeProvisioningAuthMode=missing\n'
    printf 'xcodeProvisioningProblem=%s\n' "$(xcode_provisioning_api_key_problem)"
    printf 'xcodeProvisioningXcodeState=%s\n' "$(xcode_cached_team_summary)"
    printf 'xcodeProvisioningAutoEnvFile=%s\n' "$(supadrive_local_xcode_auth_env_file)"
    printf 'xcodeProvisioningAcceptedEnv=SUPADRIVE_XCODE_AUTH_KEY_PATH/SUPADRIVE_XCODE_AUTH_KEY_ID/SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID or APP_STORE_CONNECT_API_KEY_PATH/APP_STORE_CONNECT_API_KEY_ID/APP_STORE_CONNECT_ISSUER_ID or ASC_KEY_PATH/ASC_KEY_ID/ASC_ISSUER_ID\n'
    printf 'xcodeProvisioningPrepareCommand=scripts/prepare_supadrive_xcode_auth_key.sh --source /path/to/AuthKey_KEYID.p8 --key-id KEY_ID --issuer ISSUER_UUID\n'
    printf 'xcodeProvisioningChooseCommand=scripts/prepare_supadrive_xcode_auth_key.sh --choose-source --key-id KEY_ID --issuer ISSUER_UUID\n'
    printf 'xcodeProvisioningReleaseLocalKeyCommand=scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key /path/to/AuthKey_KEYID.p8 --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID\n'
    printf 'xcodeProvisioningReleaseCommand=scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID\n'
    printf 'xcodeProvisioningICloudHint=If the .p8 key is in iCloud Drive or macOS privacy blocks shell access, use --choose-source to select it with a macOS file picker, or copy it to a normal local folder first.\n'
    printf 'xcodeProvisioningPreflightCommand=scripts/package_supadrive_macos_release.sh --preflight-only\n'
    printf 'xcodeProvisioningHint=Attach an Apple Developer account in Xcode or prepare a readable App Store Connect API key with scripts/prepare_supadrive_xcode_auth_key.sh. FSKit package builds cannot use a generic Mac Team profile because the filesystem extension needs the FSKit capability.\n'
  fi
else
  printf 'xcodeProvisioningAuthCheck=skipped\n'
fi

if [[ -n "$NOTARY_KEY_PATH" ]]; then
  check notaryAPIKey notary_key_ready
  printf 'notaryCredentialMode=api-key\n'
  printf 'notaryKeyPath=%s\n' "$NOTARY_KEY_PATH"
elif [[ -n "$NOTARY_PROFILE" ]]; then
  check notaryProfile notary_profile_ready
  printf 'notaryCredentialMode=keychain-profile\n'
  printf 'notaryProfile=%s\n' "$NOTARY_PROFILE"
  if [[ "$CHECK_NOTARY_SERVICE" != "1" ]]; then
    printf 'notaryServiceCheck=skipped\n'
  fi
else
  printf 'notaryCredentials=missing\n'
  failures=$((failures + 1))
fi

if [[ "$failures" == "0" ]]; then
  printf 'supadriveReleasePrereqStatus=ready\n'
  exit 0
fi

printf 'supadriveReleasePrereqStatus=failed\n'
printf 'hint=Fix missing items before running scripts/package_supadrive_macos_release.sh. Local-dev FSKit packages still need Xcode provisioning authorization.\n'
exit 1
