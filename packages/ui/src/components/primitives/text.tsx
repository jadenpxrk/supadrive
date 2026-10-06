import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { a11y } from "../../styles/common.stylex";
import { colors, fonts, text as textTokens, weights } from "../../styles/tokens.stylex";
import type { AccessibilityVisibility } from "./shared";

type TextTone =
  | "auto"
  | "neutral"
  | "default"
  | "muted"
  | "primary"
  | "danger"
  | "info"
  | "success"
  | "caution"
  | "warning"
  | "critical";

type TextElement = "p" | "span" | "label" | "div" | "strong" | "address";

const styles = stylex.create({
  root: { margin: 0 },
  fontSans: { fontFamily: fonts.sans },
  fontMono: { fontFamily: fonts.mono },
  sizeSm: { fontSize: textTokens.sm, lineHeight: textTokens.smLineHeight },
  // Tailwind `text-base` was aliased to `text-sm` (14px). Size md used `text-base`.
  sizeMd: { fontSize: textTokens.sm, lineHeight: textTokens.smLineHeight },
  sizeLg: { fontSize: textTokens.lg, lineHeight: textTokens.lgLineHeight },
  leadingNormal: { lineHeight: "1.25rem" },
  leadingRelaxed: { lineHeight: "1.5rem" },
  leadingTight: { lineHeight: "1.25rem" },
  colorBase: { color: colors.foreground },
  colorSubdued: { color: colors.mutedForeground },
  toneDefault: { color: colors.foreground },
  toneMuted: { color: colors.mutedForeground },
  tonePrimary: { color: colors.primary },
  toneDanger: { color: colors.destructive },
  toneInfo: { color: colors.primaryAccentForeground },
  toneSuccess: { color: colors.successForeground },
  toneWarning: { color: colors.warningForeground },
  toneCritical: { color: colors.destructive },
  numericNormal: { fontVariantNumeric: "normal" },
  numericTabular: { fontVariantNumeric: "tabular-nums" },
  weightRegular: { fontWeight: weights.normal },
  weightMedium: { fontWeight: weights.medium },
  wrapNowrap: { whiteSpace: "nowrap" },
  wrapPretty: { textWrap: "pretty" },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

const sizeStyle = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
} as const;

const leadingStyle = {
  normal: styles.leadingNormal,
  relaxed: styles.leadingRelaxed,
  tight: styles.leadingTight,
} as const;

const fontStyle = {
  sans: styles.fontSans,
  mono: styles.fontMono,
} as const;

const colorStyle = {
  base: styles.colorBase,
  subdued: styles.colorSubdued,
} as const;

const toneStyle = {
  auto: null,
  neutral: null,
  default: styles.toneDefault,
  muted: styles.toneMuted,
  primary: styles.tonePrimary,
  danger: styles.toneDanger,
  info: styles.toneInfo,
  success: styles.toneSuccess,
  caution: styles.toneWarning,
  warning: styles.toneWarning,
  critical: styles.toneCritical,
} satisfies Record<TextTone, unknown>;

const wrapStyle = {
  normal: null,
  nowrap: styles.wrapNowrap,
  pretty: styles.wrapPretty,
} as const;

function hiddenProps(accessibilityVisibility: AccessibilityVisibility | undefined) {
  return {
    "aria-hidden":
      accessibilityVisibility === "hidden" || accessibilityVisibility === "exclusive"
        ? true
        : undefined,
  };
}

export type TextProps = {
  as?: TextElement;
  color?: "subdued" | "base";
  type?: "strong" | "address" | "redundant" | "generic";
  tone?: TextTone;
  font?: "sans" | "mono";
  leading?: "normal" | "relaxed" | "tight";
  size?: "sm" | "md" | "lg";
  weight?: "regular" | "medium";
  wrap?: "normal" | "nowrap" | "pretty";
  truncate?: boolean;
  fontVariantNumeric?: "auto" | "normal" | "tabular-nums";
  accessibilityVisibility?: AccessibilityVisibility;
  dir?: "auto" | "ltr" | "rtl";
  interestFor?: string;
  sx?: SxProp;
  children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "color" | "dir">;

export function Text({
  as,
  color = "base",
  type = "generic",
  tone = "auto",
  font = "sans",
  leading = "relaxed",
  size = "md",
  weight = "regular",
  wrap = "pretty",
  truncate = false,
  fontVariantNumeric = "auto",
  accessibilityVisibility = "visible",
  dir,
  interestFor,
  className,
  style,
  sx: sxProp,
  children,
  ...props
}: TextProps) {
  const Component = as ?? (type === "address" ? "address" : type === "strong" ? "strong" : "p");

  return (
    <Component
      {...props}
      {...hiddenProps(accessibilityVisibility)}
      data-interest-for={interestFor}
      dir={dir}
      {...sx(
        [
          styles.root,
          fontStyle[font],
          sizeStyle[size],
          leadingStyle[leading],
          colorStyle[color],
          toneStyle[tone],
          fontVariantNumeric === "normal" && styles.numericNormal,
          fontVariantNumeric === "tabular-nums" && styles.numericTabular,
          type === "strong" ? styles.weightMedium : weight === "medium" ? styles.weightMedium : styles.weightRegular,
          !truncate && wrapStyle[wrap],
          truncate && styles.truncate,
          (type === "redundant" || accessibilityVisibility === "exclusive") && a11y.srOnly,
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
