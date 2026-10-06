import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { a11y } from "../../styles/common.stylex";
import { colors, text, weights } from "../../styles/tokens.stylex";
import type { AccessibilityVisibility } from "./shared";

type HeadingElement = "h1" | "h2" | "h3";

const styles = stylex.create({
  root: {
    margin: 0,
    fontWeight: weights.medium,
    letterSpacing: "normal",
    textWrap: "pretty",
  },
  sizePage: { fontSize: text.xl2, lineHeight: 1.25 },
  sizeSection: { fontSize: text.xl, lineHeight: 1.25 },
  sizeSmall: { fontSize: text.sm, lineHeight: "1.5rem" },
  toneDefault: { color: colors.foreground },
  tonePrimary: { color: colors.primary },
  toneDanger: { color: colors.destructive },
  clamp: { display: "-webkit-box", WebkitBoxOrient: "vertical", overflow: "hidden" },
  clamp1: { WebkitLineClamp: 1 },
  clamp2: { WebkitLineClamp: 2 },
  clamp3: { WebkitLineClamp: 3 },
});

const sizeStyle = {
  page: styles.sizePage,
  section: styles.sizeSection,
  small: styles.sizeSmall,
} as const;

const toneStyle = {
  default: styles.toneDefault,
  primary: styles.tonePrimary,
  danger: styles.toneDanger,
} as const;

const clamps = { 1: styles.clamp1, 2: styles.clamp2, 3: styles.clamp3 } as const;

export type HeadingProps = {
  as?: HeadingElement;
  accessibilityVisibility?: AccessibilityVisibility;
  lineClamp?: number;
  accessibilityRole?: "heading" | "presentation" | "none";
  size?: "page" | "section" | "small";
  tone?: "default" | "primary" | "danger";
  sx?: SxProp;
  children?: React.ReactNode;
} & React.HTMLAttributes<HTMLHeadingElement>;

export function Heading({
  as,
  accessibilityVisibility = "visible",
  lineClamp,
  accessibilityRole = "heading",
  className,
  size = "section",
  tone = "default",
  style,
  sx: sxProp,
  children,
  ...props
}: HeadingProps) {
  const Component = as ?? "h2";
  const clamp = lineClamp === 1 || lineClamp === 2 || lineClamp === 3 ? lineClamp : undefined;

  return (
    <Component
      {...props}
      aria-hidden={
        accessibilityVisibility === "hidden" || accessibilityVisibility === "exclusive"
          ? true
          : undefined
      }
      role={accessibilityRole === "heading" ? undefined : accessibilityRole}
      {...sx(
        [
          styles.root,
          sizeStyle[size],
          toneStyle[tone],
          accessibilityVisibility === "exclusive" && a11y.srOnly,
          clamp && styles.clamp,
          clamp && clamps[clamp],
          sxProp,
        ],
        className,
        style,
      )}
    >
      {children}
    </Component>
  );
}
