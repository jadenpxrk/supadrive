import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type WithSx } from "../../lib/stylex";
import { colors, radii, text } from "../../styles/tokens.stylex";
import { useGroupSeam } from "./group-seam";

const styles = stylex.create({
  root: {
    display: "flex",
    width: "100%",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.input, ":focus": colors.ring, ":focus-visible": colors.ring },
    backgroundColor: "transparent",
    paddingInline: "0.625rem",
    paddingBlock: "0.5rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.foreground,
    outline: "none",
    cursor: { default: null, ":disabled": "not-allowed" },
    opacity: { default: null, ":disabled": 0.5 },
    "::placeholder": { color: colors.mutedForeground },
  },
  default: { minHeight: "4rem" },
  tall: { minHeight: "7rem" },
  xs: { minHeight: "3rem", paddingInline: "0.5rem", paddingBlock: "0.375rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  sm: { minHeight: "3.5rem", paddingInline: "0.625rem", paddingBlock: "0.5rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  lg: { minHeight: "5rem", paddingInline: "0.75rem", paddingBlock: "0.625rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

type TextareaProps = WithSx<React.ComponentProps<"textarea">> & {
  size?: "xs" | "sm" | "default" | "lg";
  visualSize?: "default" | "tall";
};

function Textarea({
  className,
  size = "default",
  visualSize = "default",
  sx: sxProp,
  style,
  ...props
}: TextareaProps) {
  const seam = useGroupSeam();
  return (
    <textarea
      data-slot="textarea"
      {...props}
      {...sx([
          styles.root,
          visualSize === "tall" ? styles.tall : styles.default,
          size !== "default" && styles[size],
          seam,
          sxProp,
        ], className, style)}
    />
  );
}

export { Textarea };
