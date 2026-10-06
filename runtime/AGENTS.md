# Runtime agent guide

## Scope

This file applies to `runtime/`.

## Local rules

- This directory is the Go runtime layer for the Supadrive file and sync behavior.
- Keep the macOS behavior compatible with the existing Supadrive Folder flow.
- Treat Windows work here as unfinished until someone tests it by hand on Windows.

## Commands

- Preflight: `./scripts/agent/preflight runtime`
- Verify changed work: `./scripts/agent/verify --changed`
- Test: `go -C runtime test ./...`

## Completion criteria

- The Go tests pass for runtime changes.
- Platform claims include only the behavior that you tested.
