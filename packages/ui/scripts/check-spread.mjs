/**
 * Enforces the styling contract documented in `src/lib/stylex.ts`:
 *
 *   <div   {...props} {...sx([styles.root, sxProp], className, style)} />
 *   <Popup {...props} {...sxState(build, className, style)} />
 *   mergeProps(host, sx(...), props)
 *   <Separator {...props} sx={[styles.separator, sxProp]} />
 *
 * Rules that have silently regressed before:
 *
 *   1. JSX ORDER — within one JSX opening tag, `{...props}` must come *before*
 *      the `sx()` / `sxState()` spread. Otherwise a consumer `style` replaces
 *      the generated one, which carries StyleX's dynamic-style and theme custom
 *      properties (the original AspectRatio bug).
 *
 *   2. THREADING — a component that destructures `className` / `style` must
 *      pass them into the `sx()` / `sxState()` call on the element that also
 *      spreads `props`. Otherwise the consumer's values are dropped entirely.
 *
 *   3. WRAPPER ORDER — named `sx=` is a React prop. `{...props}` after it
 *      replaces the wrapper's style array.
 *
 *   4. mergeProps ORDER — Base UI merges `style` key-by-key with later
 *      winning. `sx()` last inverts consumer vs generated. `useRender` props
 *      must go through `mergeProps`, not object spread.
 *
 *   5. cls — `sx(styles).className` drops generated custom properties.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");

/**
 * Components that deliberately forward `className` / `style` to an inner
 * element instead of to the Base UI host they render. Their prop types narrow
 * those props to the DOM shapes, which the script asserts below.
 */
const FORWARDING_EXCEPTIONS = new Map([
  ["AccordionContent", "forwards className/style to the inner content div"],
  ["AutocompletePopup", "forwards className/style to the surface wrapper span"],
  ["ComboboxInput", "forwards className/style to the InputGroup wrapper"],
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(entry) && !entry.includes(".stories.")) out.push(full);
  }
  return out;
}

function matchParen(s, i) {
  let depth = 0;
  let quote = null;
  while (i < s.length) {
    const c = s[i];
    if (quote) {
      if (c === "\\") { i += 2; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  throw new Error("unbalanced parentheses");
}

function tagEnd(s, i) {
  let depth = 0;
  let quote = null;
  while (i < s.length) {
    const c = s[i];
    if (quote) {
      if (c === "\\") { i += 2; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("{([".includes(c)) depth += 1;
    else if ("})]".includes(c)) depth -= 1;
    else if (c === ">" && depth === 0) return i;
    i += 1;
  }
  return s.length;
}

function openTagAt(s, index) {
  let brace = 0;
  let quote = null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const c = s[i];
    if (quote) {
      if (c === quote && s[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "}") { brace += 1; continue; }
    if (c === "{") { brace = Math.max(0, brace - 1); continue; }
    if (brace !== 0) continue;
    if (c === "<") return i;
    if (c === ">") return -1;
  }
  return -1;
}

function topLevelSxBeforeProps(tag) {
  let brace = 0;
  let quote = null;
  let sxIdx = -1;
  let propsIdx = -1;
  for (let i = 0; i < tag.length; i += 1) {
    const c = tag[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (brace === 0 && tag.startsWith("{...props}", i)) propsIdx = i;
    if (c === "{") { brace += 1; continue; }
    if (c === "}") { brace = Math.max(0, brace - 1); continue; }
    if (brace !== 0) continue;
    if (sxIdx === -1 && tag.startsWith("sx=", i) && (i === 0 || /\s/.test(tag[i - 1]))) {
      sxIdx = i;
    }
  }
  return sxIdx !== -1 && propsIdx !== -1 && sxIdx < propsIdx;
}

function splitArgs(inner) {
  const args = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const c = inner[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("{[(".includes(c)) depth += 1;
    else if ("]})".includes(c)) depth -= 1;
    else if (c === "," && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return args.filter(Boolean);
}

function enclosingComponent(source, index) {
  const before = source.slice(0, index);
  const matches = [...before.matchAll(/(?:^|\n)(?:export\s+)?function\s+([A-Za-z0-9_]+)\s*\(/g)];
  return matches.length ? matches[matches.length - 1][1] : "(unknown)";
}

const problems = [];
const files = walk(srcDir);

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const rel = relative(root, file);
  const line = (i) => source.slice(0, i).split("\n").length;

  // `sxState<Popup.State>(…)` is as common as `sxState(…)`, so match the call
  // name and then skip any generic argument list before the parenthesis.
  const CALL = /\{\.\.\.(sx|sxState)\s*(<[^(]*)?\(/g;
  {
    CALL.lastIndex = 0;
    for (;;) {
      const found = CALL.exec(source);
      if (!found) break;
      const start = found.index;
      const open = start + found[0].length - 1;
      const close = matchParen(source, open);
      if (source[close] !== "}") { CALL.lastIndex = close; continue; }
      const end = close + 1;

      const call = source.slice(open, end - 1);
      const openTag = source.lastIndexOf("<", start);
      const head = source.slice(openTag, start);
      const tail = source.slice(end, tagEnd(source, end));
      const component = enclosingComponent(source, start);

      const propsBefore = head.includes("{...props}");
      const propsAfter = tail.includes("{...props}");

      if (propsAfter) {
        problems.push({
          file: rel,
          line: line(start),
          component,
          kind: "order",
          detail: "{...props} must be spread before the sx()/sxState() result",
        });
      }

      // A forwarding exception routes className/style to an inner element it
      // renders, so its Base UI host must NOT also receive them. The order rule
      // above still applies, and the narrowing assertion below keeps the
      // forwarding honest.
      if ((propsBefore || propsAfter) && !FORWARDING_EXCEPTIONS.has(component)) {
        const body = source.slice(
          Math.max(0, source.lastIndexOf("\nfunction ", start), source.lastIndexOf("\nexport function ", start)),
          start,
        );
        const destructures = (name) =>
          new RegExp(`[{,]\\s*${name}\\s*[,}]`).test(body) ||
          new RegExp(`^\\s*${name},\\s*$`, "m").test(body);

        if (destructures("className") && !/\bclassName\b/.test(call)) {
          problems.push({
            file: rel,
            line: line(start),
            component,
            kind: "threading",
            detail: "className is destructured but not passed to sx()/sxState()",
          });
        }
        if (destructures("style") && !/\bstyle\b/.test(call)) {
          problems.push({
            file: rel,
            line: line(start),
            component,
            kind: "threading",
            detail: "style is destructured but not passed to sx()/sxState()",
          });
        }
        if (!destructures("style")) {
          problems.push({
            file: rel,
            line: line(start),
            component,
            kind: "threading",
            detail:
              "component spreads props onto a styled element but never destructures `style`, so a consumer style would replace the generated one",
          });
        }
      }

      CALL.lastIndex = end;
    }
  }

  // Named `sx=` on a wrapper around another SDS component is a React prop,
  // not a DOM spread. `{...props}` after it replaces the merged array.
  // Only attributes on the same element count: `render={<Input sx={...} />}`
  // nested inside the tag is a different node.
  {
    const PROP_SPREAD = /\{\.\.\.props\}/g;
    PROP_SPREAD.lastIndex = 0;
    for (;;) {
      const found = PROP_SPREAD.exec(source);
      if (!found) break;
      const start = found.index;
      const openTag = openTagAt(source, start);
      if (openTag === -1) continue;
      const end = tagEnd(source, start);
      const tag = source.slice(openTag, end);
      if (topLevelSxBeforeProps(tag)) {
        problems.push({
          file: rel,
          line: line(start),
          component: enclosingComponent(source, start),
          kind: "wrapper-order",
          detail:
            "named sx= comes before {...props}; props.sx replaces the wrapper's styles. Put sx= after {...props}",
        });
      }
    }
  }

  // useRender + mergeProps: style is merged key-by-key with later winning.
  // Passing sx() last is the JSX order and inverts consumer-vs-generated.
  {
    const MERGE = /mergeProps(?:<[^>]*>)?\(/g;
    MERGE.lastIndex = 0;
    for (;;) {
      const found = MERGE.exec(source);
      if (!found) break;
      const open = found.index + found[0].length - 1;
      const close = matchParen(source, open);
      const inner = source.slice(open + 1, close - 1);
      const args = splitArgs(inner);
      const last = args[args.length - 1] ?? "";
      if (/^sx(State)?\s*(<[^>]*>)?\s*\(/.test(last)) {
        problems.push({
          file: rel,
          line: line(found.index),
          component: enclosingComponent(source, found.index),
          kind: "merge-order",
          detail:
            "mergeProps merges style key-by-key with later winning; sx() last overlays generated keys on the consumer. Pass sx() first, props last",
        });
      }
      MERGE.lastIndex = close;
    }
  }

  {
    const RENDER = /useRender\s*\(/g;
    RENDER.lastIndex = 0;
    for (;;) {
      const found = RENDER.exec(source);
      if (!found) break;
      const open = found.index + found[0].length - 1;
      const close = matchParen(source, open);
      const call = source.slice(open, close);
      const propsValue = call.match(/\bprops:\s*/);
      if (propsValue) {
        const rest = call.slice(propsValue.index + propsValue[0].length).trimStart();
        if (!rest.startsWith("mergeProps")) {
          problems.push({
            file: rel,
            line: line(found.index),
            component: enclosingComponent(source, found.index),
            kind: "use-render",
            detail:
              "useRender props must go through mergeProps so style is merged key-by-key; object spread replaces it",
          });
        }
      }
      RENDER.lastIndex = close;
    }
  }

  if (/\bsx(State)?\s*(<[^>]*>)?\s*\([^;]*?\)\.className/.test(source)) {
    problems.push({
      file: rel,
      line: 1,
      component: rel,
      kind: "cls",
      detail: "sx().className drops generated custom properties; use cls() for class-string APIs",
    });
  }
}

// The three exceptions must keep narrowing className/style away from the Base
// UI host, otherwise "forwarded to an inner element" is just a silent drop.
for (const [component, why] of FORWARDING_EXCEPTIONS) {
  const hit = files
    .map((f) => ({ f, s: readFileSync(f, "utf8") }))
    .find(({ s }) => new RegExp(`function ${component}\\(`).test(s));
  if (!hit) {
    problems.push({
      file: "(none)", line: 0, component, kind: "exception",
      detail: "listed as a forwarding exception but no longer exists",
    });
    continue;
  }
  const start = hit.s.indexOf(`function ${component}(`);
  const signature = hit.s.slice(start, start + 1400);
  if (!/"className"\s*\|\s*"style"|className\?: string/.test(signature)) {
    problems.push({
      file: relative(root, hit.f), line: hit.s.slice(0, start).split("\n").length,
      component, kind: "exception",
      detail: `${why}, but its props no longer narrow className/style to the DOM shapes`,
    });
  }
}

if (problems.length === 0) {
  console.log(`check-spread: OK (${files.length} files)`);
  process.exit(0);
}

const byFile = new Map();
for (const p of problems) {
  if (!byFile.has(p.file)) byFile.set(p.file, []);
  byFile.get(p.file).push(p);
}
for (const [file, list] of byFile) {
  console.error(`\n${file}`);
  for (const p of list) console.error(`  ${p.line}: [${p.kind}] ${p.component}: ${p.detail}`);
}
console.error(`\ncheck-spread: ${problems.length} violation(s)`);
process.exit(1);
