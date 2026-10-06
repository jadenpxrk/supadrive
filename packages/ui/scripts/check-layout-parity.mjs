/**
 * Layout parity against the last Tailwind UI (`54ce125`). Icon size is covered
 * by check-icon-hosts.mjs. This walks the desktop class strings and the UI
 * primitives the desktop actually mounts, then fails if StyleX drifted.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const uiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(uiRoot, "../..");
const BASELINE = "54ce125";

function gitShow(rel) {
  return execFileSync("git", ["show", `${BASELINE}:${rel}`], {
    encoding: "utf8",
    cwd: repoRoot,
  });
}

function readRepo(rel) {
  return readFileSync(path.join(repoRoot, rel), "utf8");
}

function blockAfter(source, startNeedle) {
  const start = source.indexOf(startNeedle);
  if (start === -1) return "";
  const open = source.indexOf("{", start);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

const problems = [];

function requireBaseline(rel, needle, why) {
  const source = gitShow(rel);
  if (!source.includes(needle)) {
    problems.push({
      file: `git:${BASELINE}:${rel}`,
      detail: `${BASELINE} no longer has ${JSON.stringify(needle)}; ${why}`,
    });
  }
}

function requireBlock(file, start, must, why) {
  const source = readRepo(file);
  const haystack = start.startsWith("<") ? source : blockAfter(source, start);
  if (!haystack || (start.startsWith("<") && !source.includes(start))) {
    problems.push({ file, detail: `missing ${start} (${why})` });
    return;
  }
  for (const snippet of must) {
    if (!haystack.includes(snippet)) {
      problems.push({
        file,
        detail: `${start} is missing ${snippet}; ${why}`,
      });
    }
  }
}

function forbidBlock(file, start, forbidden, why) {
  const source = readRepo(file);
  const haystack = blockAfter(source, start);
  if (!haystack) {
    problems.push({ file, detail: `missing ${start} (${why})` });
    return;
  }
  for (const snippet of forbidden) {
    if (haystack.includes(snippet)) {
      problems.push({
        file,
        detail: `${start} still has ${snippet}; ${why}`,
      });
    }
  }
}

requireBaseline(
  "packages/ui/src/components/ui/sidebar.tsx",
  "flex w-full",
  "sidebar menu button filled the rail",
);
requireBaseline(
  "packages/ui/src/components/ui/sidebar.tsx",
  "h-[var(--sidebar-menu-button-height)] w-full bg-background shadow-none",
  "sidebar search used the menu-button height token, not h-8",
);
requireBaseline(
  "packages/ui/src/components/ui/sidebar.tsx",
  "flex h-8 shrink-0 items-center rounded-lg px-2 text-xs",
  "group labels were px-2, not px-2.5",
);
requireBaseline(
  "apps/desktop/src/renderer/src/app.tsx",
  "flex w-full items-center gap-4 px-4 py-3",
  "settings overview rows were flex w-full",
);
requireBaseline(
  "apps/desktop/src/renderer/src/app.tsx",
  "mx-auto grid w-full max-w-3xl gap-8 pb-8",
  "settings page was max-w-3xl",
);
requireBaseline(
  "apps/desktop/src/renderer/src/app.tsx",
  "flex h-12 items-center gap-1 pl-24 pr-2",
  "traffic-light row was h-12 pl-24",
);
requireBaseline(
  "apps/desktop/src/renderer/src/app.tsx",
  "relative w-[220px]",
  "files search was 220px",
);
requireBaseline(
  "apps/desktop/src/renderer/src/app.tsx",
  "relative w-[250px]",
  "spaces search was 250px",
);
requireBaseline(
  "apps/desktop/src/renderer/src/components/layout/app-shell.tsx",
  'open ? "pl-2" : "pl-[5.625rem]"',
  "collapsed main header inset was 5.625rem",
);
requireBaseline(
  "packages/ui/src/components/ui/table.tsx",
  "[background-color:transparent]",
  "table container was transparent, no card chrome",
);
requireBaseline(
  "packages/ui/src/components/ui/table.tsx",
  "hover:[background-color:var(--color-tint-secondary)]",
  "table rows washed on hover",
);
requireBaseline(
  "packages/ui/src/components/ui/table.tsx",
  "[background-color:transparent] [color:var(--color-text-primary)] [padding-block:0.625rem]",
  "table heads were transparent",
);
requireBaseline(
  "packages/ui/src/components/ui/input.tsx",
  '"h-7"',
  "default input was h-7 (1.75rem), not control-height",
);
requireBaseline(
  "packages/ui/src/components/ui/avatar.tsx",
  "rounded-full bg-background",
  "avatar root was page background, not accent",
);
requireBaseline(
  "packages/ui/src/index.css",
  "--text-base: var(--text-sm);",
  "text-base was aliased to 14px",
);
requireBaseline(
  "packages/ui/src/index.css",
  "--control-height: 1.875rem;",
  "control height was 1.875rem",
);
requireBaseline(
  "packages/ui/src/components/ui/command.tsx",
  "duration-fastest!",
  "command overlay used duration-fastest (50ms)",
);

const APP = "apps/desktop/src/renderer/src/styles/app.stylex.ts";
const SIDEBAR = "packages/ui/src/components/ui/sidebar.tsx";
const CARD = "packages/ui/src/components/ui/card.tsx";
const TABLE = "packages/ui/src/components/ui/table.tsx";
const INPUT = "packages/ui/src/components/ui/input.tsx";
const AVATAR = "packages/ui/src/components/ui/avatar.tsx";
const EMPTY = "packages/ui/src/components/ui/empty.tsx";
const TABS = "packages/ui/src/components/ui/tabs.tsx";
const COMMAND = "packages/ui/src/components/ui/command.tsx";
const POPOVER = "packages/ui/src/components/ui/popover.tsx";
const DROPDOWN = "packages/ui/src/components/ui/dropdown-menu.tsx";
const DIALOG = "packages/ui/src/styles/dialog-surface.stylex.ts";
const BUTTON = "packages/ui/src/components/ui/button-variants.ts";
const HEADING = "packages/ui/src/components/primitives/heading.tsx";
const TEXT = "packages/ui/src/components/primitives/text.tsx";
const SCREEN = "packages/ui/src/components/ui/screen-layout.tsx";
const APP_TSX = "apps/desktop/src/renderer/src/app.tsx";
const SETTINGS_VIEW = "apps/desktop/src/renderer/src/components/settings-view.tsx";
const APP_HEADER = "apps/desktop/src/renderer/src/components/app-header.tsx";
const SHELL = "apps/desktop/src/renderer/src/components/layout/app-shell.tsx";

const CONTRACTS = [
  {
    file: SIDEBAR,
    start: "menuButton:",
    must: ['display: "flex"', 'width: "100%"'],
    why: "54ce125 sidebar menu button was flex w-full",
  },
  {
    file: SIDEBAR,
    start: "input:",
    must: ['height: "var(--sidebar-menu-button-height)"'],
    why: "54ce125 SidebarInput was h-[var(--sidebar-menu-button-height)], not 2rem",
  },
  {
    file: SIDEBAR,
    start: "groupLabel:",
    must: ['paddingInline: "0.5rem"', 'height: "2rem"'],
    why: "54ce125 group labels were h-8 px-2",
  },
  {
    file: CARD,
    start: "root:",
    must: ['width: "100%"'],
    why: "settings overview rows are card children; without width 100% the card shrinks",
  },
  {
    file: CARD,
    start: "rootFlush:",
    must: ["gap: 0", "paddingBlock: 0"],
    why: "54ce125 settings cards were gap-0 py-0",
  },
  {
    file: APP,
    start: "settingsNav:",
    must: ['display: "flex"', 'width: "100%"'],
    why: "54ce125 settings overview buttons were flex w-full",
  },
  {
    file: APP,
    start: "settingsPage:",
    must: ['width: "100%"', 'maxWidth: "48rem"', 'gap: "2rem"', 'paddingBottom: "2rem"'],
    why: "54ce125 settings page was w-full max-w-3xl gap-8 pb-8",
  },
  {
    file: APP,
    start: "settingsRow:",
    must: ['display: "flex"', 'gap: "1rem"', 'paddingInline: "1rem"', 'paddingBlock: "0.75rem"'],
    why: "54ce125 settings rows were flex items-center gap-4 px-4 py-3",
  },
  {
    file: APP,
    start: "settingsSection:",
    must: ['gap: "0.75rem"'],
    why: "54ce125 settings sections were grid gap-3",
  },
  {
    file: APP,
    start: "settingsIntro:",
    must: ['gap: "0.25rem"', 'paddingInline: "0.25rem"'],
    why: "54ce125 settings intros were grid gap-1 px-1",
  },
  {
    file: APP,
    start: "screenColumn:",
    must: ['height: "100vh"', 'flexDirection: "column"'],
    why: "54ce125 root was flex h-screen flex-col",
  },
  {
    file: APP,
    start: "titleDragBar:",
    must: ['height: "3rem"'],
    why: "54ce125 login drag bar was h-12",
  },
  {
    file: APP,
    start: "loginMain:",
    must: ['paddingInline: "2rem"', 'paddingBlock: "2rem"'],
    why: "54ce125 login main was px-8 py-8",
  },
  {
    file: APP,
    start: "pagePad:",
    must: ['paddingInline: "2rem"', 'paddingBlock: "2rem"'],
    why: "54ce125 setup pages were px-8 py-8",
  },
  {
    file: APP,
    start: "pagePadResponsive:",
    must: ['paddingInline: { default: "1rem", [breakpoints.lg]: "2rem" }', 'paddingBlock: "1.5rem"'],
    why: "54ce125 files/spaces page was px-4 py-6 lg:px-8",
  },
  {
    file: APP,
    start: "headerRow:",
    must: ['gap: "0.375rem"', 'width: "100%"'],
    why: "54ce125 header row was gap-1.5 w-full",
  },
  {
    file: APP,
    start: "trafficLightRow:",
    must: ['height: "3rem"', 'paddingInlineStart: "6rem"', 'paddingInlineEnd: "0.5rem"', 'gap: "0.25rem"'],
    why: "54ce125 traffic-light row was h-12 pl-24 pr-2 gap-1",
  },
  {
    file: APP,
    start: "headerActions:",
    must: ['gap: "0.125rem"'],
    why: "54ce125 header actions were gap-0.5",
  },
  {
    file: APP,
    start: "sidebarGroupTight:",
    must: ['gap: "1px"', 'paddingInline: "0.5rem"', 'paddingTop: "0.375rem"', 'paddingBottom: "1px"'],
    why: "54ce125 settings nav group was gap-px px-2 pt-1.5 pb-px",
  },
  {
    file: APP,
    start: "sidebarGroupPad:",
    must: ['gap: "1px"', 'paddingInline: "0.5rem"', 'paddingBlock: "0.375rem"'],
    why: "54ce125 spaces search group was gap-px px-2 py-1.5",
  },
  {
    file: APP,
    start: "sidebarGroupFill:",
    must: ['gap: "1px"', 'paddingInline: "0.5rem"', "paddingBlock: 0"],
    why: "54ce125 filling sidebar groups were gap-px px-2 py-0",
  },
  {
    file: APP,
    start: "sectionHead:",
    must: ['height: "2.5rem"', 'paddingInlineStart: "0.5rem"', "paddingInlineEnd: 0"],
    why: "54ce125 section heads were h-10 ps-2 pe-0",
  },
  {
    file: APP,
    start: "twoLine:",
    must: ['gap: "0.125rem"', 'flexDirection: "column"'],
    why: "54ce125 two-line sidebar content was flex-col gap-0.5",
  },
  {
    file: APP,
    start: "statusBar:",
    must: ['width: "100%"', 'gap: "0.5rem"'],
    why: "54ce125 status bar was w-full gap-2",
  },
  {
    file: APP,
    start: "authStack:",
    must: ['maxWidth: "24rem"', 'gap: "1.5rem"'],
    why: "54ce125 login stack was max-w-sm gap-6",
  },
  {
    file: APP,
    start: "authStackTight:",
    must: ['maxWidth: "24rem"', 'gap: "1.25rem"'],
    why: "54ce125 code stack was max-w-sm gap-5",
  },
  {
    file: APP,
    start: "setupWidth:",
    must: ['maxWidth: "36rem"'],
    why: "54ce125 setup width was max-w-xl",
  },
  {
    file: APP,
    start: "filesSearch:",
    must: ['width: "13.75rem"'],
    why: "54ce125 files search was w-[220px]",
  },
  {
    file: APP,
    start: "spacesSearch:",
    must: ['width: "15.625rem"'],
    why: "54ce125 spaces search was w-[250px]",
  },
  {
    file: APP,
    start: "filesToolbar:",
    must: ['height: "3rem"', 'paddingInline: "0.5rem"'],
    why: "54ce125 files toolbar was h-12 px-2",
  },
  {
    file: APP,
    start: "spacesToolbar:",
    must: ['height: "3rem"', 'paddingInline: "0.5rem"'],
    why: "54ce125 spaces toolbar was h-12 px-2",
  },
  {
    file: APP,
    start: "gallery:",
    must: ['gridTemplateColumns: "repeat(auto-fill, minmax(7.5rem, 1fr))"', 'gap: "0.75rem"'],
    why: "54ce125 gallery was minmax(7.5rem) gap-3",
  },
  {
    file: APP,
    start: "galleryItem:",
    must: ['gap: "0.5rem"', 'padding: "0.75rem"'],
    why: "54ce125 gallery items were gap-2 p-3",
  },
  {
    file: APP,
    start: "galleryFolder:",
    must: ['width: "3.5rem"', 'height: "3.5rem"'],
    why: "54ce125 gallery folder tile was size-14",
  },
  {
    file: APP,
    start: "emptyPad:",
    must: ['paddingBlock: "3rem"'],
    why: "54ce125 empty states were py-12",
  },
  {
    file: APP,
    start: "menuWidth:",
    must: ['width: "14rem"'],
    why: "54ce125 account/spaces menus were w-56",
  },
  {
    file: APP,
    start: "selectWidth:",
    must: ['width: "9rem"'],
    why: "54ce125 theme select was w-36",
  },
  {
    file: APP,
    start: "footer:",
    must: ['height: "1.5rem"', 'paddingInline: "0.375rem"'],
    why: "54ce125 status footer was h-6 px-1.5",
  },
  {
    file: APP,
    start: "mainHeader:",
    must: ['height: "3rem"', 'paddingInlineEnd: "0.5rem"'],
    why: "54ce125 main header was h-12 pr-2",
  },
  {
    file: APP,
    start: "mainHeaderOpen:",
    must: ['paddingInlineStart: "0.5rem"'],
    why: "54ce125 open header was pl-2",
  },
  {
    file: APP,
    start: "mainHeaderClosed:",
    must: ['paddingInlineStart: "5.625rem"'],
    why: "54ce125 closed header was pl-[5.625rem]",
  },
  {
    file: APP,
    start: "spotlightRoot:",
    must: ['maxWidth: "42rem"', 'borderRadius: radii.xl2'],
    why: "54ce125 spotlight panel was max-w-2xl rounded-2xl",
  },
  {
    file: APP,
    start: "spotlightInputRow:",
    must: ['gap: "0.75rem"', 'paddingInline: "1rem"', 'paddingBlock: "1rem"'],
    why: "54ce125 spotlight input row was gap-3 px-4 py-4",
  },
  {
    file: APP,
    start: "spotlightSearchIcon:",
    must: ['width: "1.375rem"', 'height: "1.375rem"'],
    why: "54ce125 spotlight search icon was size-5.5",
  },
  {
    file: APP,
    start: "spotlightRowIcon:",
    must: ['width: "1.125rem"', 'height: "1.125rem"'],
    why: "54ce125 spotlight row icons were size-4.5",
  },
  {
    file: APP,
    start: "accountTrigger:",
    must: ['paddingBlock: "0.125rem"', 'paddingInlineStart: "0.125rem"', 'paddingInlineEnd: "0.25rem"', 'gap: "0.125rem"'],
    why: "54ce125 account chip was py-0.5 pl-0.5 pr-1 gap-0.5",
  },
  {
    file: SETTINGS_VIEW,
    start: '<Text as="span" sx={app.textGrow}',
    must: ['as="span"'],
    why: "Text defaults to <p>; a paragraph inside the settings row button cannot flex to the chevron",
  },
  {
    file: SETTINGS_VIEW,
    start: '<Card size="flush">',
    must: ['size="flush"'],
    why: "54ce125 settings cards were gap-0 py-0",
  },
  {
    file: APP_HEADER,
    start: '<Avatar size="xs"',
    must: ['size="xs"'],
    why: "54ce125 account trigger avatar was size-5 (1.25rem)",
  },
  {
    file: APP_HEADER,
    start: '<Avatar size="md"',
    must: ['size="md"'],
    why: "54ce125 account menu avatar was size-7 (1.75rem)",
  },
  {
    file: SETTINGS_VIEW,
    start: '<Avatar size="lg">',
    must: ['size="lg"'],
    why: "54ce125 settings account avatar was size-9 (2.25rem)",
  },
  {
    file: SHELL,
    start: '<ResizablePanel',
    must: ['defaultSize="18rem"', 'maxSize="22rem"', 'minSize="16rem"'],
    why: "54ce125 sidebar panel was 16–22rem, default 18rem",
  },
  {
    file: TABLE,
    start: "container:",
    must: ['backgroundColor: "transparent"'],
    why: "54ce125 table chrome was transparent, not a bordered card",
  },
  {
    file: TABLE,
    start: "table:",
    must: ['tableLayout: "auto"', 'fontSize: text.nav'],
    why: "54ce125 forced table-layout auto and 13px type",
  },
  {
    file: TABLE,
    start: "head:",
    must: ['backgroundColor: "transparent"', 'paddingBlock: "0.625rem"'],
    why: "54ce125 table heads were transparent with 10px block padding",
  },
  {
    file: TABLE,
    start: "row:",
    must: [':hover": colors.tintSecondary'],
    why: "54ce125 table rows washed tint-secondary on hover",
  },
  {
    file: TABLE,
    start: "cell:",
    must: ['paddingBlock: "0.75rem"'],
    why: "54ce125 table cells were padding-block 0.75rem before desktop overrides",
  },
  {
    file: INPUT,
    start: 'default: { height: "var(--control-height)" }',
    must: ['height: "var(--control-height)"'],
    why: "default inputs now match adjacent buttons and selects",
  },
  {
    file: AVATAR,
    start: "root:",
    must: ["colors.primary"],
    why: "avatar root is accent primary so initials-only avatars are brand, not page",
  },
  {
    file: APP,
    start: "accountAvatar:",
    must: ["colors.borderSecondary"],
    why: "header avatar keeps a border-secondary ring; fill comes from the DS primary",
  },
  {
    file: AVATAR,
    start: 'xs: { width: "1.25rem"',
    must: ['width: "1.25rem"', 'height: "1.25rem"'],
    why: "54ce125 size-5 avatar",
  },
  {
    file: AVATAR,
    start: 'md: { width: "1.75rem"',
    must: ['width: "1.75rem"', 'height: "1.75rem"'],
    why: "54ce125 size-7 avatar",
  },
  {
    file: AVATAR,
    start: 'lg: { width: "2.25rem"',
    must: ['width: "2.25rem"', 'height: "2.25rem"'],
    why: "54ce125 size-9 avatar",
  },
  {
    file: EMPTY,
    start: "root:",
    must: ['gap: "1rem"', 'padding: "1.5rem"', 'width: "100%"'],
    why: "54ce125 empty root was gap-4 p-6 w-full",
  },
  {
    file: EMPTY,
    start: "mediaIcon:",
    must: ['width: "2rem"', 'height: "2rem"'],
    why: "54ce125 empty media icon was size-8",
  },
  {
    file: TABS,
    start: "triggerSegmented:",
    must: ['height: "var(--control-height)"', 'paddingInline: "0.75rem"', 'paddingBlock: "0.25rem"'],
    why: "segmented tabs share the height of adjacent default controls",
  },
  {
    file: TABS,
    start: "listSegmented:",
    must: ["gap: 1"],
    why: "54ce125 segmented tab lists were gap-px",
  },
  {
    file: COMMAND,
    start: "dialogContent:",
    must: ['maxWidth: "42rem"', 'transitionDuration: "100ms"'],
    why: "54ce125 command dialog was max-w-2xl duration-100",
  },
  {
    file: COMMAND,
    start: "dialogOverlay:",
    must: ["motion.fastest"],
    why: "54ce125 command overlay was duration-fastest (50ms), not 100ms",
  },
  {
    file: POPOVER,
    start: "content:",
    must: ["opacity: 1", 'transitionDuration: "0ms"', 'padding: "0.25rem"'],
    why: "54ce125 popovers were opacity-100 with no enter motion",
  },
  {
    file: POPOVER,
    start: 'default: { width: "18rem" }',
    must: ['width: "18rem"'],
    why: "54ce125 popover default was w-72",
  },
  {
    file: DROPDOWN,
    start: "content:",
    must: ['minWidth: "11rem"', "opacity: 1", 'transitionDuration: "0ms"'],
    why: "54ce125 dropdowns were min-w-44 opacity-100 with no enter motion",
  },
  {
    file: DIALOG,
    start: "content:",
    must: ['maxWidth: "480px"', 'borderRadius: radii.xl'],
    why: "54ce125 dialogs were max-w-[480px] rounded-xl",
  },
  {
    file: BUTTON,
    start: 'default: { height: "var(--control-height)"',
    must: ['height: "var(--control-height)"', 'paddingInline: "0.625rem"', "fontSize: text.nav"],
    why: "54ce125 default buttons were h-(--control-height) px-2.5 text-nav",
  },
  {
    file: BUTTON,
    start: '"icon-xs":',
    must: ['width: "var(--control-height)"', 'height: "var(--control-height)"'],
    why: "54ce125 icon-xs was size-(--control-height)",
  },
  {
    file: HEADING,
    start: "sizeSmall:",
    must: ["fontSize: text.sm", 'lineHeight: "1.5rem"'],
    why: "54ce125 heading small was text-base leading-6; text-base aliased to 14px",
  },
  {
    file: TEXT,
    start: "sizeMd:",
    must: ["fontSize: textTokens.sm"],
    why: "54ce125 Text md used text-base, which aliased to 14px",
  },
  {
    file: SCREEN,
    start: "pageNarrow:",
    must: ['maxWidth: "56rem"'],
    why: "54ce125 ScreenPage narrow was max-width 56rem",
  },
];

for (const req of CONTRACTS) {
  requireBlock(req.file, req.start, req.must, req.why);
}

forbidBlock(
  TABLE,
  "container:",
  ['borderWidth: 1', "colors.bgElevated", "radii.md"],
  "54ce125 table container had no border, radius, or elevated fill",
);
forbidBlock(
  POPOVER,
  "content:",
  ["popupAnimation", "contentHidden"],
  "54ce125 popovers did not slide or scale in",
);
forbidBlock(
  DROPDOWN,
  "content:",
  ["popupAnimation", "contentHidden"],
  "54ce125 dropdowns did not slide or scale in",
);
forbidBlock(
  APP,
  "accountAvatar:",
  ["colors.background", "colors.bgWash"],
  "header avatar fill was page/wash, not the DS primary",
);

if (problems.length === 0) {
  console.log(`check-layout-parity: OK (${CONTRACTS.length} contracts vs ${BASELINE})`);
  process.exit(0);
}

for (const p of problems) {
  console.error(`  ${p.file}: ${p.detail}`);
}
console.error(`\ncheck-layout-parity: ${problems.length} violation(s)`);
process.exit(1);
