"use client"

import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type SxProp, type WithSx } from "../../lib/stylex"
import { icons } from "../../styles/common.stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"
import { Button } from "./button"
import { GroupSeamReset, useGroupSeam } from "./group-seam"
import { Input } from "./input"
import { Textarea } from "./textarea"

type InputControlSize = "xs" | "sm" | "default" | "lg"
type InputGroupVariant = "default" | "inline"
type InputGroupAddonProps = {
  align?: "inline-start" | "inline-end" | "block-start" | "block-end"
}
type InputGroupButtonSize = "xs" | "sm" | "icon-xs" | "icon-sm"

const InputGroupSizeContext = React.createContext<InputControlSize>("default")

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    width: "100%",
    minWidth: 0,
    alignItems: "center",
    overflow: "hidden",
    borderRadius: radii.md,
  },
  addon: {
    display: "flex",
    height: "100%",
    userSelect: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.5rem",
    paddingBlock: 0,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    color: colors.mutedForeground,
  },
  button: {
    margin: 0,
    display: "flex",
    height: "100%",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    borderRadius: 0,
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.input,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    boxShadow: "none",
  },
  text: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
  },
  control: {
    flex: 1,
    height: "100%",
    borderRadius: 0,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":disabled": "transparent" },
    boxShadow: "none",
    outline: "none",
  },
  textareaControl: { resize: "none", paddingBlock: "0.5rem" },
})

const rootSizes = stylex.create({
  xs: { height: "1.25rem", borderRadius: radii.sm },
  sm: { height: "1.5rem" },
  default: { height: "var(--control-height)" },
  lg: { height: "2.25rem" },
})

const rootVariants = stylex.create({
  default: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.input, ":focus-within": colors.ring },
    backgroundColor: colors.field,
  },
  inline: { backgroundColor: "transparent" },
})

const addonSizes = stylex.create({
  xs: { gap: "0.25rem", paddingInline: "0.375rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { gap: "0.25rem", paddingInline: "0.5rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  default: {},
  lg: { gap: "0.5rem", paddingInline: "0.625rem", fontSize: text.sm, lineHeight: text.smLineHeight },
})

const textSizes = stylex.create({
  xs: { gap: "0.25rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { gap: "0.25rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  default: {},
  lg: { gap: "0.5rem", fontSize: text.sm, lineHeight: text.smLineHeight },
})

const sizeIcons = { xs: icons.xs, sm: icons.sm, default: icons.md, lg: icons.lg } as const

const addonAlign = stylex.create({
  "inline-start": { paddingInlineStart: "0.5rem" },
  "inline-end": { paddingInlineEnd: "0.5rem" },
  "block-start": { width: "100%", justifyContent: "flex-start", paddingInline: "0.625rem", paddingTop: "0.5rem" },
  "block-end": { width: "100%", justifyContent: "flex-start", paddingInline: "0.625rem", paddingBottom: "0.5rem" },
})

const buttonSizes = stylex.create({
  xs: { height: "100%", gap: "0.25rem", borderRadius: 0, paddingInline: "0.375rem" },
  sm: {},
  "icon-xs": { width: "auto", height: "100%", minWidth: 0, aspectRatio: "1", padding: 0 },
  "icon-sm": { width: "auto", height: "100%", minWidth: 0, aspectRatio: "1", padding: 0 },
})

function InputGroup({
  className,
  size = "default",
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  size?: InputControlSize
  variant?: InputGroupVariant
}) {
  const seam = useGroupSeam()
  return (
    <InputGroupSizeContext.Provider value={size}>
      <GroupSeamReset>
        <div
          data-slot="input-group"
          data-size={size}
          data-variant={variant}
          {...props}
          {...sx([styles.root, rootSizes[size], rootVariants[variant], seam, sxProp], className, style)}
        />
      </GroupSeamReset>
    </InputGroupSizeContext.Provider>
  )
}

function InputGroupAddon({
  className,
  align = "inline-start",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & InputGroupAddonProps) {
  const size = React.useContext(InputGroupSizeContext)
  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      data-sds-icons=""
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) {
          return
        }
        e.currentTarget.parentElement?.querySelector("input")?.focus()
      }}
      {...props}
      {...sx([styles.addon, sizeIcons[size], addonSizes[size], addonAlign[align], sxProp], className, style)}
    />
  )
}

function InputGroupButton({
  type = "button",
  variant = "ghost",
  size = "xs",
  sx: sxProp,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "type"> & {
  size?: InputGroupButtonSize
  type?: "button" | "submit" | "reset"
}) {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      size={size}
      {...props}
      sx={[styles.button, buttonSizes[size], sxProp] as SxProp}
    />
  )
}

function InputGroupText({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"span">>) {
  const size = React.useContext(InputGroupSizeContext)
  return (
    <span
      data-slot="input-group-text"
      data-sds-icons=""
      {...props}
      {...sx([styles.text, sizeIcons[size], textSizes[size], sxProp], className, style)}
    />
  )
}

function InputGroupInput({
  size = "default",
  sx: sxProp,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "size"> & {
  size?: InputControlSize
}) {
  return (
    <Input
      data-slot="input-group-control"
      size={size}
      {...props}
      sx={[styles.control, sxProp] as SxProp}
    />
  )
}

function InputGroupTextarea({
  size = "default",
  sx: sxProp,
  ...props
}: Omit<React.ComponentProps<typeof Textarea>, "size"> & {
  size?: InputControlSize
}) {
  return (
    <Textarea
      data-slot="input-group-control"
      size={size}
      {...props}
      sx={[styles.control, styles.textareaControl, sxProp] as SxProp}
    />
  )
}

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupInput,
  InputGroupTextarea,
}
