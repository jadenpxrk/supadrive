import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { breakpoints, colors, fonts, radii, text, weights } from "../../styles/tokens.stylex";

type Sx = { sx?: SxProp };

type ScreenPageProps = React.ComponentProps<"section"> &
  Sx & {
    width?: "default" | "wide" | "narrow";
  };

type ScreenHeaderProps = Omit<React.ComponentProps<"header">, "title"> &
  Sx & {
    eyebrow?: React.ReactNode;
    title: React.ReactNode;
    description?: React.ReactNode;
    aside?: React.ReactNode;
  };

type ScreenPanelProps = Omit<React.HTMLAttributes<HTMLElement>, "title"> &
  Sx & {
    as?: "section" | "aside" | "form";
    title?: React.ReactNode;
    description?: React.ReactNode;
    actions?: React.ReactNode;
    spacing?: "compact" | "default" | "loose";
  };

type ScreenStateProps = Omit<React.ComponentProps<"div">, "title"> &
  Sx & {
    icon?: React.ReactNode;
    title: React.ReactNode;
    description?: React.ReactNode;
  };

type ScreenStatProps = React.ComponentProps<"div"> &
  Sx & {
    label: React.ReactNode;
    value: React.ReactNode;
    detail?: React.ReactNode;
    tone?: "good" | "warn" | "bad" | undefined;
  };

type ScreenStatButtonProps = Omit<React.ComponentProps<"button">, "value"> &
  Sx & {
    label: React.ReactNode;
    value: React.ReactNode;
    active?: boolean;
  };

type MessageBubbleProps = Omit<React.HTMLAttributes<HTMLElement>, "title"> &
  Sx & {
    as?: "article" | "div";
    align?: "start" | "end";
    tone?: "default" | "success";
  };

type ActionStatusProps = React.ComponentProps<"span"> &
  Sx & {
    tone?: "success" | "danger" | "warning" | "info" | "muted" | undefined;
  };

type TextLinkProps = React.ComponentProps<"a"> &
  Sx & {
    as?: React.ElementType;
    to?: string;
  };

type ScreenColumnsProps = React.ComponentProps<"div"> & Sx;

type ScreenGridProps = React.ComponentProps<"div"> &
  Sx & {
    columns?: 2 | 3 | 4;
    density?: "balanced" | "compact" | "staged" | "early" | "wide";
  };

type DividedGroupProps = React.ComponentProps<"div"> &
  Sx & {
    spacing?: "default" | "relaxed" | "loose";
  };

type GroupLabelProps = React.ComponentProps<"span"> & Sx;

type LabelTextProps = React.HTMLAttributes<HTMLElement> &
  Sx & {
    as?: "span" | "strong" | "p" | "div" | "summary";
  };

type SectionEyebrowProps = React.ComponentProps<"p"> & Sx;

type SectionTitleProps = React.HTMLAttributes<HTMLElement> &
  Sx & {
    as?: "strong" | "h2" | "h3" | "span";
  };

type FieldRowProps = React.ComponentProps<"div"> & Sx;

type FieldLabelProps = Omit<React.ComponentProps<"label">, "htmlFor"> &
  Sx & {
    htmlFor: string;
  };

type FieldDisclosureProps = React.ComponentProps<"details"> &
  Sx & {
    surface?: "default" | "panel";
  };

type FieldDisclosureSummaryProps = React.ComponentProps<"summary"> & Sx;

type ButtonRowProps = React.ComponentProps<"div"> &
  Sx & {
    align?: "start" | "end";
  };

type SplitRowProps = React.ComponentProps<"div"> &
  Sx & {
    align?: "start" | "center";
  };

type IconSquareProps = React.ComponentProps<"span"> & Sx;

type ListProps = React.ComponentProps<"div"> & Sx;

type DetailListProps = React.ComponentProps<"dl"> & Sx;

type DetailFieldProps = React.ComponentProps<"div"> &
  Sx & {
    label: React.ReactNode;
    value?: React.ReactNode;
  };

type ListRowProps = React.ComponentProps<"div"> &
  Sx & {
    active?: boolean;
    complete?: boolean;
    inline?: boolean;
    layout?: "default" | "split";
    surface?: "plain" | "boxed" | "muted" | "background";
  };

type ListButtonProps = React.ComponentProps<"button"> &
  Sx & {
    active?: boolean;
    as?: React.ElementType;
    to?: string;
  };

type ListTitleProps = React.ComponentProps<"strong"> & Sx;

type ListMetaProps = React.HTMLAttributes<HTMLElement> &
  Sx & {
    as?: "small" | "span";
  };

type ListDescriptionProps = React.HTMLAttributes<HTMLElement> &
  Sx & {
    as?: "span" | "small";
  };

type ListSnippetProps = React.ComponentProps<"p"> &
  Sx & {
    lines?: 2 | 3;
  };

type CodeBlockProps = React.ComponentProps<"pre"> & Sx;

type ChipRowProps = React.ComponentProps<"div"> & Sx;

type ChipProps = React.ComponentProps<"span"> & Sx;

type CalloutProps = React.ComponentProps<"div"> &
  Sx & {
    tone?: "default" | "success" | "warning" | "danger";
    layout?: "default" | "split";
  };

const cols = (n: number) => `repeat(${n}, minmax(0, 1fr))`;

const styles = stylex.create({
  page: {
    marginInline: "auto",
    display: "grid",
    width: "100%",
    gap: "1.5rem",
    paddingBottom: "2.5rem",
  },
  pageNarrow: { maxWidth: "56rem" },
  pageDefault: { maxWidth: "72rem" },
  pageWide: { maxWidth: "80rem" },

  columns: {
    display: "grid",
    alignItems: "flex-start",
    gap: "0.875rem",
    gridTemplateColumns: { default: null, [breakpoints.lg]: cols(2) },
  },

  grid: { display: "grid", gap: "0.75rem" },
  grid2: { gridTemplateColumns: { default: null, [breakpoints.md]: cols(2) } },
  grid3Balanced: { gridTemplateColumns: { default: null, [breakpoints.md]: cols(3) } },
  grid3Staged: {
    gridTemplateColumns: { default: null, [breakpoints.md]: cols(2), [breakpoints.xl]: cols(3) },
  },
  grid3Early: {
    gridTemplateColumns: { default: null, [breakpoints.sm]: cols(2), [breakpoints.lg]: cols(3) },
  },
  grid3Wide: { gridTemplateColumns: { default: null, [breakpoints.lg]: cols(3) } },
  grid4Balanced: {
    gridTemplateColumns: { default: null, [breakpoints.md]: cols(2), [breakpoints.xl]: cols(4) },
  },
  grid4Compact: { gridTemplateColumns: { default: null, [breakpoints.md]: cols(4) } },

  dividedGroup: {
    display: "grid",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderColor: colors.borderSubtle,
  },
  dividedDefault: { gap: "0.5rem", paddingTop: "0.75rem" },
  dividedRelaxed: { gap: "0.625rem", paddingTop: "0.75rem" },
  dividedLoose: { gap: "0.75rem", paddingTop: "1.25rem" },

  groupLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
  },
  labelText: {
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
  },
  sectionEyebrow: {
    margin: 0,
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
  },
  sectionTitle: { margin: 0, fontSize: text.md, lineHeight: 1.375, fontWeight: weights.medium },

  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "1.75rem",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderColor: colors.borderSubtle,
    paddingBottom: "1.25rem",
  },
  minWidth0: { minWidth: 0 },
  eyebrowSpacing: { marginBottom: "0.5rem" },
  headerTitle: {
    margin: 0,
    textWrap: "balance",
    fontSize: text.xl2,
    lineHeight: 1.25,
    fontWeight: weights.medium,
  },
  headerDescription: {
    marginTop: "0.5rem",
    maxWidth: "42rem",
    fontSize: text.sm,
    lineHeight: 1.625,
    color: colors.mutedForeground,
  },
  shrink0: { flexShrink: 0 },

  fieldRow: { display: "grid", minWidth: 0, gap: "0.375rem" },
  fieldLabel: { fontSize: text.sm, lineHeight: text.smLineHeight, fontWeight: weights.medium },
  disclosure: { display: "grid", minWidth: 0, gap: "0.375rem" },
  disclosurePanel: {
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.background,
    padding: "1rem",
  },
  disclosureSummary: { cursor: "pointer", fontSize: text.md, lineHeight: 1.375, fontWeight: weights.medium },

  buttonRow: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.625rem" },
  buttonRowEnd: { justifyContent: "flex-end" },
  splitRow: {
    display: "grid",
    minWidth: 0,
    gap: "0.75rem",
    justifyContent: { default: null, [breakpoints.sm]: "space-between" },
  },
  splitRowStart: { alignItems: { default: null, [breakpoints.sm]: "flex-start" } },
  splitRowCenter: { alignItems: { default: null, [breakpoints.sm]: "center" } },

  iconSquare: {
    display: "inline-flex",
    width: "2.25rem",
    height: "2.25rem",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    backgroundColor: colors.secondary,
    color: colors.secondaryForeground,
  },

  panel: {
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.background,
  },
  panelHeader: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "1rem",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderColor: colors.borderSubtle,
    paddingInline: "1rem",
    paddingBlock: "0.875rem",
  },
  panelDescription: {
    marginTop: "0.25rem",
    fontSize: text.sm,
    lineHeight: 1.625,
    color: colors.mutedForeground,
  },
  panelActions: { display: "flex", flexShrink: 0, flexWrap: "wrap", alignItems: "center", gap: "0.5rem" },
  panelBody: { display: "grid" },
  panelBodyCompact: { gap: "0.75rem", padding: "0.75rem" },
  panelBodyDefault: { gap: "0.875rem", padding: "1rem" },
  panelBodyLoose: { gap: "1rem", padding: "1rem" },

  callout: {
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.muted,
    padding: "0.75rem",
    color: colors.foreground,
  },
  calloutDefault: { display: "grid", gap: "0.625rem" },
  calloutSplit: {
    display: "flex",
    flexDirection: "column",
    gap: "0.75rem",
    justifyContent: { default: null, [breakpoints.sm]: "space-between" },
  },
  calloutSuccess: {
    borderColor: `color-mix(in srgb, ${colors.success} 30%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors.success} 10%, transparent)`,
  },
  calloutWarning: {
    borderColor: `color-mix(in srgb, ${colors.warning} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
  },
  calloutDanger: {
    borderColor: `color-mix(in srgb, ${colors.destructive} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors.destructive} 10%, transparent)`,
  },

  state: {
    display: "grid",
    gap: "0.5rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.muted,
    padding: "1rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  stateIcon: {
    display: "inline-flex",
    width: "1.25rem",
    height: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
    color: colors.mutedForeground,
  },
  medium: { fontWeight: weights.medium },
  muted: { color: colors.mutedForeground },

  list: { display: "grid", gap: "0.625rem" },
  detailList: { display: "grid", gap: "0.5rem", fontSize: text.sm, lineHeight: text.smLineHeight },
  detailField: {
    display: "grid",
    minWidth: 0,
    gap: { default: "0.25rem", [breakpoints.sm]: "0.75rem" },
    borderRadius: radii.lg,
    backgroundColor: colors.muted,
    paddingInline: "0.5rem",
    paddingBlock: "0.375rem",
  },
  detailTerm: {
    minWidth: 0,
    overflowWrap: "break-word",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
  },
  detailValue: {
    minWidth: 0,
    overflowWrap: "break-word",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.foreground,
    gridColumn: { default: null, [breakpoints.sm]: "span 2 / span 2" },
  },

  rowInline: { display: "flex", minWidth: 0, alignItems: "flex-start", gap: "0.75rem" },
  rowStacked: { display: "grid", minWidth: 0, gap: "0.375rem" },
  rowBoxed: {
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.background,
    padding: "0.625rem",
  },
  rowMuted: { borderRadius: radii.xl, backgroundColor: colors.muted, padding: "0.75rem" },
  rowBackground: { borderRadius: radii.xl, backgroundColor: colors.background, padding: "0.625rem" },
  rowSplitStacked: { gap: { default: null, [breakpoints.sm]: "1rem" } },
  rowSplitInline: { justifyContent: { default: null, [breakpoints.sm]: "space-between" } },
  rowActive: {
    borderColor: colors.ring,
    backgroundColor: colors.primaryAccent,
    outlineWidth: 1,
    outlineStyle: "solid",
    outlineColor: colors.primaryAccent,
  },
  rowComplete: { backgroundColor: colors.primaryAccent },

  listButton: {
    display: "grid",
    width: "100%",
    gap: "0.375rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: { default: colors.background, ":hover": colors.accent },
    padding: "0.625rem",
    textAlign: "left",
  },
  listRowHeader: {
    display: "flex",
    minWidth: 0,
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.625rem",
  },
  listMeta: { fontSize: text.nav, lineHeight: text.navLineHeight, color: colors.mutedForeground },
  listTitle: {
    overflowWrap: "break-word",
    fontSize: text.sm,
    lineHeight: 1.375,
    fontWeight: weights.medium,
  },
  listDescription: {
    overflowWrap: "break-word",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
  },
  snippet: {
    margin: 0,
    overflow: "hidden",
    fontSize: text.sm,
    lineHeight: 1.625,
    color: colors.foreground,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
  },
  snippet2: { WebkitLineClamp: 2 },
  snippet3: { WebkitLineClamp: 3 },

  codeBlock: {
    maxHeight: "24rem",
    overflow: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.muted,
    padding: "0.75rem",
    fontFamily: fonts.mono,
    fontSize: text.sm,
    lineHeight: 1.625,
    color: colors.mutedForeground,
  },

  chipRow: { display: "flex", minWidth: 0, flexWrap: "wrap", alignItems: "center", gap: "0.375rem" },
  chip: {
    display: "inline-flex",
    maxWidth: "100%",
    alignItems: "center",
    overflowWrap: "break-word",
    borderRadius: radii.lg,
    backgroundColor: colors.secondary,
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.secondaryForeground,
  },
  mutedText: { margin: 0, fontSize: text.sm, lineHeight: 1.625, color: colors.mutedForeground },
  errorText: { margin: 0, fontSize: text.sm, lineHeight: 1.625, color: colors.destructive },

  stat: {
    display: "grid",
    minWidth: 0,
    gap: "0.25rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: colors.background,
    padding: "0.75rem",
  },
  statGood: { borderColor: `color-mix(in srgb, ${colors.success} 40%, transparent)` },
  statWarn: { borderColor: `color-mix(in srgb, ${colors.warning} 40%, transparent)` },
  statBad: { borderColor: `color-mix(in srgb, ${colors.destructive} 40%, transparent)` },
  statWrap: { minWidth: 0, overflowWrap: "break-word" },
  statValue: {
    minWidth: 0,
    overflowWrap: "break-word",
    fontSize: text.md,
    lineHeight: text.mdLineHeight,
    fontWeight: weights.medium,
  },
  statButton: {
    display: "grid",
    minWidth: 0,
    gap: "0.25rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    backgroundColor: { default: colors.background, ":hover": colors.accent },
    padding: "0.75rem",
    textAlign: "left",
  },
  statButtonValue: {
    fontSize: text.xl2,
    lineHeight: 1.25,
    fontWeight: weights.medium,
    fontVariantNumeric: "tabular-nums",
  },

  bubble: {
    display: "grid",
    gap: "0.5rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    padding: "0.75rem",
  },
  bubbleStart: { marginInlineEnd: "2rem" },
  bubbleEnd: { marginInlineStart: "3rem" },
  bubbleDefault: { borderColor: colors.borderSubtle, backgroundColor: colors.background },
  bubbleSuccess: {
    borderColor: `color-mix(in srgb, ${colors.success} 30%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${colors.success} 10%, transparent)`,
  },

  actionStatus: {
    display: "inline-flex",
    width: "fit-content",
    alignItems: "center",
    gap: "0.375rem",
    borderRadius: radii.lg,
    backgroundColor: colors.secondary,
    paddingInline: "0.625rem",
    paddingBlock: "0.25rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.secondaryForeground,
  },
  statusSuccess: {
    backgroundColor: `color-mix(in srgb, ${colors.success} 10%, transparent)`,
    color: colors.successForeground,
  },
  statusDanger: {
    backgroundColor: `color-mix(in srgb, ${colors.destructive} 10%, transparent)`,
    color: colors.destructiveForeground,
  },
  statusWarning: {
    backgroundColor: `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
    color: colors.warningForeground,
  },
  statusInfo: {
    backgroundColor: `color-mix(in srgb, ${colors.info} 10%, transparent)`,
    color: colors.infoForeground,
  },
  statusMuted: { backgroundColor: colors.muted, color: colors.mutedForeground },

  textLink: {
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    color: colors.primary,
    textUnderlineOffset: "1rem",
    textDecorationLine: { default: null, ":hover": "underline" },
  },
});

const pageWidths = {
  narrow: styles.pageNarrow,
  default: styles.pageDefault,
  wide: styles.pageWide,
} as const;

const dividedSpacings = {
  default: styles.dividedDefault,
  relaxed: styles.dividedRelaxed,
  loose: styles.dividedLoose,
} as const;

const panelSpacings = {
  compact: styles.panelBodyCompact,
  default: styles.panelBodyDefault,
  loose: styles.panelBodyLoose,
} as const;

function gridStyle(columns: 2 | 3 | 4, density: ScreenGridProps["density"]) {
  if (columns === 2) return styles.grid2;
  if (columns === 3) {
    if (density === "staged") return styles.grid3Staged;
    if (density === "early") return styles.grid3Early;
    if (density === "wide") return styles.grid3Wide;
    return styles.grid3Balanced;
  }
  return density === "compact" ? styles.grid4Compact : styles.grid4Balanced;
}

export function ScreenPage({ width = "default", className, sx: sxProp, style, ...props }: ScreenPageProps) {
  return <section {...props} {...sx([styles.page, pageWidths[width], sxProp], className, style)} />;
}

export function ScreenColumns({ className, sx: sxProp, style, ...props }: ScreenColumnsProps) {
  return <div {...props} {...sx([styles.columns, sxProp], className, style)} />;
}

export function ScreenGrid({
  columns = 2,
  density = "balanced",
  className,
  sx: sxProp,
  style,
  ...props
}: ScreenGridProps) {
  return <div {...props} {...sx([styles.grid, gridStyle(columns, density), sxProp], className, style)} />;
}

export function DividedGroup({
  spacing = "default",
  className,
  sx: sxProp,
  style,
  ...props
}: DividedGroupProps) {
  return (
    <div {...props} {...sx([styles.dividedGroup, dividedSpacings[spacing], sxProp], className, style)} />
  );
}

export function GroupLabel({ className, sx: sxProp, style, ...props }: GroupLabelProps) {
  return <span {...props} {...sx([styles.groupLabel, sxProp], className, style)} />;
}

export function LabelText({ as = "span", className, sx: sxProp, style, ...props }: LabelTextProps) {
  return React.createElement(as, {
    ...props,
    ...sx([styles.labelText, sxProp], className, style),
  });
}

export function SectionEyebrow({ className, sx: sxProp, style, ...props }: SectionEyebrowProps) {
  return <p {...props} {...sx([styles.sectionEyebrow, sxProp], className, style)} />;
}

export function SectionTitle({ as = "strong", className, sx: sxProp, style, ...props }: SectionTitleProps) {
  return React.createElement(as, {
    ...props,
    ...sx([styles.sectionTitle, sxProp], className, style),
  });
}

export function ScreenHeader({
  eyebrow,
  title,
  description,
  aside,
  className,
  sx: sxProp,
  style,
  ...props
}: ScreenHeaderProps) {
  return (
    <header {...props} {...sx([styles.header, sxProp], className, style)}>
      <div {...sx(styles.minWidth0)}>
        {eyebrow ? (
          <LabelText as="p" sx={styles.eyebrowSpacing}>
            {eyebrow}
          </LabelText>
        ) : null}
        <h1 {...sx(styles.headerTitle)}>{title}</h1>
        {description ? <p {...sx(styles.headerDescription)}>{description}</p> : null}
      </div>
      {aside ? <div {...sx(styles.shrink0)}>{aside}</div> : null}
    </header>
  );
}

export function FieldRow({ className, sx: sxProp, style, ...props }: FieldRowProps) {
  return <div {...props} {...sx([styles.fieldRow, sxProp], className, style)} />;
}

export function FieldLabel({ className, htmlFor, sx: sxProp, style, ...props }: FieldLabelProps) {
  return <label htmlFor={htmlFor} {...props} {...sx([styles.fieldLabel, sxProp], className, style)} />;
}

export function FieldDisclosure({
  surface = "default",
  className,
  sx: sxProp,
  style,
  ...props
}: FieldDisclosureProps) {
  return (
    <details
      {...props}
      {...sx([styles.disclosure, surface === "panel" && styles.disclosurePanel, sxProp], className, style)}
    />
  );
}

export function FieldDisclosureSummary({
  className,
  sx: sxProp,
  style,
  ...props
}: FieldDisclosureSummaryProps) {
  return <summary {...props} {...sx([styles.disclosureSummary, sxProp], className, style)} />;
}

export function ButtonRow({ align = "start", className, sx: sxProp, style, ...props }: ButtonRowProps) {
  return (
    <div
      {...props}
      {...sx([styles.buttonRow, align === "end" && styles.buttonRowEnd, sxProp], className, style)}
    />
  );
}

export function SplitRow({ align = "start", className, sx: sxProp, style, ...props }: SplitRowProps) {
  return (
    <div
      {...props}
      {...sx([
          styles.splitRow,
          align === "center" ? styles.splitRowCenter : styles.splitRowStart,
          sxProp,
        ], className, style)}
    />
  );
}

export function IconSquare({ className, sx: sxProp, style, ...props }: IconSquareProps) {
  return <span {...props} {...sx([styles.iconSquare, sxProp], className, style)} />;
}

export function ScreenPanel({
  as = "section",
  title,
  description,
  actions,
  spacing = "default",
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: ScreenPanelProps) {
  const hasHeader = title || description || actions;
  const Root = as;
  return (
    <Root {...props} {...sx([styles.panel, sxProp], className, style)}>
      {hasHeader ? (
        <div {...sx(styles.panelHeader)}>
          <div {...sx(styles.minWidth0)}>
            {title ? <SectionTitle as="h2">{title}</SectionTitle> : null}
            {description ? <p {...sx(styles.panelDescription)}>{description}</p> : null}
          </div>
          {actions ? <div {...sx(styles.panelActions)}>{actions}</div> : null}
        </div>
      ) : null}
      <div {...sx([styles.panelBody, panelSpacings[spacing]])}>{children}</div>
    </Root>
  );
}

export function Callout({
  tone = "default",
  layout = "default",
  className,
  sx: sxProp,
  style,
  ...props
}: CalloutProps) {
  return (
    <div
      {...props}
      {...sx([
          styles.callout,
          layout === "split" ? styles.calloutSplit : styles.calloutDefault,
          tone === "success" && styles.calloutSuccess,
          tone === "warning" && styles.calloutWarning,
          tone === "danger" && styles.calloutDanger,
          sxProp,
        ], className, style)}
    />
  );
}

export function ScreenState({
  icon,
  title,
  description,
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: ScreenStateProps) {
  return (
    <div {...props} {...sx([styles.state, sxProp], className, style)}>
      {icon ? <span {...sx(styles.stateIcon)}>{icon}</span> : null}
      <strong {...sx(styles.medium)}>{title}</strong>
      {description ? <span {...sx(styles.muted)}>{description}</span> : null}
      {children}
    </div>
  );
}

export function List({ className, sx: sxProp, style, ...props }: ListProps) {
  return <div {...props} {...sx([styles.list, sxProp], className, style)} />;
}

export function DetailList({ className, sx: sxProp, style, ...props }: DetailListProps) {
  return <dl {...props} {...sx([styles.detailList, sxProp], className, style)} />;
}

export function DetailField({
  label,
  value,
  children,
  className,
  sx: sxProp,
  style,
  ...props
}: DetailFieldProps) {
  return (
    <div {...props} {...sx([styles.detailField, sxProp], className, style)}>
      <dt {...sx(styles.detailTerm)}>{label}</dt>
      <dd {...sx(styles.detailValue)}>{children ?? value}</dd>
    </div>
  );
}

export function ListRow({
  active,
  complete,
  inline,
  layout = "default",
  surface,
  className,
  sx: sxProp,
  style,
  ...props
}: ListRowProps) {
  const boxed = surface ? surface === "boxed" : !inline;
  return (
    <div
      {...props}
      {...sx([
          inline ? styles.rowInline : styles.rowStacked,
          boxed && styles.rowBoxed,
          surface === "muted" && styles.rowMuted,
          surface === "background" && styles.rowBackground,
          !inline && layout === "split" && styles.rowSplitStacked,
          inline && layout === "split" && styles.rowSplitInline,
          active && styles.rowActive,
          complete && styles.rowComplete,
          sxProp,
        ], className, style)}
    />
  );
}

export function ListButton({
  active,
  as = "button",
  className,
  sx: sxProp,
  style,
  ...props
}: ListButtonProps) {
  const Root = as;
  return (
    <Root
      {...props}
      {...sx([styles.listButton, active && styles.rowActive, sxProp], className, style)}
    />
  );
}

export function ListRowHeader({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<"span"> & Sx) {
  return <span {...props} {...sx([styles.listRowHeader, sxProp], className, style)} />;
}

export function ListMeta({ as = "small", className, sx: sxProp, style, ...props }: ListMetaProps) {
  return React.createElement(as, {
    ...props,
    ...sx([styles.listMeta, sxProp], className, style),
  });
}

export function ListTitle({ className, sx: sxProp, style, ...props }: ListTitleProps) {
  return <strong {...props} {...sx([styles.listTitle, sxProp], className, style)} />;
}

export function ListDescription({
  as = "span",
  className,
  sx: sxProp,
  style,
  ...props
}: ListDescriptionProps) {
  return React.createElement(as, {
    ...props,
    ...sx([styles.listDescription, sxProp], className, style),
  });
}

export function ListSnippet({ lines = 3, className, sx: sxProp, style, ...props }: ListSnippetProps) {
  return (
    <p
      {...props}
      {...sx([styles.snippet, lines === 2 ? styles.snippet2 : styles.snippet3, sxProp], className, style)}
    />
  );
}

export function CodeBlock({ className, sx: sxProp, style, ...props }: CodeBlockProps) {
  return <pre {...props} {...sx([styles.codeBlock, sxProp], className, style)} />;
}

export function ChipRow({ className, sx: sxProp, style, ...props }: ChipRowProps) {
  return <div {...props} {...sx([styles.chipRow, sxProp], className, style)} />;
}

export function Chip({ className, sx: sxProp, style, ...props }: ChipProps) {
  return <span {...props} {...sx([styles.chip, sxProp], className, style)} />;
}

export function MutedText({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<"p"> & Sx) {
  return <p {...props} {...sx([styles.mutedText, sxProp], className, style)} />;
}

export function ErrorText({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<"p"> & Sx) {
  return <p {...props} {...sx([styles.errorText, sxProp], className, style)} />;
}

export function ScreenStat({
  label,
  value,
  detail,
  tone,
  className,
  sx: sxProp,
  style,
  ...props
}: ScreenStatProps) {
  return (
    <div
      {...props}
      {...sx([
          styles.stat,
          tone === "good" && styles.statGood,
          tone === "warn" && styles.statWarn,
          tone === "bad" && styles.statBad,
          sxProp,
        ], className, style)}
    >
      <ListMeta as="span" sx={styles.statWrap}>
        {label}
      </ListMeta>
      <strong {...sx(styles.statValue)}>{value}</strong>
      {detail ? (
        <ListMeta as="span" sx={styles.statWrap}>
          {detail}
        </ListMeta>
      ) : null}
    </div>
  );
}

export function ScreenStatButton({
  label,
  value,
  active,
  className,
  sx: sxProp,
  style,
  ...props
}: ScreenStatButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...props}
      {...sx([styles.statButton, active && styles.rowActive, sxProp], className, style)}
    >
      <LabelText>{label}</LabelText>
      <strong {...sx(styles.statButtonValue)}>{value}</strong>
    </button>
  );
}

export function MessageBubble({
  as = "article",
  align = "start",
  tone = "default",
  className,
  sx: sxProp,
  style,
  ...props
}: MessageBubbleProps) {
  const Root = as;
  return (
    <Root
      {...props}
      {...sx([
          styles.bubble,
          align === "start" ? styles.bubbleStart : styles.bubbleEnd,
          tone === "success" ? styles.bubbleSuccess : styles.bubbleDefault,
          sxProp,
        ], className, style)}
    />
  );
}

export function ActionStatus({ tone, className, sx: sxProp, style, ...props }: ActionStatusProps) {
  return (
    <span
      {...props}
      {...sx([
          styles.actionStatus,
          tone === "success" && styles.statusSuccess,
          tone === "danger" && styles.statusDanger,
          tone === "warning" && styles.statusWarning,
          tone === "info" && styles.statusInfo,
          tone === "muted" && styles.statusMuted,
          sxProp,
        ], className, style)}
    />
  );
}

export function TextLink({ as = "a", className, sx: sxProp, style, ...props }: TextLinkProps) {
  const Root = as;
  return <Root {...props} {...sx([styles.textLink, sxProp], className, style)} />;
}
