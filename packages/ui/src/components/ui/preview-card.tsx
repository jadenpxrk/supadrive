"use client";

import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import * as stylex from "@stylexjs/stylex";
import type React from "react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { popupOrigin } from "../../styles/common.stylex";
import { colors, layers, radii, shadows, text } from "../../styles/tokens.stylex";

const styles = stylex.create({
  positioner: { zIndex: layers.floating },
  popup: {
    position: "relative",
    display: "flex",
    width: "16rem",
    textWrap: "balance",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.popover,
    backgroundClip: "padding-box",
    padding: "1rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.popoverForeground,
    boxShadow: shadows.l3,
    transitionProperty: "scale, opacity",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  popupHidden: { scale: 0.98, opacity: 0 },
});

export const PreviewCard: typeof PreviewCardPrimitive.Root =
  PreviewCardPrimitive.Root;

export function PreviewCardTrigger({
  ...props
}: PreviewCardPrimitive.Trigger.Props): React.ReactElement {
  return (
    <PreviewCardPrimitive.Trigger data-slot="preview-card-trigger" {...props} />
  );
}

export function PreviewCardPopup({
  className,
  children,
  align = "center",
  sideOffset = 4,
  anchor,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<PreviewCardPrimitive.Popup.Props> & {
  align?: PreviewCardPrimitive.Positioner.Props["align"];
  sideOffset?: PreviewCardPrimitive.Positioner.Props["sideOffset"];
  anchor?: PreviewCardPrimitive.Positioner.Props["anchor"];
  portalProps?: PreviewCardPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <PreviewCardPrimitive.Portal {...portalProps}>
      <PreviewCardPrimitive.Positioner
        align={align}
        anchor={anchor}
        data-slot="preview-card-positioner"
        sideOffset={sideOffset}
        {...sx(styles.positioner)}
      >
        <PreviewCardPrimitive.Popup
          data-slot="preview-card-content"
          {...props}
          {...sxState<PreviewCardPrimitive.Popup.State>((state) => [
              styles.popup,
              popupOrigin(state.side),
              (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
                styles.popupHidden,
              sxProp,
            ], className, style)}
        >
          {children}
        </PreviewCardPrimitive.Popup>
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export {
  PreviewCardPrimitive,
};
