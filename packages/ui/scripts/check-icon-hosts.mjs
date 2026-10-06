/**
 * Icon sizes are not a visual-QA problem. Tabler SVGs default to 24px. StyleX
 * only overrides that when BOTH are present:
 *
 *   1. `--icon-size` from `icons.*`
 *   2. `data-sds-icons` (`iconHost`) on an ancestor
 *
 * This script diffs those sizes against the last Tailwind UI (`54ce125`) and
 * fails if a host sets `icons.*` / `buttonVariants()` without `data-sds-icons`.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "src");
const BASELINE = "54ce125";
const repoRoot = path.resolve(root, "../..");

const TAILWIND_SIZE_TO_REM = {
  3: "0.75rem",
  "3.5": "0.875rem",
  4: "1rem",
  "4.5": "1.125rem",
  5: "1.25rem",
};

const BUTTON_VARIANTS_NO_DOM_HOST = new Set([
  "src/components/ui/button-variants.ts",
  "src/components/ui/calendar.tsx",
]);

const ICONS_WITHOUT_OWN_HOST = new Set([
  "src/components/ui/button-variants.ts",
  "src/components/ui/menu-surface.tsx",
  "src/components/ui/toggle-variants.ts",
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(entry) && !entry.includes(".stories.")) out.push(full);
  }
  return out;
}

function gitShow(rel) {
  try {
    return execFileSync("git", ["show", `${BASELINE}:${rel}`], {
      encoding: "utf8",
      cwd: repoRoot,
    });
  } catch (error) {
    throw new Error(`cannot read ${rel} at ${BASELINE}: ${error.message}`);
  }
}

function parseIconTokens(source) {
  const tokens = {};
  const re = /(\w+):\s*\{\s*"--icon-size":\s*"([^"]+)"/g;
  for (;;) {
    const match = re.exec(source);
    if (!match) break;
    tokens[match[1]] = match[2];
  }
  return tokens;
}

function parseSizeIcons(source) {
  const start = source.indexOf("const sizeIcons");
  const open = source.indexOf("{", start);
  const close = source.indexOf("};", open);
  if (start === -1 || open === -1 || close === -1) {
    throw new Error("sizeIcons map not found in button-variants.ts");
  }
  const map = {};
  const re = /(?:"([^"]+)"|(\w+)):\s*"(\w+)"/g;
  const block = source.slice(open, close);
  for (;;) {
    const match = re.exec(block);
    if (!match) break;
    map[match[1] ?? match[2]] = match[3];
  }
  return map;
}

function parseTailwindButtonSvgSizes(source) {
  const start = source.indexOf("const sizes = {");
  const close = source.indexOf("} satisfies Record<NonNullable<ButtonVariantProps[\"size\"]>", start);
  if (start === -1 || close === -1) {
    throw new Error(`sizes map not found in ${BASELINE} button-variants.ts`);
  }
  const block = source.slice(start, close).replace(/\s+/g, " ");
  const map = {};
  const re = /(?:"([\w-]+)"|(\w+)):\s*"([^"]+)"/g;
  for (;;) {
    const match = re.exec(block);
    if (!match) break;
    const key = match[1] ?? match[2];
    const svg = match[3].match(/:size-([\d.]+)/);
    map[key] = svg ? svg[1] : null;
  }
  return map;
}

function enclosingFunction(source, index) {
  const before = source.slice(0, index);
  const matches = [
    ...before.matchAll(/(?:^|\n)(?:export\s+)?function\s+([A-Za-z0-9_]+)\s*\(/g),
  ];
  return matches.length ? matches[matches.length - 1][1] : null;
}

function functionRegion(source, name) {
  const start = source.search(new RegExp(`(?:export\\s+)?function\\s+${name}\\s*\\(`));
  if (start === -1) return "";
  const rest = source.slice(start + 1);
  const next = rest.search(/\n(?:export\s+)?function\s+/);
  return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
}

const problems = [];
const files = walk(srcDir);

const iconTokens = parseIconTokens(
  readFileSync(path.join(srcDir, "styles/common.stylex.ts"), "utf8"),
);
const sizeIcons = parseSizeIcons(
  readFileSync(path.join(srcDir, "components/ui/button-variants.ts"), "utf8"),
);
const tailwindSizes = parseTailwindButtonSvgSizes(
  gitShow("packages/ui/src/components/ui/button-variants.ts"),
);

const baseSvg = tailwindSizes.default;
if (!baseSvg) {
  problems.push({
    file: "packages/ui/src/components/ui/button-variants.ts",
    line: 0,
    kind: "baseline",
    detail: `${BASELINE} default button size has no [&_svg]:size-N`,
  });
}

for (const [size, tailwindStep] of Object.entries(tailwindSizes)) {
  const expectedStep = tailwindStep ?? baseSvg;
  const expected = TAILWIND_SIZE_TO_REM[expectedStep];
  if (!expected) {
    problems.push({
      file: "packages/ui/src/components/ui/button-variants.ts",
      line: 0,
      kind: "baseline",
      detail: `${BASELINE} button size "${size}" uses unknown Tailwind size-${expectedStep}`,
    });
    continue;
  }
  const token = sizeIcons[size];
  const actual = iconTokens[token];
  if (actual !== expected) {
    problems.push({
      file: "src/components/ui/button-variants.ts",
      line: 0,
      kind: "size-map",
      detail: `button size "${size}" is ${actual ?? `missing token ${token}`} (${token}); ${BASELINE} was size-${expectedStep} (${expected})`,
    });
  }
}

const sidebarSource = readFileSync(path.join(srcDir, "components/ui/sidebar.tsx"), "utf8");
const sidebarBaseline = gitShow("packages/ui/src/components/ui/sidebar.tsx");
const sidebarSvg = sidebarBaseline.match(/_svg[^\n]*:size-([\d.]+)/);
if (!sidebarSvg || TAILWIND_SIZE_TO_REM[sidebarSvg[1]] !== "1rem") {
  problems.push({
    file: "src/components/ui/sidebar.tsx",
    line: 0,
    kind: "baseline",
    detail: `${BASELINE} sidebar menu svg size is no longer size-4; update this check`,
  });
}
const menuButtonFn = functionRegion(sidebarSource, "SidebarMenuButton");
if (!/\biconHost\b/.test(menuButtonFn) && !/data-sds-icons/.test(menuButtonFn)) {
  problems.push({
    file: "src/components/ui/sidebar.tsx",
    line: sidebarSource.slice(0, sidebarSource.indexOf("function SidebarMenuButton")).split("\n").length,
    kind: "host",
    detail: "SidebarMenuButton sets --icon-size via buttonVariants but never marks data-sds-icons, so Tabler icons stay 24px",
  });
}
const menuButtonVariantsFn = functionRegion(sidebarSource, "sidebarMenuButtonVariants");
if (!/\bicons\.md\b/.test(menuButtonVariantsFn)) {
  problems.push({
    file: "src/components/ui/sidebar.tsx",
    line: 0,
    kind: "size-map",
    detail: "sidebarMenuButtonVariants must apply icons.md; 54ce125 used size-4 on every sidebar menu size",
  });
}

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const rel = path.relative(root, file).replaceAll("\\", "/");

  if (source.includes("buttonVariants(") && !BUTTON_VARIANTS_NO_DOM_HOST.has(rel)) {
    if (!/\biconHost\b/.test(source) && !/data-sds-icons/.test(source)) {
      problems.push({
        file: rel,
        line: 1,
        kind: "host",
        detail: "calls buttonVariants() but never sets iconHost / data-sds-icons, so descendant SVGs keep Tabler's 24px default",
      });
    }
  }

  if (ICONS_WITHOUT_OWN_HOST.has(rel)) continue;

  const ICON_USE = /\bicons\.\w+/g;
  const seen = new Set();
  for (;;) {
    const found = ICON_USE.exec(source);
    if (!found) break;
    const name = enclosingFunction(source, found.index);
    if (!name || seen.has(name) || /Variants$/.test(name)) continue;
    seen.add(name);
    const body = functionRegion(source, name);
    if (!/\biconHost\b/.test(body) && !/data-sds-icons/.test(body)) {
      problems.push({
        file: rel,
        line: source.slice(0, found.index).split("\n").length,
        kind: "host",
        detail: `${name} applies icons.* without data-sds-icons / iconHost on that host`,
      });
    }
  }
}

if (problems.length === 0) {
  const mapped = Object.keys(tailwindSizes).length;
  console.log(`check-icon-hosts: OK (${mapped} button sizes vs ${BASELINE}, ${files.length} files)`);
  process.exit(0);
}

const byFile = new Map();
for (const p of problems) {
  if (!byFile.has(p.file)) byFile.set(p.file, []);
  byFile.get(p.file).push(p);
}
for (const [file, list] of byFile) {
  console.error(`\n${file}`);
  for (const p of list) console.error(`  ${p.line}: [${p.kind}] ${p.detail}`);
}
console.error(`\ncheck-icon-hosts: ${problems.length} violation(s)`);
process.exit(1);
