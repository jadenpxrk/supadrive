import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"

type CardSize = "default" | "sm" | "flush"

/** Card parts size themselves off the root; carried in context because StyleX has no descendant selectors. */
const CardSizeContext = React.createContext<CardSize>("default")

const styles = stylex.create({
  root: {
    display: "flex",
    width: "100%",
    flexDirection: "column",
    gap: "1rem",
    overflow: "hidden",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingBlock: "1rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.cardForeground,
  },
  rootSm: { paddingBlock: "0.75rem" },
  rootFlush: { gap: 0, paddingBlock: 0 },
  header: { display: "grid", alignItems: "start", gap: "0.25rem", borderRadius: radii.md, paddingInline: "1rem" },
  title: { fontSize: text.sm, lineHeight: 1.375, fontWeight: weights.medium },
  titleSm: { fontSize: text.sm, lineHeight: text.smLineHeight },
  description: { fontSize: text.sm, lineHeight: text.smLineHeight, color: colors.mutedForeground },
  action: { alignSelf: "start" },
  content: { paddingInline: "1rem" },
  contentSm: { paddingInline: "0.75rem" },
  footer: { display: "flex", alignItems: "center", paddingInline: "1rem", paddingBottom: 0, paddingTop: "1rem" },
  footerSm: { paddingInline: "0.75rem", paddingTop: "0.75rem" },
})

function Card({
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & { size?: CardSize }) {
  return (
    <CardSizeContext.Provider value={size}>
      <div
        data-slot="card"
        data-size={size}
        {...props}
        {...sx(
          [styles.root, size === "sm" && styles.rootSm, size === "flush" && styles.rootFlush, sxProp],
          className,
          style,
        )}
      />
    </CardSizeContext.Provider>
  )
}

function CardHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="card-header" {...props} {...sx([styles.header, sxProp], className, style)} />
}

function CardTitle({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const size = React.useContext(CardSizeContext)
  return (
    <div
      data-slot="card-title"
      {...props}
      {...sx([styles.title, size === "sm" && styles.titleSm, sxProp], className, style)}
    />
  )
}

function CardDescription({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="card-description" {...props} {...sx([styles.description, sxProp], className, style)} />
}

function CardAction({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="card-action" {...props} {...sx([styles.action, sxProp], className, style)} />
}

function CardContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const size = React.useContext(CardSizeContext)
  return (
    <div
      data-slot="card-content"
      {...props}
      {...sx([styles.content, size === "sm" && styles.contentSm, sxProp], className, style)}
    />
  )
}

function CardFooter({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const size = React.useContext(CardSizeContext)
  return (
    <div
      data-slot="card-footer"
      {...props}
      {...sx([styles.footer, size === "sm" && styles.footerSm, sxProp], className, style)}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
