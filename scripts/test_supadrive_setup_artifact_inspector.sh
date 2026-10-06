#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/inspect_supadrive_setup_artifact.sh"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-setup-inspector-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

assert_contains() {
  local haystack="$1"
  local needle="$2"
  if ! grep -Fq "$needle" <<<"$haystack"; then
    printf 'error: missing %s\n%s\n' "$needle" "$haystack" >&2
    exit 1
  fi
}

portable_json="$TMP_ROOT/portable.supadrive-setup"
cat > "$portable_json" <<'JSON'
{
  "setupType": "supadrive-setup",
  "schemaVersion": 2,
  "exportedAt": "2026-06-03T00:00:00Z",
  "containsCredentials": true,
  "storageMode": "supadrive-hosted",
  "accountEmail": "person@example.com",
  "planName": "Supadrive Starter",
  "quotaBytes": 100000000000,
  "workspace": "Demo Workspace",
  "tenantID": "tenant-demo",
  "workspaceID": "workspace-demo",
  "storageProvider": "amazon-s3",
  "bucket": "demo-bucket",
  "region": "us-east-2",
  "controlKey": "_supadrive/control/demo/namespace.json",
  "priorityKey": "_supadrive/control/demo/priority.json",
  "credentials": {
    "accessKeyID": "AKIA_TEST",
    "secretAccessKey": "SECRET_SHOULD_NOT_PRINT",
    "sessionToken": "TOKEN_SHOULD_NOT_PRINT"
  }
}
JSON

portable_output="$("$SCRIPT" "$portable_json")"
assert_contains "$portable_output" "setupArtifactStatus=ready-to-import-and-validate"
assert_contains "$portable_output" "artifactKind=portable-setup"
assert_contains "$portable_output" "workspace=Demo Workspace"
assert_contains "$portable_output" "containsCredentials=yes"
assert_contains "$portable_output" "secretValuesPrinted=no"
if grep -Fq "SECRET_SHOULD_NOT_PRINT" <<<"$portable_output" || grep -Fq "TOKEN_SHOULD_NOT_PRINT" <<<"$portable_output"; then
  printf 'error: inspector printed secret material\n%s\n' "$portable_output" >&2
  exit 1
fi

setup_code="$(/usr/bin/python3 - "$portable_json" <<'PY'
import base64
import pathlib
import sys
data = pathlib.Path(sys.argv[1]).read_bytes()
encoded = base64.urlsafe_b64encode(data).decode().rstrip("=")
print("SUPADRIVE-SETUP-1:" + encoded)
PY
)"
code_output="$("$SCRIPT" "$setup_code")"
assert_contains "$code_output" "setupArtifactStatus=ready-to-import-and-validate"
assert_contains "$code_output" "containsCredentials=yes"

link_output="$("$SCRIPT" "supadrive://setup?code=$setup_code")"
assert_contains "$link_output" "setupArtifactStatus=ready-to-import-and-validate"
assert_contains "$link_output" "nextStep=open-with-supadrive-then-validate-metadata"

path_link_output="$("$SCRIPT" "supadrive://setup/$setup_code")"
assert_contains "$path_link_output" "setupArtifactStatus=ready-to-import-and-validate"
assert_contains "$path_link_output" "secretValuesPrinted=no"

single_slash_path_link_output="$("$SCRIPT" "supadrive:/setup/$setup_code")"
assert_contains "$single_slash_path_link_output" "setupArtifactStatus=ready-to-import-and-validate"
assert_contains "$single_slash_path_link_output" "secretValuesPrinted=no"

workspace_json="$TMP_ROOT/workspace.supadrive-setup"
cat > "$workspace_json" <<'JSON'
{
  "setupType": "supadrive-setup",
  "schemaVersion": 1,
  "workspace": "Demo Workspace",
  "tenantID": "tenant-demo",
  "workspaceID": "workspace-demo",
  "storageMode": "bring-your-own",
  "storageProvider": "amazon-s3",
  "bucket": "demo-bucket",
  "region": "us-east-2",
  "controlKey": "_supadrive/control/demo/namespace.json",
  "priorityKey": "_supadrive/control/demo/priority.json"
}
JSON
workspace_output="$("$SCRIPT" "$workspace_json")"
assert_contains "$workspace_output" "setupArtifactStatus=metadata-only-needs-credentials"
assert_contains "$workspace_output" "artifactKind=workspace-setup"
assert_contains "$workspace_output" "containsCredentials=no"

if "$SCRIPT" '{"setupType":"supadrive-setup"}' >/tmp/supadrive-bad-setup-inspect.out 2>&1; then
  printf 'error: incomplete setup should not be accepted as ready\n' >&2
  exit 1
fi
assert_contains "$(< /tmp/supadrive-bad-setup-inspect.out)" "setupArtifactStatus=incomplete"

printf 'supadriveSetupArtifactInspector=ready\n'
