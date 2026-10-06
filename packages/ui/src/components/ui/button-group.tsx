import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import * as stylex from "@stylexjs/stylex"

import { sx, type SxProp, type WithSx } from "../../lib/stylex"
import { iconHost, icons } from "../../styles/common.stylex"
import { colors, text, weights } from "../../styles/tokens.stylex"
import { Separator } from "./separator"

const styles = stylex.create({
  root: { display: "flex", width: "fit-content", alignItems: "stretch" },
  vertical: { flexDirection: "column" },
  text: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    paddingInline: "0.625rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
  },
  separator: { position: "relative", backgroundColor: colors.input },
  separatorVertical: { height: "auto" },
})

type ButtonGroupVariantProps = {
  orientation?: "horizontal" | "vertical"
}

function ButtonGroup({
  className,
  orientation = "horizontal",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & ButtonGroupVariantProps) {
  return (
    <div
      data-slot="button-group"
      data-orientation={orientation}
      {...props}
      {...sx([styles.root, orientation === "vertical" && styles.vertical, sxProp], className, style)}
    />
  )
}

function ButtonGroupText({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        ...sx([styles.text, icons.md, sxProp], className),
        ...iconHost,
      } as React.ComponentProps<"div">,
      props
    ),
    render,
    state: {
      slot: "button-group-text",
    },
  })
}

function ButtonGroupSeparator({
  className,
  orientation = "vertical",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="button-group-separator"
      orientation={orientation}
      className={className}
      {...props}
      sx={[styles.separator, orientation === "vertical" && styles.separatorVertical, sxProp] as SxProp}
    />
  )
}

export {
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
}
