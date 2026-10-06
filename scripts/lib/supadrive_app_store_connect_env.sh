#!/usr/bin/env bash

supadrive_first_non_empty() {
  local value
  for value in "$@"; do
    if [[ -n "$value" ]]; then
      printf '%s\n' "$value"
      return 0
    fi
  done
  return 1
}

supadrive_local_xcode_auth_env_file() {
  printf '%s\n' "${SUPADRIVE_XCODE_AUTH_ENV_FILE:-"$HOME/.supadrive/xcode-provisioning.env"}"
}

supadrive_load_local_app_store_connect_env() {
  local env_file
  env_file="$(supadrive_local_xcode_auth_env_file)"
  [[ -r "$env_file" ]] || return 0

  local saved_xcode_key_path saved_xcode_key_id saved_xcode_issuer_id
  local saved_notary_key_path saved_notary_key_id saved_notary_issuer_id
  local loaded_xcode_key_path loaded_xcode_key_id loaded_xcode_issuer_id
  saved_xcode_key_path="$(supadrive_xcode_auth_key_path || true)"
  saved_xcode_key_id="$(supadrive_xcode_auth_key_id || true)"
  saved_xcode_issuer_id="$(supadrive_xcode_auth_issuer_id || true)"
  saved_notary_key_path="$(supadrive_notary_key_path || true)"
  saved_notary_key_id="$(supadrive_notary_key_id || true)"
  saved_notary_issuer_id="$(supadrive_notary_issuer_id || true)"

  local preserved_env_vars=(
    APP_STORE_CONNECT_API_KEY_PATH
    APP_STORE_CONNECT_API_KEY_ID
    APP_STORE_CONNECT_ISSUER_ID
    APP_STORE_CONNECT_KEY_PATH
    APP_STORE_CONNECT_KEY_ID
    APP_STORE_CONNECT_API_ISSUER
    ASC_KEY_PATH
    ASC_KEY_ID
    ASC_ISSUER_ID
    SUPADRIVE_NOTARY_KEY_PATH
    SUPADRIVE_NOTARY_KEY_ID
    SUPADRIVE_NOTARY_ISSUER
    APP_STORE_CONNECT_NOTARY_KEY_PATH
    APP_STORE_CONNECT_NOTARY_KEY_ID
    APP_STORE_CONNECT_NOTARY_ISSUER_ID
  )
  local var
  for var in "${preserved_env_vars[@]}"; do
    eval "local supadrive_saved_$var=\"\${$var-}\""
    eval "local supadrive_had_$var=\"\${$var+x}\""
  done

  # shellcheck source=/dev/null
  source "$env_file"

  loaded_xcode_key_path="$(supadrive_xcode_auth_key_path || true)"
  loaded_xcode_key_id="$(supadrive_xcode_auth_key_id || true)"
  loaded_xcode_issuer_id="$(supadrive_xcode_auth_issuer_id || true)"

  # The default local file is for Xcode provisioning. Do not let it silently
  # replace explicit notary configuration or the default notary keychain profile.
  for var in "${preserved_env_vars[@]}"; do
    eval "if [[ -n \"\${supadrive_had_$var:-}\" ]]; then export $var=\"\${supadrive_saved_$var}\"; else unset $var; fi"
  done

  # Values already present in the caller's environment are intentional and must
  # win over Supadrive's default local file.
  if [[ -n "$saved_xcode_key_path" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_PATH="$saved_xcode_key_path"
  elif [[ -n "$loaded_xcode_key_path" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_PATH="$loaded_xcode_key_path"
  fi
  if [[ -n "$saved_xcode_key_id" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_ID="$saved_xcode_key_id"
  elif [[ -n "$loaded_xcode_key_id" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_ID="$loaded_xcode_key_id"
  fi
  if [[ -n "$saved_xcode_issuer_id" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID="$saved_xcode_issuer_id"
  elif [[ -n "$loaded_xcode_issuer_id" ]]; then
    export SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID="$loaded_xcode_issuer_id"
  fi
  if [[ -n "$saved_notary_key_path" ]]; then
    export SUPADRIVE_NOTARY_KEY_PATH="$saved_notary_key_path"
  fi
  if [[ -n "$saved_notary_key_id" ]]; then
    export SUPADRIVE_NOTARY_KEY_ID="$saved_notary_key_id"
  fi
  if [[ -n "$saved_notary_issuer_id" ]]; then
    export SUPADRIVE_NOTARY_ISSUER="$saved_notary_issuer_id"
  fi
}

supadrive_xcode_auth_key_path() {
  supadrive_first_non_empty \
    "${SUPADRIVE_XCODE_AUTH_KEY_PATH:-}" \
    "${APP_STORE_CONNECT_API_KEY_PATH:-}" \
    "${APP_STORE_CONNECT_KEY_PATH:-}" \
    "${ASC_KEY_PATH:-}"
}

supadrive_xcode_auth_key_id() {
  supadrive_first_non_empty \
    "${SUPADRIVE_XCODE_AUTH_KEY_ID:-}" \
    "${APP_STORE_CONNECT_API_KEY_ID:-}" \
    "${APP_STORE_CONNECT_KEY_ID:-}" \
    "${ASC_KEY_ID:-}"
}

supadrive_xcode_auth_issuer_id() {
  supadrive_first_non_empty \
    "${SUPADRIVE_XCODE_AUTH_KEY_ISSUER_ID:-}" \
    "${APP_STORE_CONNECT_ISSUER_ID:-}" \
    "${APP_STORE_CONNECT_API_ISSUER:-}" \
    "${ASC_ISSUER_ID:-}"
}

supadrive_notary_key_path() {
  supadrive_first_non_empty \
    "${SUPADRIVE_NOTARY_KEY_PATH:-}" \
    "${APP_STORE_CONNECT_NOTARY_KEY_PATH:-}" \
    "${APP_STORE_CONNECT_API_KEY_PATH:-}" \
    "${APP_STORE_CONNECT_KEY_PATH:-}" \
    "${ASC_KEY_PATH:-}"
}

supadrive_notary_key_id() {
  supadrive_first_non_empty \
    "${SUPADRIVE_NOTARY_KEY_ID:-}" \
    "${APP_STORE_CONNECT_NOTARY_KEY_ID:-}" \
    "${APP_STORE_CONNECT_API_KEY_ID:-}" \
    "${APP_STORE_CONNECT_KEY_ID:-}" \
    "${ASC_KEY_ID:-}"
}

supadrive_notary_issuer_id() {
  supadrive_first_non_empty \
    "${SUPADRIVE_NOTARY_ISSUER:-}" \
    "${APP_STORE_CONNECT_NOTARY_ISSUER_ID:-}" \
    "${APP_STORE_CONNECT_ISSUER_ID:-}" \
    "${APP_STORE_CONNECT_API_ISSUER:-}" \
    "${ASC_ISSUER_ID:-}"
}
