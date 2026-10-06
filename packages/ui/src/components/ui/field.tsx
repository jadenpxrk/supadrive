import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type SxProp, type WithSx } from "../../lib/stylex"
import { colors, text, weights } from "../../styles/tokens.stylex"
import { Label } from "./label"
import { Separator } from "./separator"

const styles = stylex.create({
  set: { display: "flex", flexDirection: "column", gap: "1rem" },
  legend: { marginBottom: "0.375rem", fontWeight: weights.medium },
  legendLabel: { fontSize: text.sm, lineHeight: text.smLineHeight },
  legendLegend: { fontSize: text.md, lineHeight: text.mdLineHeight },
  group: { display: "flex", width: "100%", flexDirection: "column", gap: "1.25rem" },

  root: { display: "flex", width: "100%", gap: "0.5rem" },
  rootVertical: { flexDirection: "column" },
  rootHorizontal: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rootInvalid: { color: colors.destructive },

  content: { display: "flex", flex: 1, flexDirection: "column", gap: "0.125rem", lineHeight: 1.375 },
  label: { display: "flex", width: "fit-content", gap: "0.5rem", lineHeight: 1.375 },
  title: {
    display: "flex",
    width: "fit-content",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
  },
  description: {
    textAlign: "left",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.normal,
    color: colors.mutedForeground,
    marginTop: { default: null, ":last-child": 0 },
  },
  separator: { position: "relative", marginBlock: "-0.5rem", height: "1.25rem", fontSize: text.sm, lineHeight: text.smLineHeight },
  separatorLine: { position: "absolute", inset: 0 },
  separatorContent: {
    position: "relative",
    marginInline: "auto",
    display: "block",
    width: "fit-content",
    backgroundColor: colors.background,
    paddingInline: "0.5rem",
    color: colors.mutedForeground,
  },
  error: {
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.normal,
    color: colors.destructive,
  },
  errorList: { marginInlineStart: "1rem", display: "flex", flexDirection: "column", gap: "0.25rem" },
})

function FieldSet({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"fieldset">>) {
  return <fieldset data-slot="field-set" {...props} {...sx([styles.set, sxProp], className, style)} />
}

function FieldLegend({
  className,
  variant = "legend",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"legend">> & { variant?: "legend" | "label" }) {
  return (
    <legend
      data-slot="field-legend"
      data-variant={variant}
      {...props}
      {...sx([styles.legend, variant === "label" ? styles.legendLabel : styles.legendLegend, sxProp], className, style)}
    />
  )
}

function FieldGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="field-group" {...props} {...sx([styles.group, sxProp], className, style)} />
}

type FieldVariantProps = {
  orientation?: "vertical" | "horizontal" | "responsive"
  /** Defaults to the `data-invalid="true"` attribute. */
  invalid?: boolean
}

function Field({
  className,
  orientation = "vertical",
  invalid,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & FieldVariantProps) {
  const dataInvalid = (props as Record<string, unknown>)["data-invalid"]
  const isInvalid = invalid ?? (dataInvalid === true || dataInvalid === "true")

  return (
    <div
      data-slot="field"
      data-orientation={orientation}
      {...props}
      data-invalid={isInvalid ? "true" : undefined}
      {...sx([
          styles.root,
          orientation === "horizontal" ? styles.rootHorizontal : styles.rootVertical,
          isInvalid && styles.rootInvalid,
          sxProp,
        ], className, style)}
    />
  )
}

function FieldContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="field-content" {...props} {...sx([styles.content, sxProp], className, style)} />
}

function FieldLabel({ className, sx: sxProp, ...props }: React.ComponentProps<typeof Label>) {
  return (
    <Label
      data-slot="field-label"
      className={className}
      {...props}
      sx={[styles.label, sxProp] as SxProp}
    />
  )
}

function FieldTitle({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="field-label" {...props} {...sx([styles.title, sxProp], className, style)} />
}

function FieldDescription({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"p">>) {
  return (
    <p data-slot="field-description" {...props} {...sx([styles.description, sxProp], className, style)} />
  )
}

function FieldSeparator({
  children,
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="field-separator"
      data-content={!!children}
      {...props}
      {...sx([styles.separator, sxProp], className, style)}
    >
      <Separator sx={styles.separatorLine} />
      {children && (
        <span {...sx(styles.separatorContent)} data-slot="field-separator-content">
          {children}
        </span>
      )}
    </div>
  )
}

function FieldError({
  className,
  children,
  errors,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  errors?: Array<{ message?: string } | undefined>
}) {
  let content = children
  if (!content && errors?.length) {
    const uniqueMessages = [
      ...new Set(
        errors
          .map((error) => error?.message)
          .filter((message): message is string => Boolean(message))
      ),
    ]

    if (uniqueMessages.length == 1) {
      content = uniqueMessages[0]
    } else {
      content = (
        <ul {...sx(styles.errorList)}>
          {uniqueMessages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )
    }
  }

  if (!content) {
    return null
  }

  return (
    <div
      role="alert"
      data-slot="field-error"
      {...props}
      {...sx([styles.error, sxProp], className, style)}
    >
      {content}
    </div>
  )
}

export {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
}
