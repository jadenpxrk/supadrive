import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { a11y } from "../../styles/common.stylex";
import { colors, text } from "../../styles/tokens.stylex";
import type { AccessibilityVisibility } from "./shared";

type ParagraphTone = "auto" | "neutral" | "info" | "success" | "caution" | "warning" | "critical";

const styles = stylex.create({
  root: { margin: 0, fontSize: text.sm, lineHeight: 1.625 },
  colorBase: { color: colors.foreground },
  colorSubdued: { color: colors.mutedForeground },
  toneInfo: { color: colors.primaryAccentForeground },
  toneSuccess: { color: colors.successForeground },
  toneWarning: { color: colors.warningForeground },
  toneCritical: { color: colors.destructive },
  numericNormal: { fontVariantNumeric: "normal" },
  numericTabular: { fontVariantNumeric: "tabular-nums" },
  clamp: { display: "-webkit-box", WebkitBoxOrient: "vertical", overflow: "hidden" },
  clamp1: { WebkitLineClamp: 1 },
  clamp2: { WebkitLineClamp: 2 },
  clamp3: { WebkitLineClamp: 3 },
});

const tones = {
  auto: null,
  neutral: null,
  info: styles.toneInfo,
  success: styles.toneSuccess,
  caution: styles.toneWarning,
  warning: styles.toneWarning,
  critical: styles.toneCritical,
} satisfies Record<ParagraphTone, unknown>;

const clamps = { 1: styles.clamp1, 2: styles.clamp2, 3: styles.clamp3 } as const;

export type ParagraphProps = {
  color?: "subdued" | "base";
  tone?: ParagraphTone;
  accessibilityVisibility?: AccessibilityVisibility;
  fontVariantNumeric?: "auto" | "normal" | "tabular-nums";
  dir?: "auto" | "ltr" | "rtl";
  lineClamp?: number;
  children?: React.ReactNode;
};

export function Paragraph({
  color = "base",
  tone = "auto",
  accessibilityVisibility = "visible",
  fontVariantNumeric = "auto",
  dir,
  lineClamp,
  children,
}: ParagraphProps) {
  const clamp = lineClamp === 1 || lineClamp === 2 || lineClamp === 3 ? lineClamp : undefined;

  return (
    <p
      aria-hidden={
        accessibilityVisibility === "hidden" || accessibilityVisibility === "exclusive"
          ? true
          : undefined
      }
      {...sx([
        styles.root,
        color === "subdued" ? styles.colorSubdued : styles.colorBase,
        tones[tone],
        fontVariantNumeric === "normal" && styles.numericNormal,
        fontVariantNumeric === "tabular-nums" && styles.numericTabular,
        accessibilityVisibility === "exclusive" && a11y.srOnly,
        clamp && styles.clamp,
        clamp && clamps[clamp],
      ])}
      dir={dir}
    >
      {children}
    </p>
  );
}
