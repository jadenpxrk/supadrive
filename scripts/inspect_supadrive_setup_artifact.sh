#!/usr/bin/env bash
set -euo pipefail

INPUT=""
FROM_STDIN=0

usage() {
  cat <<'USAGE'
usage: scripts/inspect_supadrive_setup_artifact.sh [PATH | SETUP_CODE | SETUP_LINK]

Inspect a Supadrive setup file, setup code, or setup link without importing it and
without printing secret values. If no argument is provided, input is read from
stdin.

Output is key=value so it can be pasted into support notes or compared between
Macs. Secret access keys/session tokens are never printed.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --help|-h)
      usage
      exit 0
      ;;
    *)
      if [[ -n "$INPUT" ]]; then
        printf 'error: expected one setup artifact argument\n' >&2
        usage >&2
        exit 2
      fi
      INPUT="$1"
      shift
      ;;
  esac
done

if [[ -z "$INPUT" ]]; then
  FROM_STDIN=1
fi

/usr/bin/python3 - "$INPUT" "$FROM_STDIN" <<'PY'
import base64
import json
import os
import sys
from urllib.parse import parse_qs, unquote, urlparse

PREFIX = "SUPADRIVE-SETUP-1:"

input_arg = sys.argv[1]
from_stdin = sys.argv[2] == "1"


def fail(message):
    print(f"setupArtifactStatus=invalid")
    print(f"error={message}")
    sys.exit(1)


def emit(key, value):
    if value is None:
        value = ""
    if isinstance(value, bool):
        value = "yes" if value else "no"
    print(f"{key}={value}")


def read_input():
    if from_stdin:
        return sys.stdin.read()
    if os.path.exists(input_arg):
        with open(input_arg, "r", encoding="utf-8") as fh:
            return fh.read()
    return input_arg


def setup_payload_from_url(text):
    parsed = urlparse(text)
    if parsed.scheme.lower() != "supadrive":
        return None
    host = (parsed.netloc or "").lower()
    path = (parsed.path or "").lower()
    if host not in {"setup", "join"} and "setup" not in path and "join" not in path:
        return None
    query = parse_qs(parsed.query, keep_blank_values=False)
    for name in ("code", "setup", "payload", "text"):
        values = query.get(name)
        if values and values[0].strip():
            return values[0].strip()
    fragment = unquote(parsed.fragment or "").strip()
    if fragment:
        return fragment
    for part in (parsed.path or "").split("/"):
        decoded = unquote(part).strip()
        if not decoded:
            continue
        if decoded.lower() in {"setup", "join"}:
            continue
        return decoded
    return None


def decode_setup_code(text):
    trimmed = text.strip()
    url_payload = setup_payload_from_url(trimmed)
    if url_payload:
        return decode_setup_code(url_payload)
    compact = "".join(trimmed.split())
    if not compact.upper().startswith(PREFIX):
        return text
    encoded = compact[len(PREFIX):].replace("-", "+").replace("_", "/")
    remainder = len(encoded) % 4
    if remainder:
        encoded += "=" * (4 - remainder)
    try:
        return base64.b64decode(encoded).decode("utf-8")
    except Exception as exc:
        fail(f"Supadrive setup code is not valid: {exc}")


def first_non_empty(*values):
    for value in values:
        if value is not None and str(value).strip():
            return value
    return ""


raw = read_input()
decoded = decode_setup_code(raw)
try:
    payload = json.loads(decoded)
except Exception as exc:
    fail(f"setup artifact is not valid JSON after decoding: {exc}")

if not isinstance(payload, dict):
    fail("setup artifact JSON is not an object")

credentials = payload.get("credentials")
contains_credentials = bool(payload.get("containsCredentials")) or isinstance(credentials, dict)
has_access_key = isinstance(credentials, dict) and bool(credentials.get("accessKeyID"))
has_secret_key = isinstance(credentials, dict) and bool(credentials.get("secretAccessKey"))
has_session_token = isinstance(credentials, dict) and bool(credentials.get("sessionToken"))
setup_type = str(payload.get("setupType") or "supadrive-workspace")
schema_version = payload.get("schemaVersion", "")
workspace = first_non_empty(payload.get("workspace"), payload.get("workspaceName"))
workspace_id = first_non_empty(payload.get("workspaceID"), payload.get("workspaceId"))
tenant_id = first_non_empty(payload.get("tenantID"), payload.get("tenantId"))
storage_mode = first_non_empty(payload.get("storageMode"), "bring-your-own")
storage_provider = first_non_empty(payload.get("storageProvider"), "amazon-s3")
bucket = first_non_empty(payload.get("bucket"))
region = first_non_empty(payload.get("region"))
endpoint_url = first_non_empty(payload.get("endpointURL"), payload.get("endpointUrl"))
control_key = first_non_empty(payload.get("controlKey"))
priority_key = first_non_empty(payload.get("priorityKey"))
plan_name = first_non_empty(payload.get("planName"), "Supadrive Starter")
quota_bytes = payload.get("quotaBytes") or ""
account_email = first_non_empty(payload.get("accountEmail"))
prefix = first_non_empty(payload.get("prefix"))

required_missing = []
for label, value in (
    ("workspace", workspace),
    ("tenantID", tenant_id),
    ("workspaceID", workspace_id),
    ("bucket", bucket),
    ("region", region),
    ("controlKey", control_key),
    ("priorityKey", priority_key),
):
    if not str(value).strip():
        required_missing.append(label)

artifact_kind = "portable-setup" if contains_credentials or int(schema_version or 0) >= 2 else "workspace-setup"
if contains_credentials and (not has_access_key or not has_secret_key):
    required_missing.append("completeCredentials")

if required_missing:
    status = "incomplete"
elif contains_credentials:
    status = "ready-to-import-and-validate"
else:
    status = "metadata-only-needs-credentials"

emit("setupArtifactStatus", status)
emit("artifactKind", artifact_kind)
emit("setupType", setup_type)
emit("schemaVersion", schema_version)
emit("workspace", workspace)
emit("workspaceID", workspace_id)
emit("tenantID", tenant_id)
emit("accountEmailSet", bool(account_email))
emit("planName", plan_name)
emit("quotaBytes", quota_bytes)
emit("storageMode", storage_mode)
emit("storageProvider", storage_provider)
emit("bucketSet", bool(bucket))
emit("region", region)
emit("endpointURLSet", bool(endpoint_url))
emit("prefixSet", bool(prefix))
emit("controlKeySet", bool(control_key))
emit("priorityKeySet", bool(priority_key))
emit("containsCredentials", contains_credentials)
emit("accessKeyIDSet", has_access_key)
emit("secretAccessKeySet", has_secret_key)
emit("sessionTokenSet", has_session_token)
emit("secretValuesPrinted", False)
emit("missingFields", ",".join(required_missing))
if contains_credentials and not required_missing:
    emit("nextStep", "open-with-supadrive-then-validate-metadata")
elif not contains_credentials and not required_missing:
    emit("nextStep", "open-with-supadrive-add-credentials-then-validate-metadata")
else:
    emit("nextStep", "ask-sender-for-a-complete-supadrive-setup")
    sys.exit(1)
PY
