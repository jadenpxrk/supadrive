#!/usr/bin/env bash
set -euo pipefail

export GIT_PAGER=cat
export PAGER=cat
API="${SUPADRIVE_API_URL:-http://api:8080}"
EMAIL="e2e-$(date +%s)-$$@supadrive.test"
DEVICE_ID="linux-fuse-e2e-$$"
TMP_DIR="$(mktemp -d /tmp/supadrive-e2e-XXXXXX)"
MOUNT_POINTS=()
MOUNT_PIDS=()
MOUNT_LOGS=()
FAILED=0

dump_logs() {
  for i in "${!MOUNT_LOGS[@]}"; do
    local log="${MOUNT_LOGS[$i]}"
    local mp="${MOUNT_POINTS[$i]:-unknown}"
    if [[ -f "$log" ]]; then
      echo "--- mount log for ${mp} ---" >&2
      cat "$log" >&2 || true
    fi
  done
}

cleanup() {
  local rc=$?
  set +e
  if [[ "$rc" -ne 0 || "$FAILED" -ne 0 ]]; then
    dump_logs
  fi
  for (( i=${#MOUNT_POINTS[@]}-1; i>=0; i-- )); do
    local mp="${MOUNT_POINTS[$i]}"
    supadrive unmount "$mp" >/dev/null 2>&1 \
      || fusermount3 -u "$mp" >/dev/null 2>&1 \
      || fusermount -u "$mp" >/dev/null 2>&1 \
      || true
  done
  for (( i=${#MOUNT_PIDS[@]}-1; i>=0; i-- )); do
    local pid="${MOUNT_PIDS[$i]}"
    kill "$pid" >/dev/null 2>&1 || true
  done
  for (( i=${#MOUNT_PIDS[@]}-1; i>=0; i-- )); do
    wait "${MOUNT_PIDS[$i]}" >/dev/null 2>&1 || true
  done
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

fail() {
  FAILED=1
  echo "FAIL: $*" >&2
  exit 1
}

step() {
  printf '\n==> %s\n' "$*"
}

api_json() {
  local method="$1"
  local path="$2"
  local token="${3:-}"
  local body="${4:-}"
  local args=(-fsS -X "$method" "${API}${path}")
  if [[ -n "$token" ]]; then
    args+=(-H "Authorization: Bearer ${token}")
  fi
  if [[ -n "$body" ]]; then
    args+=(-H "Content-Type: application/json" -d "$body")
  fi
  curl "${args[@]}"
}

track_mount() {
  local mp="$1"
  local log="$2"
  shift 2
  mkdir -p "$mp"
  "$@" >"$log" 2>&1 &
  local pid=$!
  MOUNT_POINTS+=("$mp")
  MOUNT_PIDS+=("$pid")
  MOUNT_LOGS+=("$log")

  local parent_dev
  parent_dev="$(stat -c %d "$(dirname "$mp")")"
  local deadline=$(( $(date +%s) + 20 ))
  while (( $(date +%s) < deadline )); do
    if ! kill -0 "$pid" 2>/dev/null; then
      cat "$log" >&2 || true
      fail "mount process exited early for ${mp}"
    fi
    local cur_dev
    cur_dev="$(stat -c %d "$mp" 2>/dev/null || echo "$parent_dev")"
    if [[ "$cur_dev" != "$parent_dev" ]]; then
      echo "mounted ${mp} (pid=${pid})"
      return 0
    fi
    sleep 0.1
  done
  cat "$log" >&2 || true
  fail "timed out waiting for mount ${mp}"
}

start_mount() {
  local key="$1"
  local mp="$2"
  local cache_name="$3"
  shift 3
  local cache_dir="${TMP_DIR}/cache-${cache_name}"
  mkdir -p "$cache_dir"
  track_mount "$mp" "${TMP_DIR}/mount-${cache_name}.log" \
    supadrive mount --api "$API" --key "$key" --cache-dir "$cache_dir" "$@" "$mp"
}

last_mount_pid() {
  echo "${MOUNT_PIDS[${#MOUNT_PIDS[@]}-1]}"
}

wait_until() {
  local timeout_s="$1"
  shift
  local deadline=$(( $(date +%s) + timeout_s ))
  until "$@" >/dev/null 2>&1; do
    if (( $(date +%s) >= deadline )); then
      return 1
    fi
    sleep 0.2
  done
}

process_gone() {
  ! kill -0 "$1" 2>/dev/null
}

mount_released() {
  [[ "$(stat -c %d "$1" 2>/dev/null)" == "$(stat -c %d "$(dirname "$1")")" ]]
}

mount_registered() {
  supadrive mounts --json | jq -e --arg mp "$1" 'any(.mounts[]; .mountpoint == $mp and .status == "Mounted")'
}

nlink_is() {
  [[ "$(stat -c %h "$1")" == "$2" ]]
}

http_status() {
  curl -s -o /dev/null -w '%{http_code}' "$@"
}

mcp_rpc() {
  local method="$1"
  local params="$2"
  local body
  body="$(jq -n --arg method "$method" --argjson params "$params" '{jsonrpc: "2.0", id: 1, method: $method, params: $params}')"
  curl -fsS -X POST "${API}/mcp" \
    -H "Authorization: Bearer ${MAIN_KEY}" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -d "$body"
}

mcp_tool() {
  local name="$1"
  local args="$2"
  local resp
  resp="$(mcp_rpc tools/call "$(jq -n --arg name "$name" --argjson args "$args" '{name: $name, arguments: $args}')")"
  printf '%s' "$resp" | jq -e '.error == null and (.result.isError // false) == false' >/dev/null \
    || fail "MCP tool ${name} failed: ${resp}"
  printf '%s' "$resp" | jq -c '.result.content[0].text | fromjson'
}

fsync_path() {
  python3 - "$1" <<'PY'
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
PY
}

wait_for_content() {
  local path="$1"
  local expected="$2"
  local timeout_ms="${3:-5000}"
  python3 - "$path" "$expected" "$timeout_ms" <<'PY'
import os, sys, time
path, expected, timeout_ms = sys.argv[1], sys.argv[2], int(sys.argv[3])
start = time.monotonic()
deadline = start + timeout_ms / 1000.0
last = None
while time.monotonic() < deadline:
    try:
        with open(path, "r", encoding="utf-8") as f:
            last = f.read()
        if last == expected:
            elapsed_ms = (time.monotonic() - start) * 1000.0
            print(f"{elapsed_ms:.1f}")
            sys.exit(0)
    except OSError as exc:
        last = f"OSError: {exc}"
    time.sleep(0.05)
print(f"timed out waiting for {path} after {timeout_ms}ms (last={last!r}, expected={expected!r})", file=sys.stderr)
sys.exit(1)
PY
}

wait_for_sha256() {
  local path="$1"
  local expected_sha="$2"
  local timeout_ms="${3:-10000}"
  python3 - "$path" "$expected_sha" "$timeout_ms" <<'PY'
import hashlib, sys, time
path, expected, timeout_ms = sys.argv[1], sys.argv[2], int(sys.argv[3])
deadline = time.monotonic() + timeout_ms / 1000.0
last = None
while time.monotonic() < deadline:
    try:
        with open(path, "rb") as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        if digest == expected:
            sys.exit(0)
        last = digest
    except OSError as exc:
        last = f"OSError: {exc}"
    time.sleep(0.05)
print(f"sha256 mismatch waiting for {path} (last={last}, expected={expected})", file=sys.stderr)
sys.exit(1)
PY
}

verify_manifest() {
  local manifest="$1"
  local base="$2"
  local timeout_s="$3"
  python3 - "$manifest" "$base" "$timeout_s" <<'PY'
import hashlib, json, os, sys, time
with open(sys.argv[1], "r", encoding="utf-8") as f:
    expected = json.load(f)
base = sys.argv[2]
deadline = time.monotonic() + float(sys.argv[3])
for name, digest in sorted(expected.items()):
    path = os.path.join(base, name)
    while True:
        try:
            with open(path, "rb") as f:
                got = hashlib.sha256(f.read()).hexdigest()
            if got == digest:
                break
        except OSError:
            pass
        if time.monotonic() >= deadline:
            raise SystemExit(f"readback timeout or mismatch for {path}")
        time.sleep(0.05)
print(f"verified {len(expected)} files byte-for-byte on {base}")
PY
}

verify_s3_ciphertext() {
  local key="$1"
  local space_path="$2"
  local forbidden_text="$3"
  local resp
  resp="$(curl -fsS -H "Authorization: Bearer ${key}" "${API}/v1/files/content?path=${space_path}&redirect=false")"
  python3 - "$resp" "$forbidden_text" "$space_path" <<'PY'
import json, sys, urllib.request
data = json.loads(sys.argv[1])
forbidden = sys.argv[2].encode("utf-8")
label = sys.argv[3]
url = data["url"]
slab_off = data.get("slabOffset")
slab_len = data.get("slabLength")
req = urllib.request.Request(url)
if slab_off is not None and slab_len is not None:
    req.add_header("Range", f"bytes={slab_off}-{slab_off + slab_len - 1}")
with urllib.request.urlopen(req, timeout=20) as resp:
    raw = resp.read()
if not raw.startswith(b"SDE1"):
    raise SystemExit(f"{label}: expected SDE1 magic prefix in raw S3 object, got {raw[:8]!r}")
if forbidden and forbidden in raw:
    raise SystemExit(f"{label}: plaintext leaked in raw S3 object bytes")
print(f"verified encrypted object {label}: bytes={len(raw)} magic=SDE1 slab={slab_off is not None}")
PY
}

create_space() {
  local name="$1"
  local enc_mode="$2"
  local body
  if [[ "$enc_mode" == "managed_kms" && -n "${AWS_KMS_KEY_ARN:-}" ]]; then
    body="$(jq -n --arg name "$name" --arg dev "$DEVICE_ID" --arg mode "$enc_mode" --arg arn "$AWS_KMS_KEY_ARN" \
      '{name: $name, deviceID: $dev, caseSensitive: true, encryptionMode: $mode, kmsKeyArn: $arn}')"
  else
    body="$(jq -n --arg name "$name" --arg dev "$DEVICE_ID" --arg mode "$enc_mode" \
      '{name: $name, deviceID: $dev, caseSensitive: true, encryptionMode: $mode}')"
  fi
  api_json POST "/v1/teams/${TEAM_ID}/workspaces/${WORKSPACE_ID}/file-spaces" "$SESSION_TOKEN" "$body" | jq -r '.fileSpace.id'
}

mint_key() {
  local space_id="$1"
  local name="$2"
  local body
  body="$(jq -n --arg name "$name" '{name: $name, access: "write"}')"
  api_json POST "/v1/teams/${TEAM_ID}/workspaces/${WORKSPACE_ID}/file-spaces/${space_id}/keys" "$SESSION_TOKEN" "$body" | jq -r '.secret'
}

step "1. API readiness, auth, and team bootstrap"
api_json GET /readyz | jq -e '.ok == true' >/dev/null
DEV_CODE="$(api_json POST /v1/login/code "" "$(jq -n --arg email "$EMAIL" '{email: $email}')" | jq -r '.devCode')"
[[ -n "$DEV_CODE" && "$DEV_CODE" != "null" ]] || fail "missing devCode from /v1/login/code"
LOGIN_RESP="$(api_json POST /v1/login/verify "" "$(jq -n --arg email "$EMAIL" --arg code "$DEV_CODE" --arg dev "$DEVICE_ID" '{email: $email, code: $code, deviceID: $dev}')")"
SESSION_TOKEN="$(printf '%s' "$LOGIN_RESP" | jq -r '.sessionToken')"
[[ -n "$SESSION_TOKEN" && "$SESSION_TOKEN" != "null" ]] || fail "missing sessionToken"
TEAM_RESP="$(api_json POST /v1/teams "$SESSION_TOKEN" "$(jq -n --arg dev "$DEVICE_ID" '{name: "E2E Team", workspace: "e2e", deviceID: $dev}')")"
TEAM_ID="$(printf '%s' "$TEAM_RESP" | jq -r '.team.id')"
WORKSPACE_ID="$(printf '%s' "$TEAM_RESP" | jq -r '.workspace.id')"
TEAM_TOKEN="$(printf '%s' "$TEAM_RESP" | jq -r '.sessionToken // empty')"
if [[ -n "$TEAM_TOKEN" ]]; then
  SESSION_TOKEN="$TEAM_TOKEN"
fi
echo "team=${TEAM_ID} workspace=${WORKSPACE_ID}"

step "2. Space 1: posix-main (plaintext, slab packing, SSE, POSIX, git, branches, versions, benches)"
MAIN_SPACE_ID="$(create_space "posix-main" "none")"
MAIN_KEY="$(mint_key "$MAIN_SPACE_ID" "e2e-main")"
supadrive status --api "$API" --key "$MAIN_KEY"

start_mount "$MAIN_KEY" /mnt/agent-1 agent-1
start_mount "$MAIN_KEY" /mnt/agent-2 agent-2

SSE_V1="sse-v1-$(date +%s)-$$"
printf '%s' "$SSE_V1" > /mnt/agent-1/sse-test.txt
fsync_path /mnt/agent-1/sse-test.txt
LATENCY_MS="$(wait_for_content /mnt/agent-2/sse-test.txt "$SSE_V1" 5000)"
echo "SSE cross-mount latency: ${LATENCY_MS}ms"

step "2a. Direct-to-S3 packed small-file slabs (50 x 4 KiB)"
mkdir -p /mnt/agent-1/slab-test
SLAB_MANIFEST="${TMP_DIR}/slab-sha256.json"
python3 - "$SLAB_MANIFEST" <<'PY'
import concurrent.futures, hashlib, json, os, sys
manifest_path = sys.argv[1]
base = "/mnt/agent-1/slab-test"
def write_one(i):
    header = f"slab-file-{i:02d}-".encode("ascii")
    data = (header * (4096 // len(header) + 1))[:4096]
    path = os.path.join(base, f"file-{i:02d}.bin")
    with open(path, "wb") as f:
        f.write(data)
    return f"file-{i:02d}.bin", hashlib.sha256(data).hexdigest()
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    results = dict(pool.map(write_one, range(50)))
sentinel = os.path.join(base, "file-49.bin")
fd = os.open(sentinel, os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(results, f)
PY
sync

verify_manifest "$SLAB_MANIFEST" /mnt/agent-2/slab-test 15

STAT_JSON="$(curl -fsS -H "Authorization: Bearer ${MAIN_KEY}" "${API}/v1/files/stat?path=/slab-test/file-00.bin")"
SLAB_OFF="$(printf '%s' "$STAT_JSON" | jq -r '.item.slabOffset')"
SLAB_LEN="$(printf '%s' "$STAT_JSON" | jq -r '.item.slabLength')"
[[ "$SLAB_OFF" != "null" && "$SLAB_LEN" != "null" ]] || fail "expected slabOffset and slabLength on /slab-test/file-00.bin, got: ${STAT_JSON}"
echo "slab packing confirmed: slabOffset=${SLAB_OFF} slabLength=${SLAB_LEN}"

step "2b. Real POSIX workloads (case sensitivity, symlinks, unlink/rename-while-open, git)"
printf 'UPPER\n' > /mnt/agent-1/README.md
printf 'lower\n' > /mnt/agent-1/readme.md
[[ "$(cat /mnt/agent-1/README.md)" == "UPPER" ]] || fail "case-sensitive README.md mismatch"
[[ "$(cat /mnt/agent-1/readme.md)" == "lower" ]] || fail "case-sensitive readme.md mismatch"

printf 'symlink-target-payload' > /mnt/agent-1/target.txt
ln -s target.txt /mnt/agent-1/link.txt
[[ "$(readlink /mnt/agent-1/link.txt)" == "target.txt" ]] || fail "readlink mismatch"
[[ "$(cat /mnt/agent-1/link.txt)" == "symlink-target-payload" ]] || fail "symlink target read mismatch"

python3 - <<'PY'
import os
base = "/mnt/agent-1/open-fd-test"
os.makedirs(base, exist_ok=True)
unlinked = os.path.join(base, "unlink-me.txt")
with open(unlinked, "wb") as f:
    f.write(b"unlink-original")
with open(unlinked, "rb") as fd:
    os.unlink(unlinked)
    assert fd.read() == b"unlink-original", "unlink-while-open read failed"

old_path = os.path.join(base, "dest.txt")
new_path = os.path.join(base, "src.txt")
with open(old_path, "wb") as f:
    f.write(b"old-content")
with open(new_path, "wb") as f:
    f.write(b"new-content")
with open(old_path, "rb") as fd:
    os.replace(new_path, old_path)
    assert fd.read() == b"old-content", "rename-over-open-file fd read failed"
with open(old_path, "rb") as fd:
    assert fd.read() == b"new-content", "rename-over-open-file new path read failed"
print("verified unlink-while-open and atomic rename-over-open-file")
PY

mkdir -p /mnt/agent-1/repo
(
  cd /mnt/agent-1/repo
  git init -b main
  git config user.name "Supadrive E2E"
  git config user.email "e2e@supadrive.test"
  printf 'hello git on supadrive\n' > hello.txt
  git add .
  git commit -m "initial"
  git status --short
  git log -n 1 --oneline
)
sync

step "2c. POSIX xattr, cross-mount advisory locks, and concurrent group-commit fsync"
python3 - <<'PY'
import errno, os
path = "/mnt/agent-1/xattr-test.txt"
with open(path, "w", encoding="utf-8") as f:
    f.write("xattr-payload")
name = "user.supadrive.tag"
os.setxattr(path, name, b"alpha")
assert os.getxattr(path, name) == b"alpha", "getxattr mismatch"
assert name in os.listxattr(path), "listxattr missing attribute"
os.removexattr(path, name)
try:
    os.getxattr(path, name)
except OSError as exc:
    assert exc.errno == errno.ENODATA, f"expected ENODATA, got {exc.errno}"
else:
    raise SystemExit("getxattr succeeded after removexattr")
print("verified setxattr, getxattr, listxattr, removexattr, and ENODATA")
PY

printf 'lock-payload' > /mnt/agent-1/lock-test.txt
fsync_path /mnt/agent-1/lock-test.txt
wait_for_content /mnt/agent-2/lock-test.txt 'lock-payload' 10000 >/dev/null
python3 - <<'PY'
import fcntl, os, subprocess, sys, time
probe = """
import fcntl, os, sys
fd = os.open("/mnt/agent-2/lock-test.txt", os.O_RDWR)
try:
    fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError as exc:
    print(f"blocked errno={exc.errno}")
    sys.exit(3)
fcntl.lockf(fd, fcntl.LOCK_UN)
print("acquired")
"""
def run_probe():
    return subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, timeout=30)
holder = os.open("/mnt/agent-1/lock-test.txt", os.O_RDWR)
fcntl.lockf(holder, fcntl.LOCK_EX | fcntl.LOCK_NB)
result = run_probe()
if result.returncode != 3:
    raise SystemExit(f"agent-2 acquired a lock held by agent-1: rc={result.returncode} out={result.stdout!r} err={result.stderr!r}")
fcntl.lockf(holder, fcntl.LOCK_UN)
deadline = time.monotonic() + 10.0
while True:
    result = run_probe()
    if result.returncode == 0:
        break
    if time.monotonic() >= deadline:
        raise SystemExit(f"agent-2 never acquired after agent-1 released: {result.stdout!r} {result.stderr!r}")
    time.sleep(0.1)
os.close(holder)
print("verified cross-mount advisory lock exclusion and handoff")
PY

FSYNC_MANIFEST="${TMP_DIR}/fsync-group-sha256.json"
python3 - "$FSYNC_MANIFEST" <<'PY'
import concurrent.futures, hashlib, json, os, sys
base = "/mnt/agent-1/fsync-group"
os.makedirs(base, exist_ok=True)
def write_one(i):
    name = f"f-{i:02d}.bin"
    data = f"fsync-group-{i:02d}-".encode("ascii") * 200
    fd = os.open(os.path.join(base, name), os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o644)
    try:
        view = memoryview(data)
        while view:
            view = view[os.write(fd, view):]
        os.fsync(fd)
    finally:
        os.close(fd)
    return name, hashlib.sha256(data).hexdigest()
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    results = dict(pool.map(write_one, range(16)))
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump(results, f)
PY
verify_manifest "$FSYNC_MANIFEST" /mnt/agent-2/fsync-group 15

step "2d. O(1) COW branching, conflict detection, and landing"
supadrive branch create --api "$API" --key "$MAIN_KEY" feat-a
start_mount "$MAIN_KEY" /mnt/feat-a feat-a --branch feat-a
wait_for_content /mnt/feat-a/sse-test.txt "$SSE_V1" 10000 >/dev/null

BRANCH_ONLY="only-in-feat-a-$$"
BRANCH_SSE="sse-from-feat-a-$$"
MAIN_SSE="sse-from-main-$$"
printf '%s' "$BRANCH_ONLY" > /mnt/feat-a/branch-only.txt
printf '%s' "$BRANCH_SSE" > /mnt/feat-a/sse-test.txt
fsync_path /mnt/feat-a/branch-only.txt
fsync_path /mnt/feat-a/sse-test.txt

[[ ! -e /mnt/agent-1/branch-only.txt ]] || fail "branch-only.txt leaked to main"
[[ "$(cat /mnt/agent-1/sse-test.txt)" == "$SSE_V1" ]] || fail "main sse-test.txt mutated by branch write"

printf '%s' "$MAIN_SSE" > /mnt/agent-1/sse-test.txt
fsync_path /mnt/agent-1/sse-test.txt

if supadrive branch land --api "$API" --key "$MAIN_KEY" feat-a; then
  fail "expected branch land conflict on sse-test.txt"
fi
echo "confirmed conflict detection on branch land"

supadrive branch land --api "$API" --key "$MAIN_KEY" feat-a --strategy source_wins
wait_for_content /mnt/agent-1/branch-only.txt "$BRANCH_ONLY" 10000 >/dev/null
wait_for_content /mnt/agent-1/sse-test.txt "$BRANCH_SSE" 10000 >/dev/null
echo "confirmed source_wins land propagated to main"

step "2e. File versions and revert"
VERSIONS_JSON="$(supadrive versions --api "$API" --key "$MAIN_KEY" --json /sse-test.txt)"
VERSION_COUNT="$(printf '%s' "$VERSIONS_JSON" | jq '.versions | length')"
(( VERSION_COUNT >= 2 )) || fail "expected >= 2 versions for /sse-test.txt, got ${VERSION_COUNT}"
supadrive revert --api "$API" --key "$MAIN_KEY" --version 1 /sse-test.txt
REVERTED_CONTENT="$(curl -fsSL -H "Authorization: Bearer ${MAIN_KEY}" "${API}/v1/files/content?path=/sse-test.txt")"
[[ "$REVERTED_CONTENT" == "$SSE_V1" ]] || fail "reverted content mismatch: got '${REVERTED_CONTENT}', want '${SSE_V1}'"
echo "confirmed version count=${VERSION_COUNT} and revert to version 1"

step "2f. Live Linux FUSE benchmarks"
mkdir -p /mnt/agent-1/bench /mnt/agent-1/compile-bench
supadrive-bench --dir /mnt/agent-1/bench --files 100 --threads 4 --size 4096
compile-bench.sh /mnt/agent-1/compile-bench 8

step "3. Space 2: encrypted-kms (SDE1 envelope encryption on slab + large object)"
ENC_SPACE_ID="$(create_space "encrypted-kms" "managed_kms")"
ENC_KEY="$(mint_key "$ENC_SPACE_ID" "e2e-enc")"
start_mount "$ENC_KEY" /mnt/enc-1 enc-1
start_mount "$ENC_KEY" /mnt/enc-2 enc-2

SMALL_PAYLOAD="managed-kms-small-plaintext-$$"
printf '%s' "$SMALL_PAYLOAD" > /mnt/enc-1/small.txt
fsync_path /mnt/enc-1/small.txt

LARGE_MARKER="managed-kms-large-marker-$$"
LARGE_SHA="$(python3 - "$LARGE_MARKER" <<'PY'
import hashlib, os, sys
marker = sys.argv[1].encode("utf-8")
payload = (marker + b":" + os.urandom(64))
data = (payload * (524288 // len(payload) + 1))[:524288]
path = "/mnt/enc-1/large.bin"
with open(path, "wb") as f:
    f.write(data)
    f.flush()
    os.fsync(f.fileno())
print(hashlib.sha256(data).hexdigest())
PY
)"
SMALL_SHA="$(printf '%s' "$SMALL_PAYLOAD" | sha256sum | awk '{print $1}')"
sync

wait_for_sha256 /mnt/enc-2/small.txt "$SMALL_SHA" 10000
wait_for_sha256 /mnt/enc-2/large.bin "$LARGE_SHA" 15000
verify_s3_ciphertext "$ENC_KEY" "/small.txt" "$SMALL_PAYLOAD"
verify_s3_ciphertext "$ENC_KEY" "/large.bin" "$LARGE_MARKER"
echo "verified managed_kms decrypt matches SHA-256 on /mnt/enc-2"

step "3a. Live KMS key rotation across mounts"
ROTATE_RESP="$(api_json POST "/v1/teams/${TEAM_ID}/workspaces/${WORKSPACE_ID}/file-spaces/${ENC_SPACE_ID}/encryption/rotate" "$SESSION_TOKEN" '{}')"
[[ "$(printf '%s' "$ROTATE_RESP" | jq -r '.dekVersion')" == "2" ]] || fail "expected dekVersion 2 after rotation, got: ${ROTATE_RESP}"
start_mount "$ENC_KEY" /mnt/enc-3 enc-3

POST_ROTATE_PAYLOAD="managed-kms-post-rotate-$$"
printf '%s' "$POST_ROTATE_PAYLOAD" > /mnt/enc-3/post-rotate.txt
fsync_path /mnt/enc-3/post-rotate.txt
POST_ROTATE_SHA="$(printf '%s' "$POST_ROTATE_PAYLOAD" | sha256sum | awk '{print $1}')"
verify_s3_ciphertext "$ENC_KEY" "/post-rotate.txt" "$POST_ROTATE_PAYLOAD"
POST_ROTATE_DEK="$(curl -fsS -H "Authorization: Bearer ${ENC_KEY}" "${API}/v1/files/stat?path=/post-rotate.txt" | jq -r '.item.dekVersion')"
[[ "$POST_ROTATE_DEK" == "2" ]] || fail "expected /post-rotate.txt stamped dekVersion 2, got ${POST_ROTATE_DEK}"

for mp in /mnt/enc-2 /mnt/enc-3; do
  wait_for_sha256 "${mp}/small.txt" "$SMALL_SHA" 10000
  wait_for_sha256 "${mp}/post-rotate.txt" "$POST_ROTATE_SHA" 10000
done
echo "verified DEK v1 and v2 objects decrypt on mounts started before and after rotation"

step "4. Space 3: strict-e2ee (client-side encryption, zero server plaintext)"
E2EE_KEY="$(supadrive keygen)"
E2EE_SPACE_ID="$(create_space "strict-e2ee" "client_e2ee")"
E2EE_SPACE_KEY="$(mint_key "$E2EE_SPACE_ID" "e2e-client")"
start_mount "$E2EE_SPACE_KEY" /mnt/e2ee-1 e2ee-1 --e2ee-key "$E2EE_KEY"
start_mount "$E2EE_SPACE_KEY" /mnt/e2ee-2 e2ee-2 --e2ee-key "$E2EE_KEY"

E2EE_PAYLOAD="e2ee-test-payload-$(date +%s)-$$"
mkdir -p /mnt/e2ee-1/secret-dir
printf '%s' "$E2EE_PAYLOAD" > /mnt/e2ee-1/secret-dir/top-secret.txt
fsync_path /mnt/e2ee-1/secret-dir/top-secret.txt
sync

wait_for_content /mnt/e2ee-2/secret-dir/top-secret.txt "$E2EE_PAYLOAD" 10000 >/dev/null
TREE_JSON="$(curl -fsS -H "Authorization: Bearer ${E2EE_SPACE_KEY}" "${API}/v1/files/tree?path=/")"
if printf '%s' "$TREE_JSON" | grep -qE 'secret-dir|top-secret\.txt'; then
  fail "server tree leaked plaintext name on client_e2ee: ${TREE_JSON}"
fi
HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer ${E2EE_SPACE_KEY}" "${API}/v1/files/content?path=/secret-dir/top-secret.txt")"
[[ "$HTTP_CODE" == "403" ]] || fail "expected 403 on client_e2ee /v1/files/content, got ${HTTP_CODE}"
echo "verified client_e2ee metadata blindness, 403 content block, and cross-mount decrypt"

step "5. Hosted Streamable HTTP MCP"
MCP_INIT="$(mcp_rpc initialize '{"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "fuse-e2e", "version": "1"}}')"
printf '%s' "$MCP_INIT" | jq -e '.result.serverInfo.name == "supadrive-mcp" and (.result.protocolVersion | length > 0)' >/dev/null \
  || fail "MCP initialize failed: ${MCP_INIT}"
MCP_TOOLS="$(mcp_rpc tools/list '{}')"
for tool in list_entries stat stat_many read_file write_file fork_branch branch_conflicts land_branch; do
  printf '%s' "$MCP_TOOLS" | jq -e --arg t "$tool" 'any(.result.tools[]; .name == $t)' >/dev/null \
    || fail "MCP tools/list is missing ${tool}"
done
mcp_tool write_file '{"path": "/mcp/notes.txt", "content": "hello mcp world", "mkdirs": true}' >/dev/null
mcp_tool write_file '{"path": "/mcp/notes.txt", "content": "MCP", "offset": 6}' >/dev/null
MCP_READ="$(mcp_tool read_file '{"path": "/mcp/notes.txt", "range": {"start": 6, "end": 8}}')"
printf '%s' "$MCP_READ" | jq -e '.content == "MCP" and .totalSize == 15 and .start == 6 and .end == 8' >/dev/null \
  || fail "MCP read_file range mismatch: ${MCP_READ}"
MCP_FULL="$(mcp_tool read_file '{"path": "/mcp/notes.txt"}')"
printf '%s' "$MCP_FULL" | jq -e '.content == "hello MCP world"' >/dev/null || fail "MCP offset patch mismatch: ${MCP_FULL}"
MCP_STATS="$(mcp_tool stat_many '{"paths": ["/mcp/notes.txt", "/mcp/missing.txt"]}')"
printf '%s' "$MCP_STATS" | jq -e '.results[0].status == 200 and .results[0].item.sizeBytes == 15 and .results[1].status == 404' >/dev/null \
  || fail "MCP stat_many mismatch: ${MCP_STATS}"
MCP_BRANCH="$(mcp_tool fork_branch '{"name": "mcp-feat"}')"
printf '%s' "$MCP_BRANCH" | jq -e '.id == "mcp-feat"' >/dev/null || fail "MCP fork_branch mismatch: ${MCP_BRANCH}"
mcp_tool write_file '{"path": "/mcp/from-branch.txt", "content": "landed via mcp", "mkdirs": true, "branch": "mcp-feat"}' >/dev/null
MCP_CONFLICTS="$(mcp_tool branch_conflicts '{"branchName": "mcp-feat"}')"
printf '%s' "$MCP_CONFLICTS" | jq -e '.canLand == true and (.conflicts | length == 0) and .createCount >= 1' >/dev/null \
  || fail "MCP branch_conflicts mismatch: ${MCP_CONFLICTS}"
MCP_LAND="$(mcp_tool land_branch '{"branchName": "mcp-feat"}')"
printf '%s' "$MCP_LAND" | jq -e '.landed == true' >/dev/null || fail "MCP land_branch mismatch: ${MCP_LAND}"
MCP_LANDED="$(mcp_tool read_file '{"path": "/mcp/from-branch.txt"}')"
printf '%s' "$MCP_LANDED" | jq -e '.content == "landed via mcp"' >/dev/null || fail "MCP landed file missing on main: ${MCP_LANDED}"
wait_for_content /mnt/agent-1/mcp/notes.txt "hello MCP world" 10000 >/dev/null
echo "verified MCP initialize, tools/list, write_file offset, read_file range, stat_many, fork, conflicts, and land"

step "6. Mountless files CLI, HTTP Range, overwrite=false, regions, and resumable upload"
CLI_ARGS=(--api "$API" --key "$MAIN_KEY")
supadrive drive regions "${CLI_ARGS[@]}" --json | jq -e '(.regions | length > 0) and (.multiZoneRegions | type == "array")' >/dev/null \
  || fail "drive regions returned no regions"

CLI_SMALL="${TMP_DIR}/cli-small.txt"
printf 'hello-cli-small' > "$CLI_SMALL"
supadrive files put "${CLI_ARGS[@]}" --mkdirs --json "$CLI_SMALL" /cli/small.txt | jq -e '.item.sizeBytes == 15' >/dev/null \
  || fail "files put small mismatch"
if supadrive files put "${CLI_ARGS[@]}" "$CLI_SMALL" /cli/small.txt >/dev/null 2>&1; then
  fail "files put without --overwrite replaced an existing file"
fi
COLLISION_CODE="$(http_status -X PUT -H "Authorization: Bearer ${MAIN_KEY}" -H "Content-Type: application/octet-stream" \
  --data-binary @"$CLI_SMALL" "${API}/v1/files/content?path=/cli/small.txt&overwrite=false")"
[[ "$COLLISION_CODE" == "409" ]] || fail "expected 409 on overwrite=false collision, got ${COLLISION_CODE}"

printf 'CL' > "${TMP_DIR}/cli-patch.txt"
supadrive files put "${CLI_ARGS[@]}" --offset 6 "${TMP_DIR}/cli-patch.txt" /cli/small.txt >/dev/null
[[ "$(supadrive files get "${CLI_ARGS[@]}" /cli/small.txt)" == "hello-CLi-small" ]] || fail "files put --offset patch mismatch"
[[ "$(supadrive files get "${CLI_ARGS[@]}" --range 0-4 /cli/small.txt)" == "hello" ]] || fail "files get --range mismatch"
RANGE_BODY="${TMP_DIR}/range-body.txt"
RANGE_CODE="$(curl -s -o "$RANGE_BODY" -w '%{http_code}' -H "Authorization: Bearer ${MAIN_KEY}" -H "Range: bytes=6-8" \
  "${API}/v1/files/content?path=/cli/small.txt")"
[[ "$RANGE_CODE" == "206" && "$(cat "$RANGE_BODY")" == "CLi" ]] || fail "expected 206 with CLi, got ${RANGE_CODE} '$(cat "$RANGE_BODY")'"
OOB_CODE="$(http_status -H "Authorization: Bearer ${MAIN_KEY}" -H "Range: bytes=1000-2000" "${API}/v1/files/content?path=/cli/small.txt")"
[[ "$OOB_CODE" == "416" ]] || fail "expected 416 on out-of-bounds Range, got ${OOB_CODE}"

CLI_LARGE="${TMP_DIR}/cli-large.bin"
head -c 655360 /dev/urandom > "$CLI_LARGE"
CLI_LARGE_SHA="$(sha256sum "$CLI_LARGE" | awk '{print $1}')"
supadrive files put "${CLI_ARGS[@]}" --json "$CLI_LARGE" /cli/large.bin | jq -e '.item.sizeBytes == 655360' >/dev/null \
  || fail "files put large mismatch"
supadrive files get "${CLI_ARGS[@]}" -o "${TMP_DIR}/cli-large.out" /cli/large.bin >/dev/null
[[ "$(sha256sum "${TMP_DIR}/cli-large.out" | awk '{print $1}')" == "$CLI_LARGE_SHA" ]] || fail "presigned large upload readback mismatch"
wait_for_sha256 /mnt/agent-2/cli/large.bin "$CLI_LARGE_SHA" 15000

supadrive files stat "${CLI_ARGS[@]}" --json /cli/small.txt | jq -e '.item.kind == "file" and .item.sizeBytes == 15' >/dev/null \
  || fail "files stat mismatch"
supadrive files ls "${CLI_ARGS[@]}" --json /cli | jq -e '[.items[].name] | (index("small.txt") != null) and (index("large.bin") != null)' >/dev/null \
  || fail "files ls missing entries"
supadrive files mv "${CLI_ARGS[@]}" --json /cli/small.txt /cli/moved.txt >/dev/null
if supadrive files stat "${CLI_ARGS[@]}" /cli/small.txt >/dev/null 2>&1; then
  fail "files mv left the source path behind"
fi
[[ "$(supadrive files get "${CLI_ARGS[@]}" /cli/moved.txt)" == "hello-CLi-small" ]] || fail "files mv content mismatch"
supadrive files rm "${CLI_ARGS[@]}" --json /cli/moved.txt | jq -e '.deletedCount >= 1' >/dev/null || fail "files rm mismatch"
if supadrive files stat "${CLI_ARGS[@]}" /cli/moved.txt >/dev/null 2>&1; then
  fail "files rm left the path behind"
fi
supadrive files sync "${CLI_ARGS[@]}" --json | jq -e '.synced == true' >/dev/null || fail "files sync mismatch"

UPLOAD_SRC="${TMP_DIR}/upload-src"
mkdir -p "${UPLOAD_SRC}/nested"
printf 'upload-a' > "${UPLOAD_SRC}/a.txt"
printf 'upload-b' > "${UPLOAD_SRC}/b.txt"
printf 'upload-c' > "${UPLOAD_SRC}/nested/c.txt"
UPLOAD_STATE="${TMP_DIR}/upload-state"
UPLOAD_JSON="$(SUPADRIVE_STATE_DIR="$UPLOAD_STATE" supadrive upload "${CLI_ARGS[@]}" --into /uploads --json "$UPLOAD_SRC")"
printf '%s' "$UPLOAD_JSON" | jq -e '.status == "completed" and .total == 3 and .uploaded == 3 and .skipped == 0' >/dev/null \
  || fail "upload summary mismatch: ${UPLOAD_JSON}"
UPLOAD_ID="$(printf '%s' "$UPLOAD_JSON" | jq -r '.id')"
SUPADRIVE_STATE_DIR="$UPLOAD_STATE" supadrive upload --list --json | jq -e --arg id "$UPLOAD_ID" 'any(.uploads[]; .id == $id and .status == "completed")' >/dev/null \
  || fail "upload --list missing ${UPLOAD_ID}"
RESUME_JSON="$(SUPADRIVE_STATE_DIR="$UPLOAD_STATE" supadrive upload "${CLI_ARGS[@]}" --resume "$UPLOAD_ID" --json)"
printf '%s' "$RESUME_JSON" | jq -e '.status == "completed" and .uploaded == 0 and .skipped == 3' >/dev/null \
  || fail "upload --resume did not skip completed files: ${RESUME_JSON}"
wait_for_content /mnt/agent-1/uploads/upload-src/nested/c.txt 'upload-c' 10000 >/dev/null
echo "verified files CLI, 206/416 ranges, 409 collision, presigned upload, and resumable upload"

step "7. POSIX hard links on Linux FUSE"
printf 'hardlink-v1' > /mnt/agent-1/hl-a.txt
fsync_path /mnt/agent-1/hl-a.txt
ln /mnt/agent-1/hl-a.txt /mnt/agent-1/hl-b.txt
[[ "$(stat -c %i /mnt/agent-1/hl-a.txt)" == "$(stat -c %i /mnt/agent-1/hl-b.txt)" ]] || fail "hard link inode mismatch"
wait_until 5 nlink_is /mnt/agent-1/hl-a.txt 2 || fail "expected nlink 2 on hl-a.txt, got $(stat -c %h /mnt/agent-1/hl-a.txt)"
HL_V2="hardlink-v2-$$"
printf '%s' "$HL_V2" > /mnt/agent-1/hl-b.txt
fsync_path /mnt/agent-1/hl-b.txt
[[ "$(cat /mnt/agent-1/hl-a.txt)" == "$HL_V2" ]] || fail "write through hl-b.txt not visible on hl-a.txt"
wait_for_content /mnt/agent-2/hl-a.txt "$HL_V2" 10000 >/dev/null
wait_for_content /mnt/agent-2/hl-b.txt "$HL_V2" 10000 >/dev/null
rm /mnt/agent-1/hl-a.txt
sync
wait_until 5 nlink_is /mnt/agent-1/hl-b.txt 1 || fail "expected nlink 1 on hl-b.txt after unlink, got $(stat -c %h /mnt/agent-1/hl-b.txt)"
[[ "$(cat /mnt/agent-1/hl-b.txt)" == "$HL_V2" ]] || fail "hl-b.txt content lost after unlinking hl-a.txt"
wait_until 10 test ! -e /mnt/agent-2/hl-a.txt || fail "hl-a.txt still visible on agent-2 after unlink"
wait_until 10 nlink_is /mnt/agent-2/hl-b.txt 1 || fail "expected nlink 1 on agent-2 hl-b.txt, got $(stat -c %h /mnt/agent-2/hl-b.txt)"
wait_for_content /mnt/agent-2/hl-b.txt "$HL_V2" 10000 >/dev/null
echo "verified shared inode, nlink accounting, write-through, and unlink survival across mounts"

step "8. Hierarchical keys, cascade revoke, pack size, observe, mounts, trim, prefetch, and live disconnect"
ADMIN_JSON="$(supadrive keys create --for-workspace --access admin --name e2e-ws-admin --api "$API" \
  --team "$TEAM_ID" --workspace "$WORKSPACE_ID" --key "$SESSION_TOKEN" --json)"
ADMIN_KEY_ID="$(printf '%s' "$ADMIN_JSON" | jq -r '.id')"
ADMIN_SECRET="$(printf '%s' "$ADMIN_JSON" | jq -r '.secret')"
[[ -n "$ADMIN_SECRET" && "$ADMIN_SECRET" != "null" ]] || fail "workspace admin key has no secret"
CHILD_JSON="$(supadrive keys create --name e2e-child --access write --api "$API" --space "$MAIN_SPACE_ID" --key "$ADMIN_SECRET" --json)"
CHILD_KEY_ID="$(printf '%s' "$CHILD_JSON" | jq -r '.id')"
CHILD_SECRET="$(printf '%s' "$CHILD_JSON" | jq -r '.secret')"
printf '%s' "$CHILD_JSON" | jq -e --arg parent "$ADMIN_KEY_ID" --arg space "$MAIN_SPACE_ID" \
  '.parentKeyID == $parent and .fileSpaceID == $space and .access == "write"' >/dev/null \
  || fail "child key scope mismatch"

start_mount "$CHILD_SECRET" /mnt/revoked-1 revoked-1 --pack-size 8M --observe --wait --json
REVOKED_PID="$(last_mount_pid)"
wait_until 10 mount_registered /mnt/revoked-1 || fail "/mnt/revoked-1 never reported Mounted"
wait_until 10 grep -q '"packBytes": 8388608' "${TMP_DIR}/mount-revoked-1.log" || fail "/mnt/revoked-1 did not report packBytes 8388608"
CHILD_PAYLOAD="child-key-$$"
printf '%s' "$CHILD_PAYLOAD" > /mnt/revoked-1/child-key.txt
fsync_path /mnt/revoked-1/child-key.txt
wait_for_content /mnt/agent-1/child-key.txt "$CHILD_PAYLOAD" 10000 >/dev/null

OBSERVE_URL="$(supadrive mounts --json | jq -r '.mounts[] | select(.mountpoint == "/mnt/revoked-1") | .observe_url // empty')"
[[ -n "$OBSERVE_URL" ]] || fail "mounts --json has no observe_url for /mnt/revoked-1"
curl -fsS "${OBSERVE_URL}api/stats" | jq -e '.mountpoint == "/mnt/revoked-1" and (.pending_bytes | type == "number")' >/dev/null \
  || fail "observe stats mismatch at ${OBSERVE_URL}"
supadrive prefetch --blobs --json /mnt/revoked-1 | jq -e '.files >= 1 and .failed == 0' >/dev/null || fail "prefetch --blobs mismatch"
supadrive trim --json /mnt/revoked-1 | jq -e '(.evicted_files | type == "number") and (.freed_bytes | type == "number")' >/dev/null \
  || fail "trim mismatch"

REVOKE_JSON="$(supadrive keys revoke --for-workspace --api "$API" --team "$TEAM_ID" --workspace "$WORKSPACE_ID" \
  --key "$SESSION_TOKEN" --json "$ADMIN_KEY_ID")"
printf '%s' "$REVOKE_JSON" | jq -e --arg a "$ADMIN_KEY_ID" --arg c "$CHILD_KEY_ID" \
  'any(.revokedIDs[]; . == $a) and any(.revokedIDs[]; . == $c)' >/dev/null \
  || fail "cascade revoke missing parent or child: ${REVOKE_JSON}"
wait_until 10 process_gone "$REVOKED_PID" || fail "/mnt/revoked-1 mount process still running 10s after revoke"
REVOKED_RC=0
wait "$REVOKED_PID" || REVOKED_RC=$?
[[ "$REVOKED_RC" == "0" ]] || fail "/mnt/revoked-1 mount process exited with ${REVOKED_RC}"
mount_released /mnt/revoked-1 || fail "/mnt/revoked-1 is still mounted after revoke"
echo "verified cascade revoke of ${ADMIN_KEY_ID} and ${CHILD_KEY_ID} disconnected /mnt/revoked-1"

step "9. Hosted drive sharing with host tokens and remote mounts"
start_mount "$MAIN_KEY" /mnt/hosted-1 hosted-1 --host --wait
wait_until 10 mount_registered /mnt/hosted-1 || fail "/mnt/hosted-1 never reported Mounted"
supadrive host token create --name rw --ttl 1h --json /mnt/hosted-1 > "${TMP_DIR}/rw.token"
supadrive host token create --name ro --read-only --ttl 1h --json /mnt/hosted-1 > "${TMP_DIR}/ro.token"
jq -e '.readOnly == false and (.url | length > 0)' "${TMP_DIR}/rw.token" >/dev/null || fail "rw host token file mismatch"
jq -e '.readOnly == true' "${TMP_DIR}/ro.token" >/dev/null || fail "ro host token file mismatch"
supadrive host token list --json /mnt/hosted-1 | jq -e '([.tokens[].name] | index("rw") != null and index("ro") != null)' >/dev/null \
  || fail "host token list is missing rw or ro"

track_mount /mnt/remote-1 "${TMP_DIR}/mount-remote-1.log" \
  supadrive remote mount --token-file "${TMP_DIR}/rw.token" --cache-dir "${TMP_DIR}/cache-remote-1" /mnt/remote-1
REMOTE_PID="$(last_mount_pid)"
REMOTE_PAYLOAD="from-remote-$$"
printf '%s' "$REMOTE_PAYLOAD" > /mnt/remote-1/from-remote.txt
fsync_path /mnt/remote-1/from-remote.txt
wait_for_content /mnt/agent-1/from-remote.txt "$REMOTE_PAYLOAD" 15000 >/dev/null
wait_until 10 mount_registered /mnt/remote-1 || fail "/mnt/remote-1 never reported Mounted"
supadrive remote list --json | jq -e 'any(.mounts[]; .mountpoint == "/mnt/remote-1" and .remote == true)' >/dev/null \
  || fail "remote list is missing /mnt/remote-1"
REMOTE_UNMOUNT_OUT="$(supadrive remote unmount /mnt/remote-1)"
[[ "$REMOTE_UNMOUNT_OUT" == *"Everything was uploaded"* ]] || fail "remote unmount output mismatch: ${REMOTE_UNMOUNT_OUT}"
wait_until 15 process_gone "$REMOTE_PID" || fail "remote mount process still running after remote unmount"
mount_released /mnt/remote-1 || fail "/mnt/remote-1 is still mounted after remote unmount"

HOST_URL="$(jq -r '.url' "${TMP_DIR}/ro.token")"
RO_SECRET="$(jq -r '.token' "${TMP_DIR}/ro.token")"
RO_ID="$(jq -r '.id' "${TMP_DIR}/ro.token")"
RO_READ_CODE="$(http_status -H "Authorization: Bearer ${RO_SECRET}" "${HOST_URL}/v1/files/stat?path=/from-remote.txt")"
[[ "$RO_READ_CODE" == "200" ]] || fail "expected 200 on read-only host token stat, got ${RO_READ_CODE}"
RO_WRITE_CODE="$(http_status -X PUT -H "Authorization: Bearer ${RO_SECRET}" -H "Content-Type: application/octet-stream" \
  --data-binary 'denied' "${HOST_URL}/v1/files/content?path=/ro-denied.txt")"
[[ "$RO_WRITE_CODE" == "403" ]] || fail "expected 403 on read-only host token write, got ${RO_WRITE_CODE}"
supadrive host token revoke --json /mnt/hosted-1 "$RO_ID" | jq -e '.revoked == true' >/dev/null || fail "host token revoke mismatch"
RO_REVOKED_CODE="$(http_status -H "Authorization: Bearer ${RO_SECRET}" "${HOST_URL}/v1/files/stat?path=/from-remote.txt")"
[[ "$RO_REVOKED_CODE" == "401" ]] || fail "expected 401 after host token revoke, got ${RO_REVOKED_CODE}"
echo "verified host tokens, remote mount write-through, remote unmount, read-only 403, and revoke"

step "10. Multi-device E2EE key exchange"
MULTI_E2EE_ID="$(create_space "e2ee-multi" "client_e2ee")"
MULTI_E2EE_KEY="$(mint_key "$MULTI_E2EE_ID" "e2e-multi")"
DEV1_STATE="${TMP_DIR}/dev1"
DEV2_STATE="${TMP_DIR}/dev2"
RECOVERY_FILE="${TMP_DIR}/recovery.json"
mkdir -p "$DEV1_STATE" "$DEV2_STATE"
OWNER_ARGS=(--api "$API" --key "$SESSION_TOKEN" --team "$TEAM_ID" --workspace "$WORKSPACE_ID" --space "$MULTI_E2EE_ID")
DEVICE_ARGS=(--api "$API" --key "$MULTI_E2EE_KEY")

INIT_JSON="$(SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys init --recovery-file "$RECOVERY_FILE" "${OWNER_ARGS[@]}" --json)"
printf '%s' "$INIT_JSON" | jq -e '.initialized == true and .signingGeneration == 1' >/dev/null || fail "drive keys init mismatch: ${INIT_JSON}"
OWNER_FP="$(printf '%s' "$INIT_JSON" | jq -r '.ownerFingerprint')"
SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys owner "${OWNER_ARGS[@]}" --json \
  | jq -e --arg fp "$OWNER_FP" '.ownerFingerprint == $fp and .signingGeneration == 1' >/dev/null \
  || fail "drive keys owner mismatch"

SUPADRIVE_STATE_DIR="$DEV1_STATE" start_mount "$MULTI_E2EE_KEY" /mnt/e2ee-dev1 e2ee-dev1
SHARED_PAYLOAD="multi-device-secret-$$"
printf '%s' "$SHARED_PAYLOAD" > /mnt/e2ee-dev1/shared-secret.txt
fsync_path /mnt/e2ee-dev1/shared-secret.txt
sync

REQ_JSON="$(SUPADRIVE_STATE_DIR="$DEV2_STATE" supadrive drive keys request --access read "${DEVICE_ARGS[@]}" --json)"
printf '%s' "$REQ_JSON" | jq -e '.status == "pending" and .imported == false' >/dev/null || fail "device 2 request mismatch: ${REQ_JSON}"
DEV2_FP="$(printf '%s' "$REQ_JSON" | jq -r '.deviceFingerprint')"
SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys requests "${OWNER_ARGS[@]}" --json \
  | jq -e --arg fp "$DEV2_FP" 'any(.devices[]; .deviceFingerprint == $fp and .status == "pending")' >/dev/null \
  || fail "owner does not see the pending device 2 request"
SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys grant --device "$DEV2_FP" --access read --recovery-file "$RECOVERY_FILE" \
  "${OWNER_ARGS[@]}" --json | jq -e '.status == "granted"' >/dev/null || fail "drive keys grant mismatch"
GRANTED_JSON="$(SUPADRIVE_STATE_DIR="$DEV2_STATE" supadrive drive keys request --access read "${DEVICE_ARGS[@]}" --json)"
printf '%s' "$GRANTED_JSON" | jq -e '.status == "granted" and .imported == true' >/dev/null || fail "device 2 import mismatch: ${GRANTED_JSON}"

SUPADRIVE_STATE_DIR="$DEV2_STATE" start_mount "$MULTI_E2EE_KEY" /mnt/e2ee-dev2 e2ee-dev2
wait_for_content /mnt/e2ee-dev2/shared-secret.txt "$SHARED_PAYLOAD" 10000 >/dev/null

SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys log "${OWNER_ARGS[@]}" --json \
  | jq -e --arg fp "$DEV2_FP" 'any(.devices[]; .deviceFingerprint == $fp and .status == "granted")' >/dev/null \
  || fail "drive keys log is missing the device 2 grant"
ROTATE_SIGNING_JSON="$(SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys rotate-signing --recovery-file "$RECOVERY_FILE" "${OWNER_ARGS[@]}" --json)"
printf '%s' "$ROTATE_SIGNING_JSON" | jq -e '.signingGeneration == 2 and .resignedGrants == 1' >/dev/null \
  || fail "rotate-signing mismatch: ${ROTATE_SIGNING_JSON}"
SUPADRIVE_STATE_DIR="$DEV2_STATE" supadrive drive keys request --access read "${DEVICE_ARGS[@]}" --json \
  | jq -e '.status == "granted" and .imported == true' >/dev/null || fail "device 2 could not verify the re-signed grant"
SUPADRIVE_STATE_DIR="$DEV1_STATE" supadrive drive keys revoke --device "$DEV2_FP" "${OWNER_ARGS[@]}" --json \
  | jq -e '.status == "revoked"' >/dev/null || fail "drive keys revoke mismatch"
echo "verified E2EE owner init, request, grant, keystore auto-load mounts, log, signing rotation, and revoke"

printf '\nALL LINUX FUSE E2E CHECKS PASSED\n'
