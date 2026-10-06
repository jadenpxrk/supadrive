import * as React from "react";
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, radii } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: { position: "relative" },
  viewport: { width: "100%", height: "100%", borderRadius: "inherit" },
  scrollbar: { display: "flex", touchAction: "none", padding: 1, userSelect: "none" },
  scrollbarVertical: {
    width: "0.625rem",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  scrollbarHorizontal: {
    height: "0.625rem",
    flexDirection: "column",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  thumb: { position: "relative", flex: "1 1 0%", borderRadius: radii.full, backgroundColor: colors.border },
});

function ScrollArea({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<ScrollAreaPrimitive.Root.Props>) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        {...sx([styles.viewport, focus.ring])}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollBar orientation="horizontal" />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  sx: sxProp,
  style,
  ...props
}: WithSx<ScrollAreaPrimitive.Scrollbar.Props>) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      {...props}
      {...sxState(() => [
          styles.scrollbar,
          orientation === "horizontal" ? styles.scrollbarHorizontal : styles.scrollbarVertical,
          sxProp,
        ], className, style)}
    >
      <ScrollAreaPrimitive.Thumb data-slot="scroll-area-thumb" {...sx(styles.thumb)} />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { ScrollArea, ScrollBar };
