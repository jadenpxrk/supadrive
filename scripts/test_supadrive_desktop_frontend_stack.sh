#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP_ROOT="$ROOT/apps/desktop"
DESKTOP_PACKAGE="$DESKTOP_ROOT/package.json"
RENDERER_SRC="$DESKTOP_ROOT/src/renderer/src"

fail() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

forbid_path() {
  local path="$1"
  [[ ! -e "$path" ]] || fail "desktop app should not keep local UI scaffolding: ${path#$ROOT/}"
}

forbid_package_dep() {
  local dep="$1"
  if /usr/bin/grep -Fq "\"$dep\"" "$DESKTOP_PACKAGE"; then
    fail "desktop package should not depend directly on UI internals: $dep"
  fi
}

forbid_renderer_import() {
  local needle="$1"
  if /usr/bin/grep -R -Fq "$needle" "$RENDERER_SRC"; then
    fail "desktop renderer should use @supadrive/ui instead of importing $needle"
  fi
}

forbid_renderer_class_name() {
  if /usr/bin/grep -R -E --include='*.tsx' --include='*.ts' -n 'className=' "$RENDERER_SRC"; then
    fail "desktop renderer should style with StyleX sx/sx=, not className"
  fi
}

forbid_renderer_tailwind() {
  if /usr/bin/grep -R -E --include='*.tsx' --include='*.ts' --include='*.css' -n 'tailwindcss|\bcn\(|@supadrive/ui/tailwind' "$RENDERER_SRC" "$DESKTOP_ROOT/electron.vite.config.ts" "$DESKTOP_ROOT/vite.config.ts"; then
    fail "desktop app should not import Tailwind or cn()"
  fi
}

forbid_path "$DESKTOP_ROOT/components.json"
forbid_path "$RENDERER_SRC/components/ui"
forbid_path "$RENDERER_SRC/lib/utils.ts"
forbid_path "$RENDERER_SRC/hooks/use-media-query.ts"

for dep in \
  '@base-ui/react' \
  '@fontsource-variable/geist-mono' \
  '@fontsource-variable/inter' \
  'class-variance-authority' \
  'clsx' \
  'react-day-picker' \
  'shadcn' \
  'tailwind-merge' \
  'tailwindcss' \
  '@tailwindcss/vite' \
  'tw-animate-css'
do
  forbid_package_dep "$dep"
done

for import_path in \
  'from "@/components/ui' \
  'from "@/lib/utils' \
  'from "@base-ui/react' \
  'from "class-variance-authority' \
  'from "clsx' \
  'from "react-day-picker' \
  'from "tailwind-merge'
do
  forbid_renderer_import "$import_path"
done

if ! /usr/bin/grep -R -Fq 'from "@supadrive/ui"' "$RENDERER_SRC"; then
  fail "desktop renderer should import reusable UI from @supadrive/ui"
fi

forbid_renderer_class_name
forbid_renderer_tailwind

printf 'supadriveDesktopFrontendStack=supadrive-ui-stylex\n'
