"use client";

import { OTPFieldPreview as OTPFieldPrimitive } from "@base-ui/react/otp-field";
import * as stylex from "@stylexjs/stylex";
import * as React from "react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { breakpoints, colors, radii, shadows, text } from "../../styles/tokens.stylex";
import { Separator } from "./separator";

type OTPFieldSize = "default" | "lg";

const OTPFieldSizeContext = React.createContext<OTPFieldSize>("default");

const styles = stylex.create({
  root: { display: "flex", alignItems: "center", gap: "0.5rem" },
  input: {
    position: "relative",
    minWidth: 0,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.input, ":focus-visible": colors.ring },
    backgroundColor: colors.controlSurfaceMuted,
    backgroundClip: "padding-box",
    textAlign: "center",
    color: colors.foreground,
    boxShadow: shadows.l1,
    outline: "none",
    zIndex: { default: null, ":focus-visible": 10 },
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  inputDefault: {
    width: { default: "2.25rem", [breakpoints.sm]: "2rem" },
    height: { default: "2.25rem", [breakpoints.sm]: "2rem" },
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    lineHeight: { default: "2.25rem", [breakpoints.sm]: "2rem" },
  },
  inputLg: {
    width: { default: "2.5rem", [breakpoints.sm]: "2.25rem" },
    height: { default: "2.5rem", [breakpoints.sm]: "2.25rem" },
    fontSize: { default: text.lg, [breakpoints.sm]: text.md },
    lineHeight: { default: "2.5rem", [breakpoints.sm]: "2.25rem" },
  },
  separator: { borderRadius: radii.full, backgroundColor: colors.input, height: "0.125rem", width: "0.75rem" },
});

export function OTPField({
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<typeof OTPFieldPrimitive.Root>> & {
  size?: OTPFieldSize;
}): React.ReactElement {
  return (
    <OTPFieldSizeContext.Provider value={size}>
      <OTPFieldPrimitive.Root
        data-size={size}
        data-slot="otp-field"
        {...props}
        {...sxState(() => [styles.root, sxProp], className, style)}
      />
    </OTPFieldSizeContext.Provider>
  );
}

export function OTPFieldInput({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<typeof OTPFieldPrimitive.Input>>): React.ReactElement {
  const size = React.useContext(OTPFieldSizeContext);
  return (
    <OTPFieldPrimitive.Input
      data-slot="otp-field-input"
      spellCheck={false}
      {...props}
      {...sxState(() => [styles.input, size === "lg" ? styles.inputLg : styles.inputDefault, sxProp], className, style)}
    />
  );
}

export function OTPFieldSeparator({
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Separator>): React.ReactElement {
  return (
    <OTPFieldPrimitive.Separator
      render={
        <Separator orientation="horizontal" {...props} sx={[styles.separator, sxProp] as SxProp} />
      }
    />
  );
}

export { OTPFieldPrimitive };
