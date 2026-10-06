"use client";

import { CheckboxGroup as CheckboxGroupPrimitive } from "@base-ui/react/checkbox-group";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "0.75rem" },
});

export function CheckboxGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<CheckboxGroupPrimitive.Props>): React.ReactElement {
  return (
    <CheckboxGroupPrimitive
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    />
  );
}

export { CheckboxGroupPrimitive };
