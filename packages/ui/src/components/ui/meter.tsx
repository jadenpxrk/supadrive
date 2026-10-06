"use client";

import { Meter as MeterPrimitive } from "@base-ui/react/meter";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { colors, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: { display: "flex", width: "100%", flexDirection: "column", gap: "0.5rem" },
  label: { fontWeight: weights.medium, color: colors.foreground, fontSize: text.sm, lineHeight: text.smLineHeight },
  track: { display: "block", height: "0.5rem", width: "100%", overflow: "hidden", backgroundColor: colors.input },
  indicator: { backgroundColor: colors.primary, transitionProperty: "all", transitionDuration: "500ms" },
  value: { color: colors.foreground, fontSize: text.sm, lineHeight: text.smLineHeight, fontVariantNumeric: "tabular-nums" },
});

export function Meter({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<MeterPrimitive.Root.Props>): React.ReactElement {
  return (
    <MeterPrimitive.Root
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    >
      {children ? (
        children
      ) : (
        <MeterTrack>
          <MeterIndicator />
        </MeterTrack>
      )}
    </MeterPrimitive.Root>
  );
}

export function MeterLabel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MeterPrimitive.Label.Props>): React.ReactElement {
  return (
    <MeterPrimitive.Label
      data-slot="meter-label"
      {...props}
      {...sxState(() => [styles.label, sxProp], className, style)}
    />
  );
}

export function MeterTrack({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MeterPrimitive.Track.Props>): React.ReactElement {
  return (
    <MeterPrimitive.Track
      data-slot="meter-track"
      {...props}
      {...sxState(() => [styles.track, sxProp], className, style)}
    />
  );
}

export function MeterIndicator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MeterPrimitive.Indicator.Props>): React.ReactElement {
  return (
    <MeterPrimitive.Indicator
      data-slot="meter-indicator"
      {...props}
      {...sxState(() => [styles.indicator, sxProp], className, style)}
    />
  );
}

export function MeterValue({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MeterPrimitive.Value.Props>): React.ReactElement {
  return (
    <MeterPrimitive.Value
      data-slot="meter-value"
      {...props}
      {...sxState(() => [styles.value, sxProp], className, style)}
    />
  );
}

export { MeterPrimitive };
