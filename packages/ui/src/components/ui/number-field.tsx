"use client";

import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field";
import * as stylex from "@stylexjs/stylex";
import { MinusIcon, PlusIcon } from "lucide-react";
import * as React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { iconHost, icons } from "../../styles/common.stylex";
import { breakpoints, colors, radii, shadows, text } from "../../styles/tokens.stylex";
import { GroupSeamReset, useGroupSeam } from "./group-seam";
import { Label } from "./label";

type NumberFieldSize = "sm" | "default" | "lg";

export const NumberFieldContext: React.Context<{
  fieldId: string;
} | null> = React.createContext<{
  fieldId: string;
} | null>(null);

const NumberFieldSizeContext = React.createContext<NumberFieldSize>("default");

const styles = stylex.create({
  root: { display: "flex", width: "100%", flexDirection: "column", alignItems: "flex-start", gap: "0.5rem" },
  group: {
    position: "relative",
    display: "flex",
    width: "100%",
    justifyContent: "space-between",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.input, ":focus-within": colors.ring },
    backgroundColor: colors.controlSurfaceMuted,
    backgroundClip: "padding-box",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: colors.foreground,
    boxShadow: shadows.l1,
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  stepper: {
    position: "relative",
    display: "flex",
    flexShrink: 0,
    cursor: "pointer",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: { default: null, ":hover": colors.accent },
  },
  stepperStart: { borderStartStartRadius: `calc(${radii.lg} - 1px)`, borderEndStartRadius: `calc(${radii.lg} - 1px)` },
  stepperEnd: { borderStartEndRadius: `calc(${radii.lg} - 1px)`, borderEndEndRadius: `calc(${radii.lg} - 1px)` },
  stepperPadding: { paddingInline: "calc(0.75rem - 1px)" },
  stepperPaddingSm: { paddingInline: "calc(0.625rem - 1px)" },
  input: {
    width: "100%",
    minWidth: 0,
    flexGrow: 1,
    backgroundColor: "transparent",
    textAlign: "center",
    fontVariantNumeric: "tabular-nums",
    outline: "none",
  },
  inputSm: {
    height: { default: "1.875rem", [breakpoints.sm]: "1.625rem" },
    paddingInline: "calc(0.625rem - 1px)",
  },
  inputDefault: {
    height: { default: "2.125rem", [breakpoints.sm]: "1.875rem" },
    paddingInline: "calc(0.75rem - 1px)",
  },
  inputLg: {
    height: { default: "2.375rem", [breakpoints.sm]: "2.125rem" },
    paddingInline: "calc(0.75rem - 1px)",
  },
  scrubArea: { display: "flex", cursor: "ew-resize" },
  scrubLabel: { cursor: "ew-resize" },
  scrubCursor: { filter: "drop-shadow(0 1px 1px #0008)" },
});

const inputSizes = {
  sm: styles.inputSm,
  default: styles.inputDefault,
  lg: styles.inputLg,
} as const;

export function NumberField({
  id,
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.Root.Props> & {
  size?: NumberFieldSize;
}): React.ReactElement {
  const generatedId = React.useId();
  const fieldId = id ?? generatedId;
  const seam = useGroupSeam();

  return (
    <NumberFieldContext.Provider value={{ fieldId }}>
      <NumberFieldSizeContext.Provider value={size}>
        <GroupSeamReset>
          <NumberFieldPrimitive.Root
            data-size={size}
            data-slot="number-field"
            id={fieldId}
            {...props}
            {...sxState(() => [styles.root, seam, sxProp], className, style)}
          />
        </GroupSeamReset>
      </NumberFieldSizeContext.Provider>
    </NumberFieldContext.Provider>
  );
}

export function NumberFieldGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.Group.Props>): React.ReactElement {
  return (
    <NumberFieldPrimitive.Group
      data-slot="number-field-group"
      {...iconHost}
      {...props}
      {...sxState(() => [styles.group, icons.menu, sxProp], className, style)}
    />
  );
}

export function NumberFieldDecrement({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.Decrement.Props>): React.ReactElement {
  const size = React.useContext(NumberFieldSizeContext);
  return (
    <NumberFieldPrimitive.Decrement
      data-slot="number-field-decrement"
      {...props}
      {...sxState(() => [
          styles.stepper,
          styles.stepperStart,
          size === "sm" ? styles.stepperPaddingSm : styles.stepperPadding,
          sxProp,
        ], className, style)}
    >
      <MinusIcon />
    </NumberFieldPrimitive.Decrement>
  );
}

export function NumberFieldIncrement({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.Increment.Props>): React.ReactElement {
  const size = React.useContext(NumberFieldSizeContext);
  return (
    <NumberFieldPrimitive.Increment
      data-slot="number-field-increment"
      {...props}
      {...sxState(() => [
          styles.stepper,
          styles.stepperEnd,
          size === "sm" ? styles.stepperPaddingSm : styles.stepperPadding,
          sxProp,
        ], className, style)}
    >
      <PlusIcon />
    </NumberFieldPrimitive.Increment>
  );
}

export function NumberFieldInput({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.Input.Props>): React.ReactElement {
  const size = React.useContext(NumberFieldSizeContext);
  return (
    <NumberFieldPrimitive.Input
      data-slot="number-field-input"
      {...props}
      {...sxState(() => [styles.input, inputSizes[size], sxProp], className, style)}
    />
  );
}

export function NumberFieldScrubArea({
  className,
  label,
  sx: sxProp,
  style,
  ...props
}: WithSx<NumberFieldPrimitive.ScrubArea.Props> & {
  label: string;
}): React.ReactElement {
  const context = React.useContext(NumberFieldContext);

  if (!context) {
    throw new Error(
      "NumberFieldScrubArea must be used within a NumberField component for accessibility.",
    );
  }

  return (
    <NumberFieldPrimitive.ScrubArea
      data-slot="number-field-scrub-area"
      {...props}
      {...sxState(() => [styles.scrubArea, sxProp], className, style)}
    >
      <Label sx={styles.scrubLabel} htmlFor={context.fieldId}>
        {label}
      </Label>
      <NumberFieldPrimitive.ScrubAreaCursor {...sx(styles.scrubCursor)}>
        <CursorGrowIcon />
      </NumberFieldPrimitive.ScrubAreaCursor>
    </NumberFieldPrimitive.ScrubArea>
  );
}

export function CursorGrowIcon(
  props: React.ComponentProps<"svg">,
): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      fill="black"
      height="14"
      stroke="white"
      viewBox="0 0 24 14"
      width="26"
      xmlns="http://www.w3.org/2000/svg"
      data-sds-icon-keep-size=""
      {...props}
    >
      <path d="M19.5 5.5L6.49737 5.51844V2L1 6.9999L6.5 12L6.49737 8.5L19.5 8.5V12L25 6.9999L19.5 2V5.5Z" />
    </svg>
  );
}

export { NumberFieldPrimitive };
