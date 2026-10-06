#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/supadrive-product-flow.XXXXXX")"
DB_PATH="$TMP_ROOT/Account.sqlite"
LOG_PATH="$TMP_ROOT/account.log"
PORT="$(python3 - <<'PY'
import socket

with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    s.bind(("127.0.0.1", 0))
    print(s.getsockname()[1])
PY
)"
BASE_URL="http://127.0.0.1:$PORT"
HOST_SWIFT="$ROOT/apps/macos/App"

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

require_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$file"; then
      printf 'missing product flow marker in %s: %s\n' "$file" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq -- "$literal" "$file"; then
    printf 'missing product flow marker in %s: %s\n' "$file" "$literal" >&2
    return 1
  fi
}

SUPADRIVE_ACCOUNT_ALLOW_DIRECT_LOGIN=1 \
SUPADRIVE_ACCOUNT_RETURN_LOGIN_CODES=1 \
SUPADRIVE_ACCOUNT_DB="$DB_PATH" \
GOCACHE="${GOCACHE:-/private/tmp/supadrive-go-cache}" \
go -C runtime run ./cmd/supadrive-account serve \
  --addr "127.0.0.1:$PORT" \
  --default-bucket "supadrive-product-flow-bucket" \
  --default-region "us-east-2" \
  --default-prefix "_supadrive/product-flow" \
  >"$LOG_PATH" 2>&1 &
SERVER_PID=$!

python3 - "$BASE_URL" "$DB_PATH" <<'PY'
import json
import sqlite3
import sys
import time
import urllib.error
import urllib.request

base_url = sys.argv[1].rstrip("/")
db_path = sys.argv[2]

def post(path, payload, token=None):
    data = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        base_url + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    if token:
        request.add_header("Authorization", "Bearer " + token)
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.loads(response.read().decode("utf-8"))

last_error = None
for _ in range(60):
    try:
        user = post("/v1/users", {"email": "flow-check@example.com", "name": "Flow Check"})
        break
    except Exception as exc:
        last_error = exc
        time.sleep(0.15)
else:
    raise SystemExit(f"account service did not become ready: {last_error}")

team = post("/v1/teams", {
    "ownerUserID": user["id"],
    "name": "Flow Connect Folder",
    "workspace": "Flow Connect Folder",
    "plan": "Supadrive Starter",
    "quotaBytes": 100_000_000_000,
    "deviceID": "product-flow-device",
})

token = team.get("sessionToken")
if not token:
    raise SystemExit("team creation did not return a session token")

app_config = team.get("appConfig") or {}
for key in ["tenantID", "workspaceID", "controlKey", "priorityKey", "bucket", "region"]:
    if not app_config.get(key):
        raise SystemExit(f"app config missing {key}")

if app_config["bucket"] != "supadrive-product-flow-bucket":
    raise SystemExit("team did not receive Supadrive-managed bucket default")
if app_config["region"] != "us-east-2":
    raise SystemExit("team did not receive Supadrive-managed region default")
if not app_config["controlKey"].startswith("_supadrive/product-flow/control/teams/"):
    raise SystemExit("control key is not scoped under the Supadrive-managed storage root")

file_space = post(
    f"/v1/teams/{team['team']['id']}/workspaces/{team['workspace']['id']}/file-spaces",
    {"name": "Design Review", "deviceID": "product-flow-device"},
    token=token,
)
fs = file_space.get("fileSpace") or {}
fs_config = file_space.get("appConfig") or {}
if fs.get("name") != "Design Review":
    raise SystemExit("filespace name mismatch")
if not fs_config.get("fileSpaceID") or fs_config.get("fileSpace") != "Design Review":
    raise SystemExit("filespace app config missing selected filespace")
if not fs_config.get("prefix", "").startswith("_supadrive/product-flow/objects/teams/"):
    raise SystemExit("filespace prefix is not scoped under the Supadrive-managed storage root")

login_code = post("/v1/login/code", {"email": "flow-check@example.com"})
if not login_code.get("devCode"):
    raise SystemExit("sign-in code flow did not return dev delivery code in local mode")
verified = post("/v1/login/verify", {
    "email": "flow-check@example.com",
    "code": login_code["devCode"],
    "deviceID": "product-flow-device-2",
})
if not verified.get("sessionToken"):
    raise SystemExit("sign-in verification did not return a session token")

with sqlite3.connect(db_path) as db:
    tables = {row[0] for row in db.execute("select name from sqlite_master where type='table'")}
    required = {"account_users", "account_teams", "account_workspaces", "account_file_spaces", "account_sessions"}
    missing = sorted(required - tables)
    if missing:
        raise SystemExit("sqlite missing tables: " + ",".join(missing))
    counts = {
        "users": db.execute("select count(*) from account_users").fetchone()[0],
        "teams": db.execute("select count(*) from account_teams").fetchone()[0],
        "workspaces": db.execute("select count(*) from account_workspaces").fetchone()[0],
        "file_spaces": db.execute("select count(*) from account_file_spaces").fetchone()[0],
    }
    if counts["users"] < 1 or counts["teams"] < 1 or counts["workspaces"] < 1 or counts["file_spaces"] < 1:
        raise SystemExit("sqlite persistence counts too low: " + repr(counts))

print("accountCreated=yes")
print("workspaceCreated=yes")
print("filespaceCreated=yes")
print("sessionRestoreReady=yes")
print("sqlitePersistence=yes")
print("storageMode=" + app_config.get("storageMode", ""))
print("bucket=" + app_config["bucket"])
print("region=" + app_config["region"])
print("filespaceName=" + fs["name"])
print("contentFetches=0")
PY

require_literal 'func requestCreateTeam(email: String, teamName: String)' "$HOST_SWIFT"
require_literal 'var membership: SupadriveAccountMembership?' "$HOST_SWIFT"
require_literal 'func requestCreateFileSpace(name: String)' "$HOST_SWIFT"
require_literal 'func requestSelectFileSpace(_ fileSpace: SupadriveAccountFileSpace)' "$HOST_SWIFT"
require_literal 'func requestAddFilesToSupadriveFolder()' "$HOST_SWIFT"
require_literal 'func requestPrepareSupadriveFolderAndStart()' "$HOST_SWIFT"
require_literal '"--return-login-codes"' "$HOST_SWIFT"
require_literal 'lastMessage = "Your Supadrive sign-in code is \(code)."' "$HOST_SWIFT"
require_literal 'var accountBackendDefaultBucket: String' "$HOST_SWIFT"
require_literal 'Self.privateDevStorageBucket' "$HOST_SWIFT"
require_literal 'var supadriveFolderPrimaryActionTitle: String' "$HOST_SWIFT"
require_literal 'var firstFileUploadPanel: some View' "$HOST_SWIFT"

printf 'supadriveProductAccountFilespaceFlow=account-workspace-filespace-sqlite\n'
