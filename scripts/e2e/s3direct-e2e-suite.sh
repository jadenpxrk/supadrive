#!/usr/bin/env bash
set -euo pipefail

export GIT_PAGER=cat
export PAGER=cat

S3_ENDPOINT="${SUPADRIVE_S3_ENDPOINT_URL:-http://s3:9000}"
S3_REGION="${SUPADRIVE_S3_REGION:-us-east-1}"
S3_BUCKET="${S3_BUCKET:-supadrive-s3direct}"
MAIN_URI="s3://${S3_BUCKET}/main-drive"
E2EE_URI="s3://${S3_BUCKET}/e2ee-drive"
DURABLE_URI="s3://${S3_BUCKET}/durable-drive"
MAIN_S3_ARGS=(--s3 "$MAIN_URI" --s3-endpoint "$S3_ENDPOINT" --s3-region "$S3_REGION")
E2EE_S3_ARGS=(--s3 "$E2EE_URI" --s3-endpoint "$S3_ENDPOINT" --s3-region "$S3_REGION")

TMP_DIR="$(mktemp -d /tmp/supadrive-s3direct-XXXXXX)"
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

try_unmount() {
  local mp="$1"
  supadrive unmount "$mp" >/dev/null 2>&1 \
    || fusermount3 -u "$mp" >/dev/null 2>&1 \
    || fusermount -u "$mp" >/dev/null 2>&1 \
    || true
}

unmount_one() {
  local mp="$1"
  local idx=-1
  for i in "${!MOUNT_POINTS[@]}"; do
    if [[ "${MOUNT_POINTS[$i]}" == "$mp" ]]; then
      idx="$i"
      break
    fi
  done
  try_unmount "$mp"
  if (( idx >= 0 )); then
    local pid="${MOUNT_PIDS[$idx]}"
    local deadline=$(( $(date +%s) + 15 ))
    while kill -0 "$pid" 2>/dev/null; do
      if (( $(date +%s) >= deadline )); then
        kill "$pid" >/dev/null 2>&1 || true
        break
      fi
      sleep 0.1
    done
    wait "$pid" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local rc=$?
  set +e
  if [[ "$rc" -ne 0 || "$FAILED" -ne 0 ]]; then
    dump_logs
  fi
  for (( i=${#MOUNT_POINTS[@]}-1; i>=0; i-- )); do
    try_unmount "${MOUNT_POINTS[$i]}"
  done
  for (( i=${#MOUNT_PIDS[@]}-1; i>=0; i-- )); do
    kill "${MOUNT_PIDS[$i]}" >/dev/null 2>&1 || true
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
  local deadline=$(( $(date +%s) + 25 ))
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

start_s3_mount() {
  local uri="$1"
  local mp="$2"
  local cache_name="$3"
  local sync_mode="$4"
  shift 4
  local cache_dir="${TMP_DIR}/cache-${cache_name}"
  mkdir -p "$cache_dir"
  track_mount "$mp" "${TMP_DIR}/mount-${cache_name}.log" \
    supadrive mount \
      --s3 "$uri" \
      --s3-endpoint "$S3_ENDPOINT" \
      --s3-region "$S3_REGION" \
      --sync-mode "$sync_mode" \
      --poll-interval 150ms \
      --checkpoint-interval 16 \
      --cache-dir "$cache_dir" \
      --wait \
      "$@" \
      "$mp"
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

wait_until() {
  local timeout_s="$1"
  shift
  local deadline=$(( $(date +%s) + timeout_s ))
  until "$@" >/dev/null 2>&1; do
    if (( $(date +%s) >= deadline )); then
      return 1
    fi
    sleep 0.15
  done
}

wait_for_content() {
  local path="$1"
  local expected="$2"
  local timeout_ms="${3:-10000}"
  python3 - "$path" "$expected" "$timeout_ms" <<'PY'
import sys, time
path, expected, timeout_ms = sys.argv[1], sys.argv[2], int(sys.argv[3])
start = time.monotonic()
deadline = start + timeout_ms / 1000.0
last = None
while time.monotonic() < deadline:
    try:
        with open(path, "r", encoding="utf-8") as f:
            last = f.read()
        if last == expected:
            print(f"{(time.monotonic() - start) * 1000.0:.1f}")
            sys.exit(0)
    except OSError as exc:
        last = f"OSError: {exc}"
    time.sleep(0.05)
print(f"timed out waiting for {path} after {timeout_ms}ms (last={last!r}, expected={expected!r})", file=sys.stderr)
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

s3_file_equals() {
  local path="$1"
  local expected="$2"
  local got
  got="$(supadrive files get "${MAIN_S3_ARGS[@]}" "$path" 2>/dev/null || true)"
  [[ "$got" == "$expected" ]]
}

nlink_is() {
  [[ "$(stat -c %h "$1")" == "$2" ]]
}

step "1. Wait for S3 readiness (zero PostgreSQL, zero API server)"
[[ -z "${SUPADRIVE_API_URL:-}" ]] || fail "SUPADRIVE_API_URL must be unset for S3-direct E2E"
python3 - "$S3_ENDPOINT" <<'PY'
import socket, sys, time, urllib.parse
u = urllib.parse.urlparse(sys.argv[1])
host = u.hostname or "s3"
port = u.port or (443 if u.scheme == "https" else 80)
deadline = time.monotonic() + 30.0
while time.monotonic() < deadline:
    try:
        with socket.create_connection((host, port), timeout=1.0):
            print(f"S3 reachable at {host}:{port}")
            sys.exit(0)
    except OSError:
        time.sleep(0.25)
raise SystemExit(f"timed out waiting for S3 at {host}:{port}")
PY
curl -sS -o /dev/null --max-time 5 "$S3_ENDPOINT" || fail "S3 HTTP probe failed at ${S3_ENDPOINT}"
echo "confirmed S3-only mode (no SUPADRIVE_API_URL, no database)"

step "2. Two concurrent Linux FUSE mounts on ${MAIN_URI} (sync latency + CAS race)"
start_s3_mount "$MAIN_URI" /mnt/mount-1 mount-1 memory
start_s3_mount "$MAIN_URI" /mnt/mount-2 mount-2 memory

SYNC_V1="s3direct-v1-$(date +%s)-$$"
printf '%s' "$SYNC_V1" > /mnt/mount-1/sync-test.txt
fsync_path /mnt/mount-1/sync-test.txt
LATENCY_MS="$(wait_for_content /mnt/mount-2/sync-test.txt "$SYNC_V1" 10000)"
echo "S3 commit-log cross-mount latency: ${LATENCY_MS}ms"
wait_until 10 s3_file_equals /sync-test.txt "$SYNC_V1" || fail "sync-test.txt did not flush to S3"

mkdir -p /mnt/mount-1/race-1 /mnt/mount-2/race-2
(
  for i in $(seq 0 9); do
    printf 'race-1-payload-%02d-%s' "$i" "$$" > "/mnt/mount-1/race-1/f-${i}.txt"
    fsync_path "/mnt/mount-1/race-1/f-${i}.txt"
  done
) &
RACE_PID_1=$!
(
  for i in $(seq 0 9); do
    printf 'race-2-payload-%02d-%s' "$i" "$$" > "/mnt/mount-2/race-2/f-${i}.txt"
    fsync_path "/mnt/mount-2/race-2/f-${i}.txt"
  done
) &
RACE_PID_2=$!
wait "$RACE_PID_1"
wait "$RACE_PID_2"
sync

for i in $(seq 0 9); do
  exp1="race-1-payload-$(printf '%02d' "$i")-$$"
  exp2="race-2-payload-$(printf '%02d' "$i")-$$"
  wait_for_content "/mnt/mount-1/race-1/f-${i}.txt" "$exp1" 15000 >/dev/null
  wait_for_content "/mnt/mount-2/race-1/f-${i}.txt" "$exp1" 15000 >/dev/null
  wait_for_content "/mnt/mount-1/race-2/f-${i}.txt" "$exp2" 15000 >/dev/null
  wait_for_content "/mnt/mount-2/race-2/f-${i}.txt" "$exp2" 15000 >/dev/null
done
echo "verified 20/20 files survived concurrent CAS writes across both mounts"

step "3. Direct-to-S3 packed small-file slabs (50 x 4 KiB)"
mkdir -p /mnt/mount-1/slab-test
SLAB_MANIFEST="${TMP_DIR}/slab-sha256.json"
python3 - "$SLAB_MANIFEST" <<'PY'
import concurrent.futures, hashlib, json, os, sys
base = "/mnt/mount-1/slab-test"
def write_one(i):
    header = f"slab-file-{i:02d}-".encode("ascii")
    data = (header * (4096 // len(header) + 1))[:4096]
    path = os.path.join(base, f"file-{i:02d}.bin")
    with open(path, "wb") as f:
        f.write(data)
    return f"file-{i:02d}.bin", hashlib.sha256(data).hexdigest()
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    results = dict(pool.map(write_one, range(50)))
fd = os.open(os.path.join(base, "file-49.bin"), os.O_RDONLY)
try:
    os.fsync(fd)
finally:
    os.close(fd)
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump(results, f)
PY
sync

verify_manifest "$SLAB_MANIFEST" /mnt/mount-2/slab-test 20
wait_until 10 bash -c 'supadrive files stat "$@" --json /slab-test/file-00.bin | jq -e ".item.slabLength != null" >/dev/null' _ "${MAIN_S3_ARGS[@]}" \
  || fail "expected slabLength on /slab-test/file-00.bin"
STAT_JSON="$(supadrive files stat "${MAIN_S3_ARGS[@]}" --json /slab-test/file-00.bin)"
SLAB_LEN="$(printf '%s' "$STAT_JSON" | jq -r '.item.slabLength')"
SLAB_OFF="$(printf '%s' "$STAT_JSON" | jq -r '.item.slabOffset')"
echo "slab packing confirmed: slabOffset=${SLAB_OFF} slabLength=${SLAB_LEN}"

step "4. Full POSIX workloads (case sensitivity, symlinks, hard links, xattr, open-fd, git)"
printf 'UPPER\n' > /mnt/mount-1/Alpha.txt
printf 'lower\n' > /mnt/mount-1/alpha.txt
[[ "$(cat /mnt/mount-1/Alpha.txt)" == "UPPER" ]] || fail "Alpha.txt case mismatch"
[[ "$(cat /mnt/mount-1/alpha.txt)" == "lower" ]] || fail "alpha.txt case mismatch"

printf 'symlink-target-payload' > /mnt/mount-1/target.txt
ln -s target.txt /mnt/mount-1/link.txt
[[ "$(readlink /mnt/mount-1/link.txt)" == "target.txt" ]] || fail "readlink mismatch"
[[ "$(cat /mnt/mount-1/link.txt)" == "symlink-target-payload" ]] || fail "symlink read mismatch"

printf 'hardlink-v1' > /mnt/mount-1/hl-a.txt
fsync_path /mnt/mount-1/hl-a.txt
ln /mnt/mount-1/hl-a.txt /mnt/mount-1/hl-b.txt
[[ "$(stat -c %i /mnt/mount-1/hl-a.txt)" == "$(stat -c %i /mnt/mount-1/hl-b.txt)" ]] || fail "hard link inode mismatch"
wait_until 5 nlink_is /mnt/mount-1/hl-a.txt 2 || fail "expected nlink=2 on hl-a.txt, got $(stat -c %h /mnt/mount-1/hl-a.txt)"
HL_V2="hardlink-v2-$$"
printf '%s' "$HL_V2" > /mnt/mount-1/hl-b.txt
fsync_path /mnt/mount-1/hl-b.txt
[[ "$(cat /mnt/mount-1/hl-a.txt)" == "$HL_V2" ]] || fail "hard link write-through failed"
wait_for_content /mnt/mount-2/hl-a.txt "$HL_V2" 10000 >/dev/null
wait_for_content /mnt/mount-2/hl-b.txt "$HL_V2" 10000 >/dev/null
rm /mnt/mount-1/hl-a.txt
sync
wait_until 5 nlink_is /mnt/mount-1/hl-b.txt 1 || fail "expected nlink=1 after unlink, got $(stat -c %h /mnt/mount-1/hl-b.txt)"
[[ "$(cat /mnt/mount-1/hl-b.txt)" == "$HL_V2" ]] || fail "hard link content lost after unlink"
wait_until 10 test ! -e /mnt/mount-2/hl-a.txt || fail "hl-a.txt still visible on mount-2 after unlink"
wait_until 10 nlink_is /mnt/mount-2/hl-b.txt 1 || fail "expected nlink=1 on mount-2 after unlink"

printf 'xattr-payload' > /mnt/mount-1/xattr-test.txt
python3 - <<'PY'
import errno, os
path = "/mnt/mount-1/xattr-test.txt"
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
PY

python3 - <<'PY'
import os
base = "/mnt/mount-1/open-fd-test"
os.makedirs(base, exist_ok=True)
unlinked = os.path.join(base, "unlink-me.txt")
with open(unlinked, "wb") as f:
    f.write(b"unlink-original")
with open(unlinked, "rb") as fd:
    os.unlink(unlinked)
    assert fd.read() == b"unlink-original", "unlink-while-open failed"

old_path = os.path.join(base, "dest.txt")
new_path = os.path.join(base, "src.txt")
with open(old_path, "wb") as f:
    f.write(b"old-content")
with open(new_path, "wb") as f:
    f.write(b"new-content")
with open(old_path, "rb") as fd:
    os.replace(new_path, old_path)
    assert fd.read() == b"old-content", "rename-over-open-file old fd failed"
with open(old_path, "rb") as fd:
    assert fd.read() == b"new-content", "rename-over-open-file new path failed"
PY

mkdir -p /mnt/mount-1/repo
(
  cd /mnt/mount-1/repo
  git init -b main
  git config user.name "Supadrive S3Direct"
  git config user.email "s3direct@supadrive.test"
  printf 'hello git on s3direct\n' > hello.txt
  git add .
  git commit -m "initial"
  git status --short
  git log -n 1 --oneline
)
sync
echo "verified case sensitivity, symlinks, hard links, xattr, open-fd semantics, and git"

step "5. Checkpoint snapshot (>16 commits) and cold 3rd mount hydration"
mkdir -p /mnt/mount-1/checkpoint-test
for i in $(seq -w 1 20); do
  printf 'ckpt-%s' "$i" > "/mnt/mount-1/checkpoint-test/c-${i}.txt"
  fsync_path "/mnt/mount-1/checkpoint-test/c-${i}.txt"
  sleep 0.08
done
wait_until 15 s3_file_equals /checkpoint-test/c-20.txt "ckpt-20" || fail "checkpoint-test/c-20.txt did not flush to S3"
wait_until 15 s3_file_equals /repo/hello.txt "hello git on s3direct" || fail "repo/hello.txt did not flush to S3"

start_s3_mount "$MAIN_URI" /mnt/mount-3 mount-3 memory
wait_for_content /mnt/mount-3/sync-test.txt "$SYNC_V1" 10000 >/dev/null
wait_for_content /mnt/mount-3/checkpoint-test/c-01.txt "ckpt-01" 10000 >/dev/null
wait_for_content /mnt/mount-3/checkpoint-test/c-20.txt "ckpt-20" 10000 >/dev/null
wait_for_content /mnt/mount-3/repo/hello.txt $'hello git on s3direct\n' 10000 >/dev/null
verify_manifest "$SLAB_MANIFEST" /mnt/mount-3/slab-test 15
(
  cd /mnt/mount-3/repo
  git status --short
  git log -n 1 --oneline
) >/dev/null
echo "verified cold mount-3 hydrated earlier files, slab files, git repo, and post-snapshot files"

step "6. O(1) COW branching and file versions directly on S3"
supadrive branch create feat-s3 "${MAIN_S3_ARGS[@]}"
start_s3_mount "$MAIN_URI" /mnt/feat-s3 feat-s3 memory --branch feat-s3
wait_for_content /mnt/feat-s3/sync-test.txt "$SYNC_V1" 10000 >/dev/null

BRANCH_ONLY="only-in-feat-s3-$$"
BRANCH_VAL="from-feat-s3-$$"
MAIN_VAL="from-main-$$"
printf '%s' "$BRANCH_ONLY" > /mnt/feat-s3/branch-only.txt
printf '%s' "$BRANCH_VAL" > /mnt/feat-s3/sync-test.txt
fsync_path /mnt/feat-s3/branch-only.txt
fsync_path /mnt/feat-s3/sync-test.txt
unmount_one /mnt/feat-s3

[[ ! -e /mnt/mount-1/branch-only.txt ]] || fail "branch-only.txt leaked to main before land"
printf '%s' "$MAIN_VAL" > /mnt/mount-1/sync-test.txt
fsync_path /mnt/mount-1/sync-test.txt
wait_until 10 s3_file_equals /sync-test.txt "$MAIN_VAL" || fail "main sync-test.txt update did not flush to S3"

CONFLICTS_JSON="$(supadrive branch conflicts feat-s3 "${MAIN_S3_ARGS[@]}" --json)"
CONFLICT_COUNT="$(printf '%s' "$CONFLICTS_JSON" | jq '.conflicts | length')"
(( CONFLICT_COUNT >= 1 )) || fail "expected branch conflict on sync-test.txt, got: ${CONFLICTS_JSON}"
if supadrive branch land feat-s3 --strategy fail "${MAIN_S3_ARGS[@]}" >/dev/null 2>&1; then
  fail "expected branch land --strategy fail to fail on conflict"
fi
supadrive branch land feat-s3 --strategy source_wins "${MAIN_S3_ARGS[@]}"
wait_for_content /mnt/mount-1/branch-only.txt "$BRANCH_ONLY" 10000 >/dev/null
wait_for_content /mnt/mount-1/sync-test.txt "$BRANCH_VAL" 10000 >/dev/null

VERSIONS_JSON="$(supadrive versions "${MAIN_S3_ARGS[@]}" --json /sync-test.txt)"
VERSION_COUNT="$(printf '%s' "$VERSIONS_JSON" | jq '.versions | length')"
(( VERSION_COUNT >= 2 )) || fail "expected >= 2 versions for /sync-test.txt, got ${VERSION_COUNT}"
supadrive revert --version 1 "${MAIN_S3_ARGS[@]}" /sync-test.txt
REVERTED="$(supadrive files get "${MAIN_S3_ARGS[@]}" /sync-test.txt)"
[[ "$REVERTED" == "$SYNC_V1" ]] || fail "revert mismatch: got '${REVERTED}', want '${SYNC_V1}'"
echo "verified branch conflict detection, fail strategy, source_wins land, versions (${VERSION_COUNT}), and revert"

step "7. Client-side E2EE directly on S3"
E2EE_MATERIAL="$(supadrive keygen --json | jq -r '.keyBase64')"
[[ -n "$E2EE_MATERIAL" && "$E2EE_MATERIAL" != "null" ]] || fail "keygen --json returned empty keyBase64"
start_s3_mount "$E2EE_URI" /mnt/e2ee-1 e2ee-1 memory --e2ee-key "$E2EE_MATERIAL"
start_s3_mount "$E2EE_URI" /mnt/e2ee-2 e2ee-2 memory --e2ee-key "$E2EE_MATERIAL"

E2EE_PAYLOAD="s3direct-e2ee-plaintext-$$"
printf '%s' "$E2EE_PAYLOAD" > /mnt/e2ee-1/secret.txt
fsync_path /mnt/e2ee-1/secret.txt
wait_for_content /mnt/e2ee-2/secret.txt "$E2EE_PAYLOAD" 15000 >/dev/null
wait_until 10 bash -c 'supadrive files ls "$@" --json / | jq -e "(.items | length) >= 1" >/dev/null' _ "${E2EE_S3_ARGS[@]}" \
  || fail "raw E2EE listing on S3 was empty"
RAW_LIST="$(supadrive files ls "${E2EE_S3_ARGS[@]}" --json /)"
if printf '%s' "$RAW_LIST" | grep -q 'secret\.txt'; then
  fail "raw S3 listing leaked plaintext filename secret.txt: ${RAW_LIST}"
fi
echo "verified client-side E2EE filename blindness and cross-mount decrypt on S3"

step "8. Live Linux FUSE benchmarks (memory vs durable + 8-package go build)"
mkdir -p /mnt/mount-1/bench-memory /mnt/mount-1/compile-bench
echo "--- supadrive-bench (sync-mode=memory) ---"
/usr/local/bin/supadrive-bench --dir /mnt/mount-1/bench-memory --files 100 --threads 4 --size 4096

start_s3_mount "$DURABLE_URI" /mnt/durable-1 durable-1 durable
mkdir -p /mnt/durable-1/bench-durable
echo "--- supadrive-bench (sync-mode=durable) ---"
/usr/local/bin/supadrive-bench --dir /mnt/durable-1/bench-durable --files 100 --threads 4 --size 4096

echo "--- compile-bench (8-package go build on sync-mode=memory) ---"
/usr/local/bin/compile-bench.sh /mnt/mount-1/compile-bench 8

printf '\nALL S3-DIRECT LINUX FUSE E2E CHECKS PASSED\n'
