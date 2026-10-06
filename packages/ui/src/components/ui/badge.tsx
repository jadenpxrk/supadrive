import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { focus, iconHost, icons } from "../../styles/common.stylex";
import { colors, radii, text, weights } from "../../styles/tokens.stylex";

type BadgeVariantProps = {
  variant?:
    | "default"
    | "secondary"
    | "destructive"
    | "outline"
    | "tonal"
    | "purple"
    | "link";
  size?: "xs" | "sm" | "default" | "lg";
  radius?: "none" | "sm" | "default" | "md" | "lg" | "full";
};

const styles = stylex.create({
  root: {
    display: "inline-flex",
    height: "1.25rem",
    width: "fit-content",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    overflow: "hidden",
    whiteSpace: "nowrap",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    paddingInline: "0.5rem",
    paddingBlock: "0.125rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.medium,
  },
});

const variants = stylex.create({
  default: { backgroundColor: colors.primary, color: colors.primaryForeground },
  secondary: { backgroundColor: colors.secondary, color: colors.secondaryForeground },
  destructive: {
    backgroundColor: `color-mix(in srgb, ${colors.destructive} 10%, transparent)`,
    color: colors.destructive,
  },
  outline: { borderColor: colors.border, color: colors.foreground },
  tonal: {
    height: "auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    borderRadius: radii.sm,
    backgroundColor: colors.tintSecondary,
    paddingInline: "0.375rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.textSecondary,
  },
  purple: {
    backgroundColor: { default: colors.bgPurple, ":hover": colors.tintPurple },
    color: colors.textPurple,
  },
  link: {
    backgroundColor: "transparent",
    color: colors.primary,
    textUnderlineOffset: 4,
    textDecorationLine: { default: null, ":hover": "underline" },
  },
});

const sizes = stylex.create({
  xs: { height: "1rem", gap: "0.125rem", paddingInline: "0.25rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { height: "1.25rem", gap: "0.25rem", paddingInline: "0.375rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  default: {},
  lg: { height: "1.5rem", gap: "0.375rem", paddingInline: "0.625rem", fontSize: text.nav, lineHeight: text.navLineHeight },
});

const badgeRadii = stylex.create({
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  default: {},
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

const sizeIcons = {
  xs: icons.xs,
  sm: icons.xs,
  default: icons.xs,
  lg: icons.sm,
} satisfies Record<NonNullable<BadgeVariantProps["size"]>, unknown>;

function Badge({
  className,
  variant = "default",
  size = "default",
  radius = "default",
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"span"> & BadgeVariantProps & { sx?: SxProp }) {
  const styleProps = sx(
    [
      styles.root,
      focus.ring,
      sizeIcons[size],
      variants[variant],
      sizes[size],
      badgeRadii[radius],
      sxProp,
    ],
    className,
  );

  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      { ...styleProps, ...iconHost } as React.ComponentProps<"span">,
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
      size,
      radius,
    },
  });
}

const dotStyles = stylex.create({
  root: {
    display: "inline-block",
    width: "0.5rem",
    height: "0.5rem",
    flexShrink: 0,
    borderRadius: radii.full,
  },
  primary: { backgroundColor: colors.primary },
  destructive: { backgroundColor: colors.destructive },
  warning: { backgroundColor: colors.warning },
  neutral: { backgroundColor: colors.textSecondary },
});

function StatusDot({
  className,
  tone = "primary",
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<"span"> & {
  tone?: "primary" | "destructive" | "warning" | "neutral";
  sx?: SxProp;
}) {
  return (
    <span
      data-slot="status-dot"
      {...props}
      {...sx([dotStyles.root, dotStyles[tone], focus.ring, sxProp], className, style)}
    />
  );
}

export { Badge, StatusDot };
