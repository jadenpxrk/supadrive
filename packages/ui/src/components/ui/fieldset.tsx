"use client";

import { Fieldset as FieldsetPrimitive } from "@base-ui/react/fieldset";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { colors, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  legend: { fontWeight: weights.semibold, color: colors.foreground },
});

export function Fieldset({
  className,
  ...props
}: FieldsetPrimitive.Root.Props): React.ReactElement {
  return (
    <FieldsetPrimitive.Root
      className={className}
      data-slot="fieldset"
      {...props}
    />
  );
}

export function FieldsetLegend({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<FieldsetPrimitive.Legend.Props>): React.ReactElement {
  return (
    <FieldsetPrimitive.Legend
      data-slot="fieldset-legend"
      {...props}
      {...sxState(() => [styles.legend, sxProp], className, style)}
    />
  );
}

export { FieldsetPrimitive };
