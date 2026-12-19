# Supadrive

Supadrive is a shared POSIX filesystem backed by S3-compatible object storage (Cloudflare R2, Amazon S3).

![Supadrive desktop app](.github/assets/app-preview.png)

Files appear with their real sizes and take 0 bytes on disk until read or pinned. Clients fetch only the byte ranges an app reads, so large files open without a full download.

Platforms: macOS 26+ (Apple FSKit, mounted at `/Volumes/<space-name>`) and Linux (pure-Go read-write FUSE CLI). Windows (WinFsp), iOS, and Android remain experimental and in progress.

## Capabilities

- On-demand byte-range streaming directly from S3-compatible object storage
- HTTPS Files API for environments without FUSE
- Scoped, expiring, revocable access keys per drive or branch
- O(1) copy-on-write branching and landing with conflict checking
- Fine-grained file version history and revert
- Envelope encryption (managed local key or optional AWS KMS)
- Team bring-your-own bucket configuration
- Electron desktop app for spaces, branches, keys, versions, storage, and pinning
- Benchmark harness in `runtime/cmd/supadrive-bench` and `runtime/bench/compile-bench.sh`

## Repository

| Path | What it is |
|---|---|
| `apps/desktop` | Electron desktop app |
| `apps/macos` | Native macOS parts: FSKit extension, host app, Finder Sync |
| `apps/api` | TypeScript API for accounts, workspaces, files, branches, keys, and storage config |
| `apps/landing` | Website at supadrive.app |
| `apps/ios`, `apps/android` | Mobile clients (experimental) |
| `runtime` | Go filesystem, sync, Linux FUSE CLI, storage, and benchmark code |
| `packages` | Shared UI components and config |
| `infra` | AWS CDK infrastructure |

## Development

You need Node 22, pnpm 10, and Go 1.25. Building the macOS app also needs Xcode 26.

```sh
pnpm install
pnpm --filter supadrive-desktop dev
```

To run the API locally, copy `apps/api/.env.example` to `apps/api/.env` first.

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
go -C runtime test ./...
```

Run benchmarks with:

```sh
go -C runtime run ./cmd/supadrive-bench --dir /mnt/workspace --files 200 --threads 8 --size 4096
./runtime/bench/compile-bench.sh /mnt/workspace 20
```

Or run all repository checks at once with `./scripts/agent/verify --full`.
