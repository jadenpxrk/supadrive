import * as stylex from "@stylexjs/stylex";

import { focus, icons } from "../../styles/common.stylex";
import { colors, radii, shadows, text, weights } from "../../styles/tokens.stylex";

const base = stylex.create({
  root: {
    position: "relative",
    display: "inline-flex",
    boxSizing: "border-box",
    maxWidth: "100%",
    flexShrink: 0,
    cursor: { default: "pointer", ":disabled": "default" },
    userSelect: "none",
    alignItems: "center",
    justifyContent: "center",
    whiteSpace: "nowrap",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    fontFamily: "inherit",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    textDecoration: "none",
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.5 },
  },
});

/**
 * Interaction states use CSS pseudo-classes where the browser owns them and
 * Base UI state (`pressed`, `popupOpen`) where it does not; see `Button`.
 */
const variants = stylex.create({
  default: {
    borderColor: colors.borderPrimaryAlwaysBlack,
    backgroundColor: colors.bgAccentPrimary,
    color: colors.textAlwaysWhite,
    filter: { default: null, ":hover": "brightness(.92)", ":active": "brightness(.85)" },
  },
  defaultPressed: { filter: "brightness(.85)" },

  neutral: {
    borderColor: colors.borderPrimaryAlwaysBlack,
    backgroundColor: colors.bgAccentNeutral,
    color: colors.textPrimaryInverse,
    filter: { default: null, ":hover": "brightness(.92)", ":active": "brightness(.85)" },
  },
  neutralPressed: { filter: "brightness(.85)" },

  outline: {
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevatedTransparent,
    color: colors.textPrimary,
    backgroundImage: {
      default: null,
      ":hover": `linear-gradient(${colors.tintTertiary}, ${colors.tintTertiary}), linear-gradient(${colors.bgElevatedTransparent}, ${colors.bgElevatedTransparent})`,
    },
  },
  outlinePressed: {
    backgroundImage: `linear-gradient(${colors.tintTertiary}, ${colors.tintTertiary}), linear-gradient(${colors.bgElevatedTransparent}, ${colors.bgElevatedTransparent})`,
  },

  secondary: {
    backgroundColor: {
      default: colors.secondary,
      ":hover": `color-mix(in srgb, ${colors.secondary} 80%, transparent)`,
    },
    color: colors.secondaryForeground,
  },

  subtle: {
    borderColor: colors.input,
    backgroundColor: {
      default: colors.accent,
      ":hover": `color-mix(in srgb, ${colors.foreground} 10%, transparent)`,
    },
    color: colors.accentForeground,
  },

  ghost: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.tintSecondary,
      ":active": colors.tintSecondary,
    },
    color: { default: colors.textSecondary, ":hover": colors.textPrimary, ":active": colors.textPrimary },
  },
  ghostPressed: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },

  // Spectrum's quiet: ghost wash, label already at primary (ghost's hover colour).
  quiet: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.tintSecondary,
      ":active": colors.tintSecondary,
    },
    color: colors.textPrimary,
  },
  quietPressed: { backgroundColor: colors.tintSecondary },

  destructive: {
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevatedTransparent,
    color: colors.textDestructive,
    backgroundImage: {
      default: null,
      ":hover": `linear-gradient(${colors.tintTertiary}, ${colors.tintTertiary}), linear-gradient(${colors.bgElevatedTransparent}, ${colors.bgElevatedTransparent})`,
    },
  },

  link: {
    backgroundColor: "transparent",
    color: {
      default: colors.textLink,
      ":hover": colors.textLinkStrong,
    },
    textUnderlineOffset: 4,
    textDecorationLine: { default: null, ":hover": "none" },
  },

  inline: {
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.tintSecondary, ":active": colors.tintSecondary },
    color: colors.textPrimary,
  },
  inlinePressed: { backgroundColor: colors.tintSecondary },
});

const sizes = stylex.create({
  default: { height: "var(--control-height)", gap: "0.25rem", paddingInline: "0.625rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  xs: { height: "1.25rem", gap: "0.25rem", paddingInline: "0.375rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { height: "1.5rem", gap: "0.25rem", paddingInline: "0.5rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  provider: { height: "var(--control-height)", width: "100%", gap: "0.25rem", paddingInline: "0.625rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  lg: { height: "2.25rem", gap: "0.375rem", paddingInline: "0.75rem", fontSize: text.sm, lineHeight: text.smLineHeight },
  icon: { width: "var(--control-height)", height: "var(--control-height)" },
  "icon-3xs": { width: "1.25rem", height: "1.25rem" },
  "icon-2xs": { width: "1.5rem", height: "1.5rem" },
  "icon-xs": { width: "var(--control-height)", height: "var(--control-height)" },
  "icon-sm": { width: "var(--control-height)", height: "var(--control-height)" },
  "icon-lg": { width: "2.25rem", height: "2.25rem" },
  link: { height: "auto", gap: "0.25rem", padding: 0, fontSize: text.sm, lineHeight: text.smLineHeight },
  inline: { height: "1.5rem", gap: "0.25rem", paddingInline: "0.375rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
});

const sizeIcons: Record<ButtonSize, keyof typeof icons> = {
  default: "md",
  xs: "xs",
  sm: "sm",
  provider: "md",
  lg: "lg",
  icon: "md",
  "icon-3xs": "xs",
  "icon-2xs": "sm",
  "icon-xs": "md",
  "icon-sm": "md",
  "icon-lg": "lg",
  link: "md",
  inline: "md",
};

const radiiStyles = stylex.create({
  default: {},
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

const layouts = stylex.create({
  default: {},
  fit: { width: "fit-content" },
  full: { width: "100%" },
  "full-justify": { width: "100%", justifyContent: "space-between" },
  "full-start": { width: "100%", justifyContent: "flex-start" },
  "full-center-with-start-icon": { width: "100%", justifyContent: "center" },
});

const extras = stylex.create({
  loading: { pointerEvents: "none" },
  shadow: { boxShadow: shadows.l1 },
});

type ButtonVariant =
  | "default"
  | "neutral"
  | "outline"
  | "secondary"
  | "subtle"
  | "ghost"
  | "quiet"
  | "destructive"
  | "link"
  | "inline";

type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "provider"
  | "lg"
  | "icon"
  | "icon-3xs"
  | "icon-2xs"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg"
  | "link"
  | "inline";

type ButtonRadius = "default" | "none" | "sm" | "md" | "lg" | "full";

type ButtonLayout =
  | "default"
  | "fit"
  | "full"
  | "full-justify"
  | "full-start"
  | "full-center-with-start-icon";

type ButtonVariantProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  radius?: ButtonRadius;
  layout?: ButtonLayout;
};

const pressedVariants = {
  default: variants.defaultPressed,
  neutral: variants.neutralPressed,
  outline: variants.outlinePressed,
  ghost: variants.ghostPressed,
  quiet: variants.quietPressed,
  inline: variants.inlinePressed,
} satisfies Partial<Record<ButtonVariant, unknown>>;

function buttonVariants({
  variant = "default",
  size = "default",
  radius = "default",
  layout = "default",
  pressed = false,
}: ButtonVariantProps & { pressed?: boolean } = {}) {
  return [
    base.root,
    focus.ring,
    icons[sizeIcons[size]],
    variants[variant],
    pressed ? pressedVariants[variant as keyof typeof pressedVariants] : null,
    sizes[size],
    radiiStyles[radius],
    layouts[layout],
  ];
}

export {
  buttonVariants,
  extras as buttonExtraStyles,
  type ButtonVariantProps,
  type ButtonVariant,
  type ButtonSize,
  type ButtonRadius,
  type ButtonLayout,
};
