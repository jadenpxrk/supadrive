"use client";

import * as ResizablePrimitive from "react-resizable-panels";
import * as stylex from "@stylexjs/stylex";

import { sx, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, radii } from "../../styles/tokens.stylex";

/**
 * The library sets `aria-orientation` on the rendered elements rather than
 * exposing state to a render callback, so the axis-dependent rules live in the
 * `sds.compat` layer.
 */
const styles = stylex.create({
  group: { display: "flex", height: "100%", width: "100%" },
  handle: {
    position: "relative",
    display: "flex",
    width: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.border,
  },
  grip: {
    zIndex: 10,
    display: "flex",
    height: "1.5rem",
    width: "0.25rem",
    flexShrink: 0,
    borderRadius: radii.xl,
    backgroundColor: colors.border,
  },
});

function ResizablePanelGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ResizablePrimitive.GroupProps>) {
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      {...props}
      {...sx([styles.group, sxProp], className, style)}
    />
  );
}

function ResizablePanel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ResizablePrimitive.PanelProps>) {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} {...sx(sxProp, className, style)} />;
}

function ResizableHandle({
  withHandle,
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ResizablePrimitive.SeparatorProps> & {
  withHandle?: boolean;
}) {
  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      {...props}
      {...sx([styles.handle, focus.ring, sxProp], className, style)}
    >
      {withHandle && <div {...sx(styles.grip)} />}
    </ResizablePrimitive.Separator>
  );
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
