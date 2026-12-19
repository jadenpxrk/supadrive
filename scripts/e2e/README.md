# Linux FUSE end-to-end verification

This harness runs PostgreSQL 16, VersityGW (S3), the Supadrive API, and a Linux container with `/dev/fuse` to verify Supadrive end to end.

## 1. Run with local VersityGW (S3) and PostgreSQL 16

```sh
./scripts/e2e/run-linux-fuse-e2e.sh
```

Flags:

- `--keep`: leave containers running after the run for inspection.
- `--skip-pg-tests`: skip running the `@supadrive/api` Vitest suite against Postgres 16 on `127.0.0.1:55432`.

## 2. Override with AWS S3 and AWS KMS

Export your bucket, regional S3 endpoint, credentials, and optional KMS key ARN before running the script:

```sh
export SUPADRIVE_STORAGE_BUCKET="your-e2e-bucket"
export SUPADRIVE_STORAGE_REGION="us-east-1"
export SUPADRIVE_STORAGE_ENDPOINT_URL="https://s3.us-east-1.amazonaws.com"
export SUPADRIVE_STORAGE_ACCESS_KEY_ID="..."
export SUPADRIVE_STORAGE_SECRET_ACCESS_KEY="..."
export AWS_REGION="us-east-1"
export AWS_ACCESS_KEY_ID="..."
export AWS_SECRET_ACCESS_KEY="..."
export AWS_SESSION_TOKEN="..."
export AWS_KMS_KEY_ARN="arn:aws:kms:us-east-1:123456789012:key/..."
./scripts/e2e/run-linux-fuse-e2e.sh
```

## 3. What the suite checks

1. API `/readyz`, login code verification, team creation, and access key minting.
2. Live cross-mount SSE invalidation latency between two simultaneous Linux FUSE mounts (fails above 5s).
3. Direct-to-S3 packed small-file slabs (50 x 4 KiB files), read back byte-for-byte with `slabOffset` and `slabLength` confirmed via `/v1/files/stat`.
4. Real POSIX operations: case-sensitive siblings, symlinks, unlink-while-open, rename-over-open-file, and `git init/add/commit/status/log`.
5. Copy-on-write branching, conflict detection on land, `source_wins` land, file versions, and revert to version 1.
6. Live Linux FUSE benchmarks via `supadrive-bench` and `compile-bench.sh`.
7. Managed KMS encryption: raw S3 objects start with `SDE1` with no plaintext leakage, and cross-mount reads match SHA-256.
8. Client E2EE: server tree hides plaintext names, `/v1/files/content` returns `403`, and cross-mount reads decrypt with the local key.
9. Hosted MCP at `/mcp`: `initialize`, `tools/list`, `write_file` with `offset`, `read_file` with `range`, `stat_many`, `fork_branch`, `branch_conflicts`, and `land_branch`.
10. Mountless `files` commands, `drive regions`, presigned uploads above 256 KiB, `overwrite=false` returning `409`, `Range` returning `206` and `416`, and `upload --list` and `--resume`.
11. Hard links across two mounts: shared inode, `nlink` counts, write-through, and survival after unlinking one name.
12. A workspace admin key and its child key, cascade revoke that disconnects a live `--pack-size 8M --observe` mount, plus `mounts`, `trim`, and `prefetch --blobs`.
13. Hosted sharing with `--host`, read-write and read-only host tokens, `remote mount`, `remote list`, `remote unmount`, a `403` for read-only writes, and token revoke.
14. Multi-device E2EE keys: `drive keys init`, `owner`, `request`, `requests`, `grant`, `log`, `rotate-signing`, and `revoke`, with mounts that load the drive key from the local keystore.
