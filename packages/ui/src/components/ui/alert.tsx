import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: {
    position: "relative",
    display: "grid",
    width: "100%",
    gap: "0.125rem",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingInline: "0.625rem",
    paddingBlock: "0.5rem",
    textAlign: "left",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  default: { color: colors.cardForeground },
  destructive: { color: colors.destructive },
  title: { fontWeight: weights.medium },
  description: {
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
    textWrap: "balance",
  },
  action: { position: "absolute", insetInlineEnd: "0.5rem", top: "0.5rem" },
})

type AlertVariantProps = {
  variant?: "default" | "destructive"
}

function Alert({
  className,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & AlertVariantProps) {
  return (
    <div
      data-slot="alert"
      role="alert"
      {...props}
      {...sx([styles.root, styles[variant], sxProp], className, style)}
    />
  )
}

function AlertTitle({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="alert-title" {...props} {...sx([styles.title, sxProp], className, style)} />
}

function AlertDescription({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="alert-description" {...props} {...sx([styles.description, sxProp], className, style)} />
}

function AlertAction({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="alert-action" {...props} {...sx([styles.action, sxProp], className, style)} />
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
