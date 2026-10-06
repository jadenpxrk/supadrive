# Supadrive agent guide

## Repository

- Read `README.md` for contributor setup.
- Read the nearest `AGENTS.md` for the area that you change.
- If `AGENTS.local.md` exists at the repository root, read it for maintainer-only instructions. It is not picked up automatically.
- Keep `AGENTS.local.md` and `docs/local/` untracked. Contributors do not need these files to build or run checks.
- `apps/desktop` is the Electron desktop app. `apps/api` is the TypeScript control plane. `apps/landing` is the Next.js site.
- `runtime` contains the Go filesystem, sync, storage, and helper binaries. `apps/macos` is the macOS FSKit extension and host app.
- `infra` contains AWS CDK source. Put live account access, deployment procedures, signing setup, and machine-specific tests in the local guide.

## Checks

- Run `./scripts/agent/preflight <paths>` before you edit.
- Run the smallest relevant package checks. Then run `./scripts/agent/verify --changed`.
- Workspace checks: `pnpm typecheck`, `pnpm test`, `pnpm lint`.
- Desktop: `pnpm --filter supadrive-desktop typecheck`, `pnpm --filter supadrive-desktop test`, `pnpm --filter supadrive-desktop build`.
- API: `pnpm --filter @supadrive/api typecheck`, `pnpm --filter @supadrive/api test`.
- Landing: `pnpm --filter @supadrive/landing lint`, `pnpm --filter @supadrive/landing typecheck`.
- Runtime: `go -C runtime test ./...`.
- Before you commit, run `./scripts/agent/verify --staged`. Then review the staged changes.

## Design system

- Use only StyleX in `@supadrive/ui` and `apps/desktop`. Style with `stylex.create` and `sx` / `sx=`.
- Do not add Tailwind, `cn()`, or `className` styling in `@supadrive/ui` or `apps/desktop`. `apps/landing` can keep Tailwind.
- Use the shared UI components and tokens from `packages/ui`.
- Cmd+K Spotlight is a dedicated BrowserWindow with `SpotlightPanel`. Do not mount Command or CommandDialog in it.
- Keep the in-app CommandDialog separate. Spotlight can use only the design-system tokens.
- Keep Spotlight warm. Show or clear the renderer content. Do not toggle Spotlight with hide/show or with opacity changes that animate on macOS.

## Product boundaries

- The macOS folder mounts at `/Volumes/<filespace-name>`.
- Customer tests use packaged installers and the normal sign-in. Label source builds and developer commands as internal validation.
- Keep storage-provider and runtime details out of the normal onboarding.
- Before you replace an installed `Supadrive.app`, stop `SupadriveFolder` with the desktop data root. This makes sure that mounted FSKit volumes unmount cleanly.
- If a filespace cannot connect because the storage config is missing, fix the API/storage config path.
- Claim only the Windows behavior that you verified on Windows.

## Documentation

- Tracked docs are short READMEs for contributors. Do not add planning notes, design essays, or test reports to the repo.
- Put private notes, release operations, and local test reports in `docs/local/`, indexed in `AGENTS.local.md`.
