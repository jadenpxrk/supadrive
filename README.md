# Supadrive

Supadrive mounts cloud object storage as a normal folder on your Mac.

![Supadrive desktop app](.github/assets/app-preview.png)

Your files show up in Finder at `/Volumes/<space-name>` with their real sizes, but take
0 bytes on disk. When an app opens a file, Supadrive fetches only the byte ranges the app
reads, so large files open without a full download. Files are stored in Cloudflare R2.

It uses Apple's FSKit, so there's no kernel extension or macFUSE to install.
Requires macOS 26 or later.

**Status:** early. macOS is the main platform. Windows (WinFsp), iOS, and Android are in
progress and not ready for real use.

## Repository

| Path | What it is |
|---|---|
| `apps/desktop` | Electron desktop app |
| `apps/macos` | Native macOS parts: FSKit extension, host app, Finder Sync |
| `apps/api` | TypeScript API for accounts, workspaces, and storage access |
| `apps/landing` | Website at supadrive.app |
| `apps/ios`, `apps/android` | Mobile clients (early) |
| `runtime` | Go filesystem, sync, and storage code |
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

Or run everything at once with `./scripts/agent/verify --full`.
