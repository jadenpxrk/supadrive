"use client"
import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import * as stylex from "@stylexjs/stylex"

import { sx, sxState, type WithSx } from "../../lib/stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: { display: "flex", width: "100%", flexDirection: "column", gap: "0.5rem" },
  track: {
    display: "block",
    height: "0.375rem",
    width: "100%",
    overflow: "hidden",
    borderRadius: radii.full,
    backgroundColor: colors.input,
  },
  indicator: { backgroundColor: colors.primary, transitionProperty: "all", transitionDuration: "500ms" },
  label: { fontWeight: weights.medium, fontSize: text.sm, lineHeight: text.smLineHeight },
  value: { fontSize: text.sm, lineHeight: text.smLineHeight, fontVariantNumeric: "tabular-nums" },
})

function Progress({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<ProgressPrimitive.Root.Props>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    >
      {children ? (
        children
      ) : (
        <ProgressTrack>
          <ProgressIndicator />
        </ProgressTrack>
      )}
    </ProgressPrimitive.Root>
  )
}

function ProgressTrack({ className, sx: sxProp, style, ...props }: WithSx<ProgressPrimitive.Track.Props>) {
  return (
    <ProgressPrimitive.Track
      data-slot="progress-track"
      {...props}
      {...sxState(() => [styles.track, sxProp], className, style)}
    />
  )
}

function ProgressIndicator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ProgressPrimitive.Indicator.Props>) {
  return (
    <ProgressPrimitive.Indicator
      data-slot="progress-indicator"
      {...props}
      {...sxState(() => [styles.indicator, sxProp], className, style)}
    />
  )
}

function ProgressLabel({ className, sx: sxProp, style, ...props }: WithSx<ProgressPrimitive.Label.Props>) {
  return (
    <ProgressPrimitive.Label
      data-slot="progress-label"
      {...props}
      {...sxState(() => [styles.label, sxProp], className, style)}
    />
  )
}

function ProgressValue({ className, sx: sxProp, style, ...props }: WithSx<ProgressPrimitive.Value.Props>) {
  return (
    <ProgressPrimitive.Value
      data-slot="progress-value"
      {...props}
      {...sxState(() => [styles.value, sxProp], className, style)}
    />
  )
}

export {
  Progress,
  ProgressTrack,
  ProgressIndicator,
  ProgressLabel,
  ProgressValue,
  ProgressPrimitive,
}
