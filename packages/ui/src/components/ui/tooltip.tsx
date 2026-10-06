import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { popupOrigin } from "../../styles/common.stylex";
import { colors, layers, radii, shadows, text } from "../../styles/tokens.stylex";

const styles = stylex.create({
  positioner: {
    zIndex: layers.floating,
    isolation: "isolate",
    height: "var(--positioner-height)",
    width: "var(--positioner-width)",
    maxWidth: "var(--available-width)",
  },
  positionerHidden: { visibility: "hidden" },
  popup: {
    position: "relative",
    display: "flex",
    height: "var(--popup-height, auto)",
    width: "var(--popup-width, auto)",
    alignItems: "center",
    gap: "0.375rem",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.foreground,
    backgroundClip: "padding-box",
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.background,
    boxShadow: shadows.l2,
    outline: "none",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: "calc(0.375rem - 1px)",
      boxShadow: shadows.innerHighlight,
    },
    transitionProperty: "transform, opacity",
    transitionDuration: "75ms",
    willChange: "transform",
  },
  popupHidden: { transform: "scale(.96)", opacity: 0 },
  popupInstant: { transitionDuration: "0s" },
  viewport: { position: "relative", width: "100%", height: "100%", overflow: "clip" },
  viewportInstant: { transitionProperty: "none" },
});

const TooltipCreateHandle: typeof TooltipPrimitive.createHandle =
  TooltipPrimitive.createHandle;

function TooltipProvider({
  delay = 0,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delay={delay}
      {...props}
    />
  );
}

function Tooltip({ ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger(
  props: TooltipPrimitive.Trigger.Props,
): React.ReactElement {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipPopup({
  className,
  side = "top",
  sideOffset = 4,
  align = "center",
  alignOffset = 0,
  anchor,
  children,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<TooltipPrimitive.Popup.Props> &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "anchor" | "side" | "sideOffset"
  > & {
    portalProps?: TooltipPrimitive.Portal.Props;
  }): React.ReactElement {
  return (
    <TooltipPrimitive.Portal {...portalProps}>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        side={side}
        sideOffset={sideOffset}
        data-slot="tooltip-positioner"
        {...sxState<TooltipPrimitive.Positioner.State>((state) => [
          styles.positioner,
          state.anchorHidden && styles.positionerHidden,
        ])}
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-popup"
          {...props}
          {...sxState<TooltipPrimitive.Popup.State>((state) => [
              styles.popup,
              popupOrigin(state.side),
              (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
                styles.popupHidden,
              state.instant !== undefined && styles.popupInstant,
              sxProp,
            ], className, style)}
        >
          <TooltipPrimitive.Viewport data-slot="tooltip-viewport" {...sx(styles.viewport)}>
            {children}
          </TooltipPrimitive.Viewport>
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

const TooltipContent = TooltipPopup;

export {
  Tooltip,
  TooltipTrigger,
  TooltipPopup,
  TooltipContent,
  TooltipProvider,
  TooltipCreateHandle,
};
