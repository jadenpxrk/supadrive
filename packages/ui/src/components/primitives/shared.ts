import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { SxInput } from "../../lib/stylex";
import { a11y } from "../../styles/common.stylex";
import { breakpoints, colors, radii } from "../../styles/tokens.stylex";

export type Space =
  | "none"
  | "small-500"
  | "small-400"
  | "small-300"
  | "small-200"
  | "small-100"
  | "small"
  | "base"
  | "large"
  | "large-100"
  | "large-200"
  | "large-300"
  | "large-400"
  | "large-500";

export type Responsive<T> = T | { sm?: T; md?: T; lg?: T; xl?: T };
export type SpacePair = Space | `${Space} ${Space}`;
export type ResponsiveSpacePair = Responsive<SpacePair>;
export type Background = "subdued" | "base" | "strong" | "transparent";
export type BorderWidth = "" | "base" | "small" | "small-100" | "large" | "large-100" | "none";
export type BorderStyle = "" | "base" | "dashed" | "none";
export type BorderColor = "" | "subdued" | "base" | "strong";
export type BorderRadius = "none" | "small" | "base" | "large";
export type AccessibilityVisibility = "visible" | "hidden" | "exclusive";
export type AccessibilityRole =
  | "generic"
  | "status"
  | "main"
  | "header"
  | "footer"
  | "section"
  | "region"
  | "aside"
  | "navigation"
  | "ordered-list"
  | "list-item"
  | "list-item-separator"
  | "unordered-list"
  | "separator"
  | "alert"
  | "presentation"
  | "none";

export type BoxStyleFields = {
  background?: Background;
  borderWidth?: BorderWidth;
  borderStyle?: BorderStyle;
  borderColor?: BorderColor;
  borderRadius?: BorderRadius;
  border?: "none" | "base" | "subdued" | "strong";
  padding?: ResponsiveSpacePair;
  paddingBlock?: "" | ResponsiveSpacePair;
  paddingBlockStart?: "" | Space;
  paddingBlockEnd?: "" | Space;
  paddingInline?: "" | ResponsiveSpacePair;
  paddingInlineStart?: "" | Space;
  paddingInlineEnd?: "" | Space;
  display?: "auto" | "none";
  blockSize?: "auto" | "0";
  minBlockSize?: "0";
  maxBlockSize?: "none" | "0";
  inlineSize?: "auto" | "0";
  minInlineSize?: "0";
  maxInlineSize?: "none" | "0";
  overflow?: "visible" | "hidden";
  accessibilityVisibility?: AccessibilityVisibility;
  accessibilityLabel?: string;
  accessibilityRole?: AccessibilityRole;
};

export type PrimitiveProps = {
  children?: React.ReactNode;
};

/**
 * StyleX dynamic styles pass the resolved value through a CSS custom
 * property, so every combination works without enumerating classes up front.
 */
export const spaceValue = {
  none: "0rem",
  "small-500": "0.125rem",
  "small-400": "0.25rem",
  "small-300": "0.375rem",
  "small-200": "0.5rem",
  "small-100": "0.625rem",
  small: "0.75rem",
  base: "1rem",
  large: "1.25rem",
  "large-100": "1.5rem",
  "large-200": "1.75rem",
  "large-300": "2rem",
  "large-400": "2.5rem",
  "large-500": "3rem",
} satisfies Record<Space, string>;

const dynamic = stylex.create({
  padding: (base: string | null, sm: string | null, md: string | null, lg: string | null, xl: string | null) => ({
    padding: {
      default: base,
      [breakpoints.sm]: sm,
      [breakpoints.md]: md,
      [breakpoints.lg]: lg,
      [breakpoints.xl]: xl,
    },
  }),
  paddingBlock: (base: string | null, sm: string | null, md: string | null, lg: string | null, xl: string | null) => ({
    paddingBlock: {
      default: base,
      [breakpoints.sm]: sm,
      [breakpoints.md]: md,
      [breakpoints.lg]: lg,
      [breakpoints.xl]: xl,
    },
  }),
  paddingInline: (base: string | null, sm: string | null, md: string | null, lg: string | null, xl: string | null) => ({
    paddingInline: {
      default: base,
      [breakpoints.sm]: sm,
      [breakpoints.md]: md,
      [breakpoints.lg]: lg,
      [breakpoints.xl]: xl,
    },
  }),
  paddingBlockStart: (value: string) => ({ paddingBlockStart: value }),
  paddingBlockEnd: (value: string) => ({ paddingBlockEnd: value }),
  paddingInlineStart: (value: string) => ({ paddingInlineStart: value }),
  paddingInlineEnd: (value: string) => ({ paddingInlineEnd: value }),
  gap: (base: string | null, sm: string | null, md: string | null, lg: string | null, xl: string | null) => ({
    gap: {
      default: base,
      [breakpoints.sm]: sm,
      [breakpoints.md]: md,
      [breakpoints.lg]: lg,
      [breakpoints.xl]: xl,
    },
  }),
  rowGap: (value: string) => ({ rowGap: value }),
  columnGap: (value: string) => ({ columnGap: value }),
});

const box = stylex.create({
  hidden: { display: "none" },
  bgTransparent: { backgroundColor: "transparent" },
  bgBase: { backgroundColor: colors.bgElevatedTransparent },
  bgSubdued: { backgroundColor: colors.tintTertiary },
  bgStrong: { backgroundColor: colors.tintSecondary },

  border0: { borderWidth: 0 },
  border1: { borderWidth: 1 },
  border2: { borderWidth: 2 },

  styleSolid: { borderStyle: "solid" },
  styleDashed: { borderStyle: "dashed" },
  styleNone: { borderStyle: "none" },

  colorSubdued: { borderColor: colors.borderSecondary },
  colorBase: { borderColor: colors.borderPrimary },

  radiusNone: { borderRadius: radii.none },
  radiusSmall: { borderRadius: radii.sm },
  radiusBase: { borderRadius: radii.lg },
  radiusLarge: { borderRadius: radii.xl },

  height0: { height: 0 },
  minHeight0: { minHeight: 0 },
  maxHeight0: { maxHeight: 0 },
  width0: { width: 0 },
  minWidth0: { minWidth: 0 },
  maxWidth0: { maxWidth: 0 },
  overflowHidden: { overflow: "hidden" },
});

const backgroundStyle = {
  transparent: box.bgTransparent,
  base: box.bgBase,
  subdued: box.bgSubdued,
  strong: box.bgStrong,
} satisfies Record<Background, unknown>;

const borderWidthStyle = {
  "": null,
  none: box.border0,
  "small-100": box.border1,
  small: box.border1,
  base: box.border1,
  large: box.border2,
  "large-100": box.border2,
} satisfies Record<BorderWidth, unknown>;

const borderStyleStyle = {
  "": null,
  base: box.styleSolid,
  dashed: box.styleDashed,
  none: box.styleNone,
} satisfies Record<BorderStyle, unknown>;

const borderColorStyle = {
  "": null,
  subdued: box.colorSubdued,
  base: box.colorBase,
  strong: box.colorBase,
} satisfies Record<BorderColor, unknown>;

const borderRadiusStyle = {
  none: box.radiusNone,
  small: box.radiusSmall,
  base: box.radiusBase,
  large: box.radiusLarge,
} satisfies Record<BorderRadius, unknown>;

function roleFor(accessibilityRole: AccessibilityRole | undefined) {
  switch (accessibilityRole) {
    case "generic":
      return "generic";
    case "ordered-list":
      return "list";
    case "unordered-list":
      return "list";
    case "list-item":
      return "listitem";
    case "list-item-separator":
      return "separator";
    case "none":
      return "none";
    default:
      return accessibilityRole;
  }
}

function isResponsiveObject<T>(value: Responsive<T>): value is { sm?: T; md?: T; lg?: T; xl?: T } {
  return (
    typeof value === "object" &&
    value !== null &&
    ("sm" in value || "md" in value || "lg" in value || "xl" in value)
  );
}

function splitPair(value: SpacePair): [Space, Space?] {
  const parts = value.split(" ") as [Space, Space?];
  return parts[1] ? [parts[0], parts[1]] : [parts[0]];
}

function pairLength(value: SpacePair): string {
  const [first, second] = splitPair(value);
  return second ? `${spaceValue[first]} ${spaceValue[second]}` : spaceValue[first];
}

type Breakpointed = [string | null, string | null, string | null, string | null, string | null];

function responsiveLengths(value: ResponsiveSpacePair | "" | undefined): Breakpointed | null {
  if (!value) return null;
  if (!isResponsiveObject(value)) return [pairLength(value), null, null, null, null];
  return [
    null,
    value.sm ? pairLength(value.sm) : null,
    value.md ? pairLength(value.md) : null,
    value.lg ? pairLength(value.lg) : null,
    value.xl ? pairLength(value.xl) : null,
  ];
}

function ariaHidden(accessibilityVisibility: AccessibilityVisibility | undefined) {
  return accessibilityVisibility === "hidden" || accessibilityVisibility === "exclusive"
    ? true
    : undefined;
}

export function boxStyles(fields: BoxStyleFields): SxInput {
  const border = fields.border && fields.border !== "none" ? fields.border : undefined;
  const padding = responsiveLengths(fields.padding);
  const paddingBlock = responsiveLengths(fields.paddingBlock);
  const paddingInline = responsiveLengths(fields.paddingInline);

  return [
    fields.display === "none" && box.hidden,
    fields.background ? backgroundStyle[fields.background] : null,
    border ? box.border1 : null,
    border ? borderColorStyle[border] : null,
    fields.borderWidth ? borderWidthStyle[fields.borderWidth] : null,
    fields.borderStyle ? borderStyleStyle[fields.borderStyle] : null,
    fields.borderColor ? borderColorStyle[fields.borderColor] : null,
    fields.borderRadius ? borderRadiusStyle[fields.borderRadius] : null,
    padding ? dynamic.padding(...padding) : null,
    paddingBlock ? dynamic.paddingBlock(...paddingBlock) : null,
    paddingInline ? dynamic.paddingInline(...paddingInline) : null,
    fields.paddingBlockStart
      ? dynamic.paddingBlockStart(spaceValue[fields.paddingBlockStart])
      : null,
    fields.paddingBlockEnd ? dynamic.paddingBlockEnd(spaceValue[fields.paddingBlockEnd]) : null,
    fields.paddingInlineStart
      ? dynamic.paddingInlineStart(spaceValue[fields.paddingInlineStart])
      : null,
    fields.paddingInlineEnd ? dynamic.paddingInlineEnd(spaceValue[fields.paddingInlineEnd]) : null,
    fields.blockSize === "0" && box.height0,
    fields.minBlockSize === "0" && box.minHeight0,
    fields.maxBlockSize === "0" && box.maxHeight0,
    fields.inlineSize === "0" && box.width0,
    fields.minInlineSize === "0" && box.minWidth0,
    fields.maxInlineSize === "0" && box.maxWidth0,
    fields.overflow === "hidden" && box.overflowHidden,
    fields.accessibilityVisibility === "exclusive" && a11y.srOnly,
  ] as SxInput;
}

export function accessibilityProps(fields: BoxStyleFields) {
  return {
    "aria-hidden": ariaHidden(fields.accessibilityVisibility),
    "aria-label": fields.accessibilityLabel,
    role: roleFor(fields.accessibilityRole),
  };
}

export function gapStyles(
  gap: ResponsiveSpacePair | undefined,
  rowGap: "" | Space | undefined,
  columnGap: "" | Space | undefined,
): SxInput {
  const resolved = responsiveLengths(gap);
  return [
    resolved ? dynamic.gap(...resolved) : null,
    rowGap ? dynamic.rowGap(spaceValue[rowGap]) : null,
    columnGap ? dynamic.columnGap(spaceValue[columnGap]) : null,
  ] as SxInput;
}
