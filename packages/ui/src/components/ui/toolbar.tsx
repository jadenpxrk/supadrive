"use client";

import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { colors, radii } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    gap: "0.5rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.card,
    backgroundClip: "padding-box",
    padding: "0.25rem",
    color: colors.cardForeground,
  },
  group: { display: "flex", alignItems: "center", gap: "0.25rem" },
  separator: { flexShrink: 0, backgroundColor: colors.border },
  separatorHorizontal: { marginBlock: "0.125rem", height: 1, width: "100%" },
  separatorVertical: { marginBlock: "0.375rem", width: 1, alignSelf: "stretch" },
});

export function Toolbar({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ToolbarPrimitive.Root.Props>): React.ReactElement {
  return (
    <ToolbarPrimitive.Root
      data-slot="toolbar"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    />
  );
}

export function ToolbarButton({
  className,
  ...props
}: ToolbarPrimitive.Button.Props): React.ReactElement {
  return (
    <ToolbarPrimitive.Button
      className={className}
      data-slot="toolbar-button"
      {...props}
    />
  );
}

export function ToolbarLink({
  className,
  ...props
}: ToolbarPrimitive.Link.Props): React.ReactElement {
  return (
    <ToolbarPrimitive.Link className={className} data-slot="toolbar-link" {...props} />
  );
}

export function ToolbarInput({
  className,
  ...props
}: ToolbarPrimitive.Input.Props): React.ReactElement {
  return (
    <ToolbarPrimitive.Input className={className} data-slot="toolbar-input" {...props} />
  );
}

export function ToolbarGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ToolbarPrimitive.Group.Props>): React.ReactElement {
  return (
    <ToolbarPrimitive.Group
      data-slot="toolbar-group"
      {...props}
      {...sxState(() => [styles.group, sxProp], className, style)}
    />
  );
}

export function ToolbarSeparator({
  className,
  orientation = "vertical",
  sx: sxProp,
  style,
  ...props
}: WithSx<ToolbarPrimitive.Separator.Props>): React.ReactElement {
  return (
    <ToolbarPrimitive.Separator
      data-slot="toolbar-separator"
      orientation={orientation}
      {...props}
      {...sxState(() => [
          styles.separator,
          orientation === "horizontal" ? styles.separatorHorizontal : styles.separatorVertical,
          sxProp,
        ], className, style)}
    />
  );
}

export { ToolbarPrimitive };
