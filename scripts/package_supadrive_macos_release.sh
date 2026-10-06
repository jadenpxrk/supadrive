#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/lib/supadrive_app_store_connect_env.sh"
supadrive_load_local_app_store_connect_env
cd "$ROOT"

LOCAL_DEV=0
VALIDATE_APP=0
VALIDATE_INSTALLER=0
PREFLIGHT_ONLY=0
DIAGNOSE_ONLY=0
CHECK_NOTARY_SERVICE=0
PREPARE_XCODE_AUTH=0
NOTARY_KEY_PATH="$(supadrive_notary_key_path || true)"
NOTARY_KEY_ID="$(supadrive_notary_key_id || true)"
NOTARY_ISSUER="$(supadrive_notary_issuer_id || true)"
XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"
SKIP_APP_BUILD="${SUPADRIVE_SKIP_APP_BUILD:-0}"

usage() {
  cat <<'USAGE'
usage: scripts/package_supadrive_macos_release.sh [options]

Build Supadrive's macOS release artifacts.

Options:
  --local-dev            Skip notarization and allow unnotarized validation output.
  --validate-app         Run packaged-app validation by copying Supadrive.app locally.
  --validate-installer   Run installer validation through the pkg. Requires admin approval.
  --preflight-only       Check release signing/notarization prerequisites and exit.
  --diagnose             Write a release/package diagnostic report and exit.
  --notary-profile NAME  Use a notarytool keychain profile. Default: supadrive-notary.
  --notary-key PATH      Use an App Store Connect API key file for notarization.
  --notary-key-id ID     API key ID for --notary-key.
  --notary-issuer UUID   API issuer UUID for --notary-key.
  --check-notary-service Also verify notarytool can reach Apple's notary service.
  --xcode-auth-key PATH  App Store Connect API key for Xcode provisioning.
  --xcode-auth-key-id ID API key ID for --xcode-auth-key.
  --xcode-auth-issuer UUID
                         API issuer UUID for --xcode-auth-key.
                         Environment aliases are also accepted:
                         SUPADRIVE_XCODE_AUTH_*, APP_STORE_CONNECT_API_*,
                         APP_STORE_CONNECT_*, or ASC_*.
  --prepare-xcode-auth   Copy the App Store Connect AuthKey .p8 into Supadrive's
                         local key folder and auto-load it for this release.
                         Pass --xcode-auth-key PATH for a noninteractive local
                         key path, or omit it to choose the key with a macOS
                         file picker. Requires --xcode-auth-issuer.
                         --xcode-auth-key-id is optional when the file is named
                         AuthKey_KEYID.p8.
  --help                 Show this help.

Release builds should not use --local-dev.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local-dev)
      LOCAL_DEV=1
      shift
      ;;
    --validate-app)
      VALIDATE_APP=1
      shift
      ;;
    --validate-installer)
      VALIDATE_INSTALLER=1
      shift
      ;;
    --preflight-only)
      PREFLIGHT_ONLY=1
      shift
      ;;
    --diagnose)
      DIAGNOSE_ONLY=1
      shift
      ;;
    --notary-profile)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --notary-profile requires a value\n' >&2
        exit 1
      fi
      export SUPADRIVE_NOTARY_PROFILE="$2"
      shift 2
      ;;
    --notary-key)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --notary-key requires a path\n' >&2
        exit 1
      fi
      export SUPADRIVE_NOTARY_KEY_PATH="$2"
      NOTARY_KEY_PATH="$2"
      shift 2
      ;;
    --notary-key-id)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --notary-key-id requires a value\n' >&2
        exit 1
      fi
      export SUPADRIVE_NOTARY_KEY_ID="$2"
      NOTARY_KEY_ID="$2"
      shift 2
      ;;
    --notary-issuer)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --notary-issuer requires a value\n' >&2
        exit 1
      fi
      export SUPADRIVE_NOTARY_ISSUER="$2"
      NOTARY_ISSUER="$2"
      shift 2
      ;;
    --check-notary-service)
      CHECK_NOTARY_SERVICE=1
      shift
      ;;
    --prepare-xcode-auth)
      PREPARE_XCODE_AUTH=1
      shift
      ;;
    --xcode-auth-key)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --xcode-auth-key requires a path\n' >&2
        exit 1
      fi
      XCODE_AUTH_KEY_PATH="$2"
      export SUPADRIVE_XCODE_AUTH_KEY_PATH="$2"
      shift 2
      ;;
    --xcode-auth-key-id)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --xcode-auth-key-id requires a value\n' >&2
        exit 1
      fi
      XCODE_AUTH_KEY_ID="$2"
      export SUPADRIVE_XCODE_AUTH_KEY_ID="$2"
      shift 2
      ;;
    --xcode-auth-issuer)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf 'error: --xcode-auth-issuer requires a value\n' >&2
        exit 1
      fi
      XCODE_AUTH_KEY_ISSUER_ID="$2"
      export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID="$2"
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

if [[ "$PREPARE_XCODE_AUTH" == "1" ]]; then
  if [[ -z "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
    printf 'error: --prepare-xcode-auth requires --xcode-auth-issuer ISSUER_UUID\n' >&2
    exit 1
  fi
  prepare_args=(--issuer "$XCODE_AUTH_KEY_ISSUER_ID")
  if [[ -n "$XCODE_AUTH_KEY_PATH" ]]; then
    prepare_args+=(--source "$XCODE_AUTH_KEY_PATH")
  else
    prepare_args+=(--choose-source)
  fi
  if [[ -n "$XCODE_AUTH_KEY_ID" ]]; then
    prepare_args+=(--key-id "$XCODE_AUTH_KEY_ID")
  fi
  "$ROOT/scripts/prepare_supadrive_xcode_auth_key.sh" "${prepare_args[@]}"
  supadrive_load_local_app_store_connect_env
  XCODE_AUTH_KEY_PATH="$(supadrive_xcode_auth_key_path || true)"
  XCODE_AUTH_KEY_ID="$(supadrive_xcode_auth_key_id || true)"
  XCODE_AUTH_KEY_ISSUER_ID="$(supadrive_xcode_auth_issuer_id || true)"
fi

export SUPADRIVE_DEVELOPER_ID_DIST_DIR="${SUPADRIVE_DEVELOPER_ID_DIST_DIR:-"$ROOT/dist/SupadriveMacRelease/App"}"
export SUPADRIVE_DEVELOPER_ID_ZIP_PATH="${SUPADRIVE_DEVELOPER_ID_ZIP_PATH:-"$ROOT/dist/SupadriveMacRelease/Supadrive.zip"}"
export SUPADRIVE_DEVELOPER_ID_APP="${SUPADRIVE_DEVELOPER_ID_APP:-"$SUPADRIVE_DEVELOPER_ID_DIST_DIR/Supadrive.app"}"
export SUPADRIVE_PACKAGED_API_BASE_URL="${SUPADRIVE_PACKAGED_API_BASE_URL:-${SUPADRIVE_API_BASE_URL:-https://api.supadrive.app}}"
export SUPADRIVE_PKG_ROOT="${SUPADRIVE_PKG_ROOT:-"$ROOT/dist/SupadriveMacRelease/pkg-root"}"
export SUPADRIVE_PKG_SCRIPTS="${SUPADRIVE_PKG_SCRIPTS:-"$ROOT/dist/SupadriveMacRelease/pkg-scripts"}"
export SUPADRIVE_COMPONENT_PKG_PATH="${SUPADRIVE_COMPONENT_PKG_PATH:-"$ROOT/dist/SupadriveMacRelease/Supadrive-component.pkg"}"
export SUPADRIVE_PKG_PATH="${SUPADRIVE_PKG_PATH:-"$ROOT/dist/SupadriveMacRelease/Supadrive.pkg"}"
export SUPADRIVE_NOTARIZED_PKG_PATH="${SUPADRIVE_NOTARIZED_PKG_PATH:-"$ROOT/dist/SupadriveMacRelease/Supadrive-notarized.pkg"}"
export SUPADRIVE_NOTARY_PROFILE="${SUPADRIVE_NOTARY_PROFILE:-supadrive-notary}"
if [[ -n "$NOTARY_KEY_PATH" ]]; then
  export SUPADRIVE_NOTARY_KEY_PATH="$NOTARY_KEY_PATH"
fi
if [[ -n "$NOTARY_KEY_ID" ]]; then
  export SUPADRIVE_NOTARY_KEY_ID="$NOTARY_KEY_ID"
fi
if [[ -n "$NOTARY_ISSUER" ]]; then
  export SUPADRIVE_NOTARY_ISSUER="$NOTARY_ISSUER"
fi
if [[ -n "$XCODE_AUTH_KEY_PATH" ]]; then
  export SUPADRIVE_XCODE_AUTH_KEY_PATH="$XCODE_AUTH_KEY_PATH"
fi
if [[ -n "$XCODE_AUTH_KEY_ID" ]]; then
  export SUPADRIVE_XCODE_AUTH_KEY_ID="$XCODE_AUTH_KEY_ID"
fi
if [[ -n "$XCODE_AUTH_KEY_ISSUER_ID" ]]; then
  export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID="$XCODE_AUTH_KEY_ISSUER_ID"
fi

release_preflight_args=()
if [[ -n "${SUPADRIVE_NOTARY_PROFILE:-}" ]]; then
  release_preflight_args+=(--notary-profile "$SUPADRIVE_NOTARY_PROFILE")
fi
if [[ -n "$NOTARY_KEY_PATH" ]]; then
  release_preflight_args+=(--notary-key "$NOTARY_KEY_PATH")
  release_preflight_args+=(--notary-key-id "$NOTARY_KEY_ID")
  release_preflight_args+=(--notary-issuer "$NOTARY_ISSUER")
fi
if [[ "$CHECK_NOTARY_SERVICE" == "1" ]]; then
  release_preflight_args+=(--check-notary-service)
fi
if [[ -n "$XCODE_AUTH_KEY_PATH" ]]; then
  release_preflight_args+=(--xcode-auth-key "$XCODE_AUTH_KEY_PATH")
  release_preflight_args+=(--xcode-auth-key-id "$XCODE_AUTH_KEY_ID")
  release_preflight_args+=(--xcode-auth-issuer "$XCODE_AUTH_KEY_ISSUER_ID")
fi
if [[ "$SKIP_APP_BUILD" != "1" ]]; then
  release_preflight_args+=(--check-xcode-provisioning-auth)
fi

if [[ "$PREFLIGHT_ONLY" == "1" ]]; then
  "$ROOT/scripts/check_supadrive_release_prereqs.sh" "${release_preflight_args[@]}"
  exit 0
fi

if [[ "$DIAGNOSE_ONLY" == "1" ]]; then
  diagnose_args=(--notary-profile "$SUPADRIVE_NOTARY_PROFILE")
  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    diagnose_args+=(--notary-key "$NOTARY_KEY_PATH")
    diagnose_args+=(--notary-key-id "$NOTARY_KEY_ID")
    diagnose_args+=(--notary-issuer "$NOTARY_ISSUER")
  fi
  if [[ "$CHECK_NOTARY_SERVICE" == "1" ]]; then
    diagnose_args+=(--check-notary-service)
  fi
  if [[ -n "$XCODE_AUTH_KEY_PATH" ]]; then
    diagnose_args+=(--xcode-auth-key "$XCODE_AUTH_KEY_PATH")
    diagnose_args+=(--xcode-auth-key-id "$XCODE_AUTH_KEY_ID")
    diagnose_args+=(--xcode-auth-issuer "$XCODE_AUTH_KEY_ISSUER_ID")
  fi
  "$ROOT/scripts/diagnose_supadrive_macos_release.sh" "${diagnose_args[@]}"
  exit $?
fi

if [[ "$LOCAL_DEV" != "1" ]]; then
  "$ROOT/scripts/check_supadrive_release_prereqs.sh" "${release_preflight_args[@]}"
else
  preflight_args=()
  if [[ -n "${SUPADRIVE_NOTARY_PROFILE:-}" ]]; then
    preflight_args+=(--notary-profile "$SUPADRIVE_NOTARY_PROFILE")
  fi
  if [[ -n "$NOTARY_KEY_PATH" ]]; then
    preflight_args+=(--notary-key "$NOTARY_KEY_PATH")
    preflight_args+=(--notary-key-id "$NOTARY_KEY_ID")
    preflight_args+=(--notary-issuer "$NOTARY_ISSUER")
  fi
  if [[ "$SKIP_APP_BUILD" != "1" ]]; then
    preflight_args+=(--check-xcode-provisioning-auth)
  fi
  preflight_args+=(--local-dev)
  "$ROOT/scripts/check_supadrive_release_prereqs.sh" "${preflight_args[@]}"
fi

if [[ "$LOCAL_DEV" == "1" ]]; then
  export SUPADRIVE_SKIP_APP_NOTARY="${SUPADRIVE_SKIP_APP_NOTARY:-1}"
  export SUPADRIVE_SKIP_PKG_NOTARY="${SUPADRIVE_SKIP_PKG_NOTARY:-1}"
fi

"$ROOT/scripts/package_supadrive_developer_id_pkg.sh"

REPORT_DIR="$ROOT/dist/SupadriveMacRelease"
ARTIFACTS="$REPORT_DIR/RELEASE_ARTIFACTS.txt"
mkdir -p "$REPORT_DIR"

mode="release"
if [[ "$LOCAL_DEV" == "1" ]]; then
  mode="local-dev"
fi

{
  printf 'mode=%s\n' "$mode"
  printf 'app=%s\n' "$SUPADRIVE_DEVELOPER_ID_APP"
  printf 'appZip=%s\n' "$SUPADRIVE_DEVELOPER_ID_ZIP_PATH"
  printf 'pkg=%s\n' "$SUPADRIVE_PKG_PATH"
  printf 'componentPkg=%s\n' "$SUPADRIVE_COMPONENT_PKG_PATH"
  if [[ -e "$SUPADRIVE_NOTARIZED_PKG_PATH" ]]; then
    printf 'notarizedPkg=%s\n' "$SUPADRIVE_NOTARIZED_PKG_PATH"
  fi
  printf 'notaryProfile=%s\n' "$SUPADRIVE_NOTARY_PROFILE"
} > "$ARTIFACTS"

printf '== Package signature ==\n'
set +e
pkg_signature_output="$(pkgutil --check-signature "$SUPADRIVE_PKG_PATH" 2>&1)"
pkg_signature_status=$?
set -e
printf '%s\n' "$pkg_signature_output"
if [[ "$pkg_signature_status" != "0" ]]; then
  if [[ "$LOCAL_DEV" == "1" && "$pkg_signature_output" == *"Status: no signature"* ]]; then
    printf 'warning: local-dev pkg is unsigned\n' >&2
  else
    exit "$pkg_signature_status"
  fi
fi

printf '== Gatekeeper installer assessment ==\n'
set +e
spctl_output="$(/usr/sbin/spctl -a -vv -t install "$SUPADRIVE_PKG_PATH" 2>&1)"
spctl_status=$?
set -e
printf '%s\n' "$spctl_output"
if [[ "$spctl_status" != "0" ]]; then
  if [[ "$LOCAL_DEV" == "1" ]]; then
    if [[ "$spctl_output" == *"Unnotarized Developer ID"* ]]; then
      printf 'warning: local-dev pkg is signed but not notarized\n' >&2
    elif [[ "$spctl_output" == *"no usable signature"* || "$spctl_output" == *"rejected"* ]]; then
      printf 'warning: local-dev pkg is unsigned\n' >&2
    else
      printf 'error: installer Gatekeeper assessment failed\n' >&2
      exit "$spctl_status"
    fi
  else
    printf 'error: installer Gatekeeper assessment failed\n' >&2
    exit "$spctl_status"
  fi
fi

if [[ "$LOCAL_DEV" != "1" ]]; then
  if [[ ! -e "$SUPADRIVE_NOTARIZED_PKG_PATH" ]]; then
    printf 'error: expected notarized package was not produced: %s\n' "$SUPADRIVE_NOTARIZED_PKG_PATH" >&2
    exit 1
  fi
  xcrun stapler validate "$SUPADRIVE_PKG_PATH"
fi

if [[ "$VALIDATE_APP" == "1" ]]; then
  SUPADRIVE_ALLOW_UNNOTARIZED="$LOCAL_DEV" \
  SUPADRIVE_DEVELOPER_ID_APP="$SUPADRIVE_DEVELOPER_ID_APP" \
  SUPADRIVE_DEVELOPER_ID_PKG= \
  SUPADRIVE_INSTALLED_APP="${SUPADRIVE_INSTALLED_APP:-"$HOME/Applications/Supadrive.app"}" \
  "$ROOT/scripts/validate_supadrive_developer_id_install.sh"
fi

if [[ "${SUPADRIVE_VALIDATE_FIRST_LAUNCH:-0}" == "1" ]]; then
  SUPADRIVE_TEST_APP_PATH="$SUPADRIVE_DEVELOPER_ID_APP" \
  "$ROOT/scripts/test_supadrive_packaged_first_launch_home.sh"
fi

if [[ "$VALIDATE_INSTALLER" == "1" ]]; then
  SUPADRIVE_ALLOW_UNNOTARIZED="$LOCAL_DEV" \
  SUPADRIVE_DEVELOPER_ID_APP="$SUPADRIVE_DEVELOPER_ID_APP" \
  SUPADRIVE_DEVELOPER_ID_PKG="$SUPADRIVE_PKG_PATH" \
  SUPADRIVE_USE_ADMIN_INSTALLER=1 \
  "$ROOT/scripts/validate_supadrive_developer_id_install.sh"
fi

printf 'artifacts=%s\n' "$ARTIFACTS"
