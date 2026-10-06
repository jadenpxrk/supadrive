import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { icons } from "../../styles/common.stylex"
import { colors, fonts, radii, text, weights } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: {
    pointerEvents: "none",
    display: "inline-flex",
    height: "1.25rem",
    width: "fit-content",
    minWidth: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    borderRadius: radii.sm,
    backgroundColor: colors.muted,
    paddingInline: "0.25rem",
    fontFamily: fonts.sans,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
    userSelect: "none",
  },
  sm: {
    height: "1rem",
    minWidth: "1rem",
    paddingInline: "0.1875rem",
    fontSize: text.caption,
    lineHeight: "0.875rem",
  },
  group: { display: "inline-flex", alignItems: "center", gap: "0.25rem" },
})

function Kbd({
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"kbd">> & { size?: "default" | "sm" }) {
  return (
    <kbd
      data-slot="kbd"
      data-size={size}
      data-sds-icons=""
      {...props}
      {...sx([styles.root, icons.xs, size === "sm" && styles.sm, sxProp], className, style)}
    />
  )
}

function KbdGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <kbd data-slot="kbd-group" {...props} {...sx([styles.group, sxProp], className, style)} />
}

export { Kbd, KbdGroup }
