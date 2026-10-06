import * as stylex from "@stylexjs/stylex";

import { focus, icons } from "../../styles/common.stylex";
import { colors, radii, shadows, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    display: "inline-flex",
    maxWidth: "100%",
    flexShrink: 0,
    cursor: "pointer",
    userSelect: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    whiteSpace: "nowrap",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    fontFamily: "inherit",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    backgroundColor: { default: null, ":hover": colors.tintSecondary },
    color: { default: null, ":hover": colors.textPrimary },
    opacity: { default: null, ":disabled": 0.5 },
  },
  pressed: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
});

const variants = stylex.create({
  default: { borderColor: "transparent", backgroundColor: { default: "transparent", ":hover": colors.tintSecondary } },
  outline: {
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevatedTransparent,
    backgroundClip: "padding-box",
    backgroundImage: {
      default: null,
      ":hover": `linear-gradient(${colors.tintTertiary}, ${colors.tintTertiary}), linear-gradient(${colors.bgElevatedTransparent}, ${colors.bgElevatedTransparent})`,
    },
  },
  segmented: {
    borderRadius: radii.md,
    borderColor: "transparent",
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    color: { default: null, ":hover": colors.textPrimary },
  },
});

const pressedVariants = stylex.create({
  default: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
  outline: {
    backgroundImage: `linear-gradient(${colors.tintTertiary}, ${colors.tintTertiary}), linear-gradient(${colors.bgElevatedTransparent}, ${colors.bgElevatedTransparent})`,
  },
  segmented: {
    borderColor: colors.borderSecondary,
    backgroundColor: colors.bgElevatedTransparent,
    backgroundClip: "padding-box",
    color: colors.textPrimary,
    boxShadow: shadows.l1,
  },
});

const sizes = stylex.create({
  default: { height: "2rem", paddingInline: "0.625rem" },
  sm: {
    height: "1.75rem",
    borderRadius: `min(${radii.md}, 12px)`,
    paddingInline: "0.625rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
  },
  lg: { height: "2.25rem", paddingInline: "0.625rem" },
});

type ToggleVariantProps = {
  variant?: "default" | "outline" | "segmented" | undefined;
  size?: "default" | "sm" | "lg" | undefined;
};

function toggleVariants({
  variant = "default",
  size = "default",
  pressed = false,
}: ToggleVariantProps & { pressed?: boolean } = {}) {
  return [
    styles.root,
    focus.ring,
    size === "sm" ? icons.sm : icons.md,
    variants[variant],
    pressed && styles.pressed,
    pressed && pressedVariants[variant],
    sizes[size],
  ];
}

export { toggleVariants, type ToggleVariantProps };
