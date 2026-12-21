# Supadrive

Turn cloud storage (Amazon S3 or Cloudflare R2) into a shared local folder for AI agents, teammates, and large files.

![Supadrive desktop app](.github/assets/app-preview.png)

Files show up with their real sizes and take 0 bytes on disk until an app reads or pins them. Supadrive fetches only the parts a program actually needs, so huge files and repos open right away without a full download.

Works on macOS, Linux, and Windows (verified in CI), plus a web API, TypeScript SDK, and MCP server for environments without local folders.

## Two ways to run

- Team mode (Supadrive server + S3/R2): best when people and agents share folders at the same time. Gives you live updates across machines, file locks so writers do not step on each other, crash-safe saves, desktop apps, permissions, and an MCP server.
- Direct bucket mode (`supadrive mount s3://my-bucket/folder /mnt/work`): connect straight to your own S3 or Cloudflare R2 bucket with no server or database to run. Built for fast, cheap cloud sandboxes.

## What it can do

- Open huge files with zero local disk used, and pin folders offline when needed
- Give every AI agent its own isolated branch in milliseconds, check for conflicts, and merge results back
- Keep per-file version history and roll back any file to an earlier version
- Run real developer tools (`git`, compilers, editors) inside shared cloud folders
- Share drives with scoped, expiring keys that disconnect active machines immediately when revoked, or share a live folder with a temporary token
- Protect files with built-in encryption, key rotation, or end-to-end encryption where even the server cannot read file names or contents
- Bring your own S3 or Cloudflare R2 bucket
- Access the same files from the desktop app, terminal UI, CLI, web API, TypeScript SDK, or MCP server

## Repository

| Path | What it is |
|---|---|
| `apps/desktop` | Desktop app |
| `apps/macos` | Native macOS Finder drive and extensions |
| `apps/api` | Backend server (accounts, files API, MCP, branches, keys, encryption) |
| `apps/landing` | Website at supadrive.app |
| `apps/ios`, `apps/android` | Mobile clients (experimental) |
| `runtime` | Go filesystem engine, CLI, terminal UI, direct bucket engine, and benchmarks |
| `packages/sdk` | TypeScript SDK |
| `packages/ui` | Shared UI components |
| `infra` | AWS CDK deployment stack |
| `scripts/e2e` | Docker end-to-end test and benchmark suites |

## Development

You need Node 22, pnpm 10, and Go 1.25. Building the macOS app also needs Xcode 26.

```sh
pnpm install
pnpm --filter supadrive-desktop dev
```

To run the API locally, copy `apps/api/.env.example` to `apps/api/.env` first.

To connect a bucket directly as a local folder with no server or database:

```sh
go -C runtime run ./cmd/supadrive mount s3://my-bucket/my-folder /mnt/workspace
```

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
go -C runtime test ./...
```

Run benchmarks and live Docker verification with:

```sh
go -C runtime run ./cmd/supadrive-bench --dir /mnt/workspace --files 200 --threads 8 --size 4096
./runtime/bench/compile-bench.sh /mnt/workspace 20
./scripts/e2e/run-linux-fuse-e2e.sh
./scripts/e2e/run-scale-bench.sh
./scripts/e2e/run-s3direct-e2e.sh
```

Or run all repository checks at once with `./scripts/agent/verify --full`.
