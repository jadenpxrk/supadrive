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

start_mount() {
  local key="$1"
  local mp="$2"
  local cache_name="$3"
  shift 3
  local cache_dir="${TMP_DIR}/cache-${cache_name}"
  local log="${TMP_DIR}/mount-${cache_name}.log"
  mkdir -p "$mp" "$cache_dir"
  supadrive mount --api "$API" --key "$key" --cache-dir "$cache_dir" "$@" "$mp" >"$log" 2>&1 &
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
  printf 'hello git on spacefs\n' > hello.txt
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

printf '\nALL LINUX FUSE E2E CHECKS PASSED\n'
