import * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp } from "../../lib/stylex";
import { colors, radii, text } from "../../styles/tokens.stylex";
import { useGroupSeam } from "./group-seam";

const styles = stylex.create({
  root: {
    boxSizing: "border-box",
    display: "flex",
    width: "100%",
    minWidth: 0,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.input, ":focus": colors.ring, ":focus-visible": colors.ring },
    backgroundColor: colors.field,
    paddingInline: "0.625rem",
    paddingBlock: "0.125rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.foreground,
    outline: "none",
    cursor: { default: null, ":disabled": "not-allowed" },
    opacity: { default: null, ":disabled": 0.5 },
    "::placeholder": { color: colors.mutedForeground },
  },
  default: { height: "var(--control-height)" },
  xs: { height: "1.25rem", borderRadius: radii.sm, paddingInline: "0.375rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { height: "1.5rem", paddingInline: "0.5rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { height: "2.25rem", paddingBlock: "0.25rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

type InputProps = Omit<React.ComponentProps<"input">, "size"> & {
  size?: "xs" | "sm" | "default" | "lg" | number | undefined;
  sx?: SxProp;
};

function Input({ className, type, size = "default", sx: sxProp, style, ...props }: InputProps) {
  const resolvedSize = typeof size === "number" ? "default" : size;
  const seam = useGroupSeam();

  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      size={typeof size === "number" ? size : undefined}
      {...props}
      {...sx([styles.root, styles[resolvedSize], seam, sxProp], className, style)}
    />
  );
}

export { Input };
