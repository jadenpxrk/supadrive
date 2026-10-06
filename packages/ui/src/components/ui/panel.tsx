import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { colors, radii, text } from "../../styles/tokens.stylex";

type PanelElement = "div" | "section" | "aside" | "li";
type PanelPadding = "none" | "sm" | "md" | "lg" | "xl";
type PanelVariant = "default" | "tile";

type PanelProps = React.HTMLAttributes<HTMLElement> & {
  as?: PanelElement;
  padding?: PanelPadding;
  variant?: PanelVariant;
  sx?: SxProp;
};

const styles = stylex.create({
  root: {
    borderWidth: 1,
    borderStyle: "solid",
    color: colors.textPrimary,
  },
  paddingNone: {},
  paddingSm: { paddingInline: "1rem", paddingBlock: "0.75rem" },
  paddingMd: { paddingInline: "1.5rem", paddingBlock: "1.5rem" },
  paddingLg: { paddingInline: "1.75rem", paddingBlock: "1.75rem" },
  paddingXl: { paddingInline: "2rem", paddingBlock: "2.5rem" },
  variantDefault: {
    borderRadius: "1rem",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
  },
  variantTile: {
    borderRadius: radii.xl,
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevatedTransparent,
  },
  callout: { borderWidth: 1, borderStyle: "solid" },
  calloutPaddingSm: { paddingInline: "1rem", paddingBlock: "0.75rem" },
  calloutPaddingMd: { paddingInline: "1rem", paddingBlock: "1rem" },
  calloutPaddingLg: { paddingInline: "1.25rem", paddingBlock: "1.25rem" },
  calloutDanger: {
    borderRadius: radii.lg,
    borderColor: colors.destructive,
    backgroundColor: colors.background,
  },
  calloutEmpty: {
    borderRadius: radii.xl,
    borderStyle: "dashed",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.tintTertiary,
  },
  calloutMuted: {
    borderRadius: radii.xl,
    borderColor: colors.borderPrimary,
    backgroundColor: colors.tintTertiary,
  },
  icon: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  iconSm: { height: "1.5rem", width: "1.5rem", borderRadius: radii.md, fontSize: text.sm },
  iconMd: { height: "2.5rem", width: "2.5rem", borderRadius: radii.lg },
  iconLg: { height: "3rem", width: "3rem", borderRadius: radii.xl },
  iconDanger: { backgroundColor: colors.destructive, color: colors.textAlwaysWhite },
  iconMuted: { backgroundColor: colors.tintTertiary, color: colors.primary },
  iconPlain: { backgroundColor: "transparent", color: colors.primary },
  iconPrimary: { backgroundColor: colors.primary, color: colors.primaryForeground },
});

const panelPadding = {
  none: styles.paddingNone,
  sm: styles.paddingSm,
  md: styles.paddingMd,
  lg: styles.paddingLg,
  xl: styles.paddingXl,
} as const;

const panelVariant = {
  default: styles.variantDefault,
  tile: styles.variantTile,
} as const;

function PanelRoot({
  as,
  className,
  padding = "md",
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: PanelProps) {
  const Component = as ?? "div";
  return (
    <Component
      {...props}
      {...sx([styles.root, panelPadding[padding], panelVariant[variant], sxProp], className, style)}
    />
  );
}

type CalloutElement = "div" | "section";
type CalloutPadding = "sm" | "md" | "lg";
type CalloutTone = "danger" | "empty" | "muted";

type CalloutProps = React.HTMLAttributes<HTMLElement> & {
  as?: CalloutElement;
  padding?: CalloutPadding;
  tone?: CalloutTone;
  sx?: SxProp;
};

const calloutPadding = {
  sm: styles.calloutPaddingSm,
  md: styles.calloutPaddingMd,
  lg: styles.calloutPaddingLg,
} as const;

const calloutTone = {
  danger: styles.calloutDanger,
  empty: styles.calloutEmpty,
  muted: styles.calloutMuted,
} as const;

export function Callout({
  as,
  className,
  padding = "md",
  tone = "muted",
  sx: sxProp,
  style,
  ...props
}: CalloutProps) {
  const Component = as ?? "div";
  return (
    <Component
      {...props}
      {...sx(
        [styles.callout, calloutPadding[padding], calloutTone[tone], sxProp],
        className,
        style,
      )}
    />
  );
}

type PanelIconSize = "sm" | "md" | "lg";
type PanelIconTone = "danger" | "muted" | "plain" | "primary";

type PanelIconProps = React.HTMLAttributes<HTMLDivElement> & {
  size?: PanelIconSize;
  tone?: PanelIconTone;
  sx?: SxProp;
};

const iconSize = {
  sm: styles.iconSm,
  md: styles.iconMd,
  lg: styles.iconLg,
} as const;

const iconTone = {
  danger: styles.iconDanger,
  muted: styles.iconMuted,
  plain: styles.iconPlain,
  primary: styles.iconPrimary,
} as const;

function PanelIcon({
  className,
  size = "md",
  tone = "primary",
  sx: sxProp,
  style,
  ...props
}: PanelIconProps) {
  return (
    <div
      {...props}
      {...sx([styles.icon, iconSize[size], iconTone[tone], sxProp], className, style)}
    />
  );
}

export const Panel = Object.assign(PanelRoot, {
  Icon: PanelIcon,
}) as typeof PanelRoot & {
  Icon: typeof PanelIcon;
};
