/**
 * Forbids the shadcn / Tailwind alias layer in `@supadrive/ui` and desktop.
 * Theme colors are rgb triples in `tokens.css` (`--text-primary`, `--bg-page`).
 * StyleX wraps them in `tokens.stylex.ts`. Do not reintroduce `--background`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const uiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(uiRoot, "../..");

const FORBIDDEN = new Set([
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "primary-accent",
  "primary-accent-foreground",
  "primary-muted",
  "primary-muted-hover",
  "destructive",
  "destructive-foreground",
  "info",
  "info-foreground",
  "success",
  "success-foreground",
  "warning",
  "warning-foreground",
  "border",
  "input",
  "ring",
  "highlight",
  "highlight-active",
  "code",
  "code-foreground",
  "code-highlight",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
  "border-subtle",
  "bg-field",
  "fg-base",
  "fg-subtle",
  "fg-muted",
  "fg-disabled",
  "bg-base",
  "bg-base-hover",
  "bg-base-pressed",
  "bg-component-hover",
  "bg-shell",
  "bg-raised",
  "button-primary",
  "bg-hover-overlay",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "radius",
  "sds-icon-size",
  "shadow-shadow-sm",
  "shadow-shadow-base",
  "shadow-shadow-lg",
  "shadow-shadow-2xl",
  "shadow-L1",
  "shadow-L2",
  "shadow-L3",
  "shadow-L4",
  "shadow-L4-wax",
]);

const ROOTS = [
  path.join(uiRoot, "src"),
  path.join(repoRoot, "apps/desktop/src"),
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(css|ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const problems = [];
const files = ROOTS.flatMap((dir) => walk(dir));
const useRe = /var\(\s*--([A-Za-z0-9-]+)/g;
const defRe = /(?:^|[^\w-])--([A-Za-z0-9-]+)\s*:/g;

for (const file of files) {
  const source = stripComments(readFileSync(file, "utf8"));
  const rel = path.relative(repoRoot, file);
  const names = new Set();
  for (const re of [useRe, defRe]) {
    re.lastIndex = 0;
    for (;;) {
      const match = re.exec(source);
      if (!match) break;
      names.add(match[1]);
    }
  }
  for (const name of names) {
    if (FORBIDDEN.has(name)) {
      problems.push({ file: rel, name });
    }
  }
}

if (problems.length === 0) {
  console.log(`check-css-tokens: OK (${files.length} files)`);
  process.exit(0);
}

for (const p of problems) {
  console.error(`  ${p.file}: --${p.name} is a removed alias; use the product token (--text-*, --bg-*, --tint-*, --border-*)`);
}
console.error(`\ncheck-css-tokens: ${problems.length} violation(s)`);
process.exit(1);
