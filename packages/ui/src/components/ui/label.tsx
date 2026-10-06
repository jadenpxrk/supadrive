"use client";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx, type WithSx } from "../../lib/stylex";
import { colors, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    display: "flex",
    userSelect: "none",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: text.sm,
    lineHeight: 1,
    fontWeight: weights.medium,
    color: colors.foreground,
  },
});

function Label({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"label">>) {
  return <label data-slot="label" {...props} {...sx([styles.root, sxProp], className, style)} />;
}

export { Label };
