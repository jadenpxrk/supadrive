# UI package agent guide

## Scope

This file applies to `packages/ui/`.

## Local rules

- `packages/ui` is the shared Supadrive component library.
- Style components with `stylex.create` in the component file.
- The tokens are in `src/styles/tokens.stylex.ts`. The CSS variables are in `src/tokens.css`.
- Do not add Tailwind, `cn()`, `className` styling, or `class-variance-authority` again. Apps style with `sx` / `sx=`.
- Consumers must compile this package with StyleX. Import `stylexVite` from `@supadrive/ui/vite`. Do not copy the StyleX plugin options manually.
- Keep text weights at medium or lighter, unless an existing component variant sets a different weight.
- Use the Supadrive primary color tokens. Do not use one-off app colors.

## Commands

- Preflight: `./scripts/agent/preflight packages/ui`
- Verify changed work: `./scripts/agent/verify --changed`
- Typecheck: `pnpm --filter @supadrive/ui typecheck`
- Spread contract: `pnpm --filter @supadrive/ui check-spread`

## Completion criteria

- Components for app use export through the existing package entrypoints.
- Consumers do not need desktop-local copies of UI components.
