#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env
APP_PATH="${SUPADRIVE_DEVELOPER_ID_APP:-"$ROOT/dist/SupadriveDeveloperIDApp/Supadrive.app"}"
REPORT_DIR="${SUPADRIVE_RELEASE_DIAGNOSTIC_DIR:-"$ROOT/dist/SupadriveMacRelease/Diagnostics"}"
TEAM_ID="${SUPADRIVE_TEAM_ID:-B9G2ULB279}"
NOTARY_PROFILE="${SUPADRIVE_NOTARY_PROFILE:-supadrive-notary}"
NOTARY_KEY_PATH="$(supadrive_notary_key_path || true)"
NOTARY_KEY_ID="$(supadrive_notary_key_id || true)"
NOTARY_ISSUER="$(supadrive_notary_issuer_id || true)"
CHECK_NOTARY_SERVICE=0
XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"

usage() {
  cat <<'USAGE'
usage: scripts/diagnose_supadrive_macos_release.sh [options]

Produces a single local report for Supadrive macOS release/package readiness. It does
not print secret values and does not build or install anything.

Options:
  --app PATH                 Supadrive.app artifact to validate if it exists.
  --report-dir PATH          Directory for diagnostic logs.
  --team ID                  Apple Developer Team ID.
  --notary-profile NAME      Notarytool keychain profile. Default: supadrive-notary.
  --notary-key PATH          App Store Connect API key for notarization.
  --notary-key-id ID         API key ID for --notary-key.
  --notary-issuer UUID       API issuer UUID for --notary-key.
  --check-notary-service     Also verify notarytool can reach Apple's service.
  --xcode-auth-key PATH      App Store Connect API key for Xcode provisioning.
  --xcode-auth-key-id ID     API key ID for --xcode-auth-key.
  --xcode-auth-issuer UUID   API issuer UUID for --xcode-auth-key.
  --help                     Show this help.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --app requires a path\n' >&2; exit 1; }
      APP_PATH="$2"
      shift 2
      ;;
    --report-dir)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --report-dir requires a path\n' >&2; exit 1; }
      REPORT_DIR="$2"
      shift 2
      ;;
    --team)
      [[ $# -ge 2 && -n "$2" ]] || { printf 'error: --team requires a value\n' >&2; exit 1; }
      TEAM_ID="$2"
      shift 2
      ;;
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

mkdir -p "$REPORT_DIR"

run_to_log() {
  local label="$1"
  shift
  local log_path="$REPORT_DIR/$label.log"
  set +e
  "$@" >"$log_path" 2>&1
  local status=$?
  set -e
  printf '%sExit=%s\n' "$label" "$status"
  printf '%sLog=%s\n' "$label" "$log_path"
  return "$status"
}

redacted_key_state() {
  if [[ -z "$XCODE_AUTH_KEY_PATH" && -z "$XCODE_AUTH_KEY_ID" && -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'xcodeAuthKeyConfigured=no\n'
    local team
    team="$(/usr/bin/defaults read com.apple.dt.Xcode IDEProvisioningTeamManagerLastSelectedTeamID 2>/dev/null || true)"
    if [[ -n "$team" ]]; then
      printf 'xcodeCachedTeam=%s\n' "$team"
      printf 'xcodeAuthKeyProblem=cached Xcode team is present, but no active Xcode account/API key is available for provisioning updates\n'
    fi
    return 0
  fi
  printf 'xcodeAuthKeyConfigured=yes\n'
  printf 'xcodeAuthKeyPath=%s\n' "$XCODE_AUTH_KEY_PATH"
  printf 'xcodeAuthKeyIDSet=%s\n' "$([[ -n "$XCODE_AUTH_KEY_ID" ]] && echo yes || echo no)"
  printf 'xcodeAuthIssuerSet=%s\n' "$([[ -n "$XCODE_AUTH_KEY_ISSUER_ID" ]] && echo yes || echo no)"
  if [[ -z "$XCODE_AUTH_KEY_PATH" || -z "$XCODE_AUTH_KEY_ID" || -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'xcodeAuthKeyReadable=no\n'
    printf 'xcodeAuthKeyProblem=all three Xcode auth values must be set together\n'
    return 0
  fi
  if [[ ! -f "$XCODE_AUTH_KEY_PATH" ]]; then
    printf 'xcodeAuthKeyReadable=no\n'
    printf 'xcodeAuthKeyProblem=file does not exist\n'
    return 0
  fi
  if /usr/bin/head -c 1 "$XCODE_AUTH_KEY_PATH" >/dev/null 2>&1; then
    printf 'xcodeAuthKeyReadable=yes\n'
  else
    printf 'xcodeAuthKeyReadable=no\n'
    if [[ "$XCODE_AUTH_KEY_PATH" == *"/Mobile Documents/"* ]]; then
      printf 'xcodeAuthKeyProblem=file is in iCloud Drive and this process cannot read it; download/copy it to a local folder, then run scripts/prepare_supadrive_xcode_auth_key.sh --source LOCAL_KEY --key-id %s --issuer %s\n' "$XCODE_AUTH_KEY_ID" "$XCODE_AUTH_KEY_ISSUER_ID"
    else
      printf 'xcodeAuthKeyProblem=file exists but this process cannot read it\n'
    fi
  fi
}

redacted_notary_state() {
  if [[ -n "$NOTARY_KEY_PATH" || -n "$NOTARY_KEY_ID" || -n "$NOTARY_ISSUER" ]]; then
    printf 'notaryCredentialMode=api-key\n'
    printf 'notaryKeyPath=%s\n' "$NOTARY_KEY_PATH"
    printf 'notaryKeyIDSet=%s\n' "$([[ -n "$NOTARY_KEY_ID" ]] && echo yes || echo no)"
    printf 'notaryIssuerSet=%s\n' "$([[ -n "$NOTARY_ISSUER" ]] && echo yes || echo no)"
    if [[ -z "$NOTARY_KEY_PATH" || -z "$NOTARY_KEY_ID" || -z "$NOTARY_ISSUER" ]]; then
      printf 'notaryKeyReadable=no\n'
      printf 'notaryKeyProblem=all three notary API key values must be set together\n'
      return 0
    fi
    if [[ ! -f "$NOTARY_KEY_PATH" ]]; then
      printf 'notaryKeyReadable=no\n'
      printf 'notaryKeyProblem=file does not exist\n'
      return 0
    fi
    if /usr/bin/head -c 1 "$NOTARY_KEY_PATH" >/dev/null 2>&1; then
      printf 'notaryKeyReadable=yes\n'
    else
      printf 'notaryKeyReadable=no\n'
      if [[ "$NOTARY_KEY_PATH" == *"/Mobile Documents/"* ]]; then
        printf 'notaryKeyProblem=file is in iCloud Drive and this process cannot read it; download/copy it to a local folder, or use scripts/prepare_supadrive_xcode_auth_key.sh with a local source path\n'
      else
        printf 'notaryKeyProblem=file exists but this process cannot read it\n'
      fi
    fi
    return 0
  fi
  printf 'notaryCredentialMode=keychain-profile\n'
  printf 'notaryProfile=%s\n' "$NOTARY_PROFILE"
}

extract_value() {
  local file="$1"
  local key="$2"
  awk -F= -v needle="$key" '$1 == needle { print substr($0, length($1) + 2); exit }' "$file" 2>/dev/null || true
}

printf 'supadriveMacReleaseDiagnostic=started\n'
printf 'reportDir=%s\n' "$REPORT_DIR"
printf 'appPath=%s\n' "$APP_PATH"
printf 'teamID=%s\n' "$TEAM_ID"
redacted_key_state
redacted_notary_state

prereq_args=(--check-xcode-provisioning-auth)
if [[ -n "$NOTARY_KEY_PATH" || -n "$NOTARY_KEY_ID" || -n "$NOTARY_ISSUER" ]]; then
  prereq_args+=(--notary-key "$NOTARY_KEY_PATH")
  prereq_args+=(--notary-key-id "$NOTARY_KEY_ID")
  prereq_args+=(--notary-issuer "$NOTARY_ISSUER")
else
  prereq_args+=(--notary-profile "$NOTARY_PROFILE")
fi
if [[ "$CHECK_NOTARY_SERVICE" == "1" ]]; then
  prereq_args+=(--check-notary-service)
fi
if [[ -n "$XCODE_AUTH_KEY_PATH" || -n "$XCODE_AUTH_KEY_ID" || -n "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
  prereq_args+=(--xcode-auth-key "$XCODE_AUTH_KEY_PATH")
  prereq_args+=(--xcode-auth-key-id "$XCODE_AUTH_KEY_ID")
  prereq_args+=(--xcode-auth-issuer "$XCODE_AUTH_KEY_ISSUER_ID")
fi

if run_to_log prereqs "$ROOT/scripts/check_supadrive_release_prereqs.sh" "${prereq_args[@]}"; then
  prereq_status="ready"
else
  prereq_status="failed"
fi
printf 'prereqStatus=%s\n' "$prereq_status"
sed -n '1,120p' "$REPORT_DIR/prereqs.log" > "$REPORT_DIR/prereqs.summary.log"

if [[ -d "$APP_PATH" ]]; then
  printf 'appArtifact=present\n'
  if run_to_log artifact "$ROOT/scripts/check_supadrive_macos_artifact.sh" --app "$APP_PATH" --team "$TEAM_ID"; then
    artifact_status="ready"
  else
    artifact_status="failed"
  fi
else
  printf 'appArtifact=missing\n'
  artifact_status="missing"
  printf 'artifactExit=skipped\n'
fi
printf 'artifactStatus=%s\n' "$artifact_status"

if [[ -e "$ROOT/dist/SupadriveMacRelease/Supadrive.pkg" ]]; then
  if run_to_log pkg-signature /usr/sbin/pkgutil --check-signature "$ROOT/dist/SupadriveMacRelease/Supadrive.pkg"; then
    printf 'pkgSignature=ready\n'
  else
    printf 'pkgSignature=failed\n'
  fi
else
  printf 'pkgSignature=missing\n'
fi

next_action="ready-to-run scripts/package_supadrive_macos_release.sh --local-dev"
if [[ "$prereq_status" != "ready" ]]; then
  auth_problem="$(extract_value "$REPORT_DIR/prereqs.log" xcodeProvisioningProblem)"
  if [[ -n "$auth_problem" ]]; then
    if [[ "$auth_problem" == *"not readable"* && -n "$XCODE_AUTH_KEY_ID" && -n "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
      next_action="copy the .p8 key to a readable local folder, then run scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key /path/to/AuthKey_${XCODE_AUTH_KEY_ID}.p8 --xcode-auth-key-id $XCODE_AUTH_KEY_ID --xcode-auth-issuer $XCODE_AUTH_KEY_ISSUER_ID; omit --xcode-auth-key only if you need the macOS file picker"
    else
      next_action="fix Xcode provisioning auth: $auth_problem. Prefer scripts/package_supadrive_macos_release.sh --preflight-only --prepare-xcode-auth --xcode-auth-key /path/to/AuthKey_KEYID.p8 --xcode-auth-key-id KEY_ID --xcode-auth-issuer ISSUER_UUID, then rerun preflight. Omit --xcode-auth-key only if you need the macOS file picker."
    fi
  else
    next_action="fix release prerequisites listed in $REPORT_DIR/prereqs.log"
  fi
elif [[ "$artifact_status" == "failed" ]]; then
  next_action="fix artifact signing/package errors listed in $REPORT_DIR/artifact.log"
elif [[ "$artifact_status" == "missing" ]]; then
  next_action="run scripts/package_supadrive_macos_release.sh --local-dev to produce Supadrive.app and Supadrive.pkg"
fi
printf 'nextAction=%s\n' "$next_action"

if [[ "$prereq_status" == "ready" && "$artifact_status" == "ready" ]]; then
  printf 'supadriveMacReleaseDiagnosticStatus=ready\n'
  exit 0
fi

printf 'supadriveMacReleaseDiagnosticStatus=needs-attention\n'
exit 1
