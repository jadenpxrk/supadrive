import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { popupOrigin } from "../../styles/common.stylex";
import { colors, layers, radii, shadows, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  positioner: { zIndex: layers.floating, isolation: "isolate" },
  content: {
    position: "relative",
    zIndex: layers.floating,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.floating,
    backgroundClip: "padding-box",
    padding: "0.25rem",
    color: colors.floatingForeground,
    boxShadow: shadows.l4,
    outline: "none",
    opacity: 1,
    transitionDuration: "0ms",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      zIndex: 0,
      borderRadius: "calc(0.5rem - 1px)",
      backgroundColor: colors.floating,
    },
  },
  sm: { width: "14rem" },
  default: { width: "18rem" },
  lg: { width: "20rem" },
  header: { display: "flex", flexDirection: "column", gap: "0.125rem", fontSize: text.sm, lineHeight: text.smLineHeight },
  title: { fontWeight: weights.medium },
  description: { color: colors.mutedForeground },
});

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<PopoverPrimitive.Popup.Props> &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  > & {
    size?: "sm" | "default" | "lg";
  }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        {...sx(styles.positioner)}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          {...props}
          {...sxState<PopoverPrimitive.Popup.State>((state) => [styles.content, styles[size], popupOrigin(state.side), sxProp], className, { ...style, opacity: 1 })}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function PopoverHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="popover-header" {...props} {...sx([styles.header, sxProp], className, style)} />;
}

function PopoverTitle({ className, sx: sxProp, style, ...props }: WithSx<PopoverPrimitive.Title.Props>) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      {...props}
      {...sxState(() => [styles.title, sxProp], className, style)}
    />
  );
}

function PopoverDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<PopoverPrimitive.Description.Props>) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      {...props}
      {...sxState(() => [styles.description, sxProp], className, style)}
    />
  );
}

export {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
