import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { icons } from "../../styles/common.stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"

type EmptyMediaVariantProps = {
  variant?: "default" | "icon"
}

const styles = stylex.create({
  root: {
    display: "flex",
    minWidth: 0,
    flex: 1,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "1rem",
    textWrap: "balance",
    borderRadius: radii.xl,
    padding: "1.5rem",
    textAlign: "center",
    width: "100%",
  },
  header: { display: "flex", maxWidth: "24rem", flexDirection: "column", alignItems: "center", gap: "0.5rem" },
  media: { marginBottom: "0.5rem", display: "flex", flexShrink: 0, alignItems: "center", justifyContent: "center" },
  mediaDefault: { backgroundColor: "transparent" },
  mediaIcon: {
    width: "2rem",
    height: "2rem",
    borderRadius: radii.lg,
    backgroundColor: colors.muted,
    color: colors.foreground,
  },
  title: { fontSize: text.sm, lineHeight: text.smLineHeight, fontWeight: weights.normal },
  description: { color: colors.mutedForeground },
  content: {
    display: "flex",
    width: "100%",
    minWidth: 0,
    maxWidth: "24rem",
    flexDirection: "column",
    alignItems: "center",
    gap: "0.625rem",
    textWrap: "balance",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
})

function Empty({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="empty" {...props} {...sx([styles.root, sxProp], className, style)} />
}

function EmptyHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="empty-header" {...props} {...sx([styles.header, sxProp], className, style)} />
}

function EmptyMedia({
  className,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & EmptyMediaVariantProps) {
  return (
    <div
      data-slot="empty-icon"
      data-variant={variant}
      data-sds-icons=""
      {...props}
      {...sx([
          styles.media,
          variant === "icon" ? styles.mediaIcon : styles.mediaDefault,
          variant === "icon" && icons.md,
          sxProp,
        ], className, style)}
    />
  )
}

function EmptyTitle({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="empty-title" {...props} {...sx([styles.title, sxProp], className, style)} />
}

function EmptyDescription({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"p">>) {
  return (
    <div data-slot="empty-description" {...props} {...sx([styles.description, sxProp], className, style)} />
  )
}

function EmptyContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="empty-content" {...props} {...sx([styles.content, sxProp], className, style)} />
}

export {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
}
