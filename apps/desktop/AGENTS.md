# Desktop agent guide

## Scope

This file applies to `apps/desktop/`.

## Local rules

- Use `@supadrive/ui` for reusable UI components.
- Do not add `apps/desktop/src/renderer/src/components/ui`.
- Use app-level `className` values only for layout or spacing. Put visual component styles in `packages/ui`.
- Do not show onboarding step counters, current-step labels, or sidebar step chrome.
- Keep the macOS customer flow on Supadrive Folder, mounted at `/Volumes/<filespace-name>`.

## Commands

- Preflight: `./scripts/agent/preflight apps/desktop`
- Verify changed work: `./scripts/agent/verify --changed`
- Typecheck: `pnpm --filter supadrive-desktop typecheck`
- Test: `pnpm --filter supadrive-desktop test`
- Build: `pnpm --filter supadrive-desktop build`

## Completion criteria

- The relevant desktop tests pass.
- The customer first-run text is simple. It does not claim that Windows is ready for production.
