"use client";
import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import * as stylex from "@stylexjs/stylex";

import { sxState, type WithSx } from "../../lib/stylex";
import { popupOrigin } from "../../styles/common.stylex";
import { colors, layers, radii, shadows, text } from "../../styles/tokens.stylex";

const styles = stylex.create({
  positioner: {
    zIndex: layers.floating,
    height: "var(--positioner-height)",
    width: "var(--positioner-width)",
    maxWidth: "var(--available-width)",
    transitionProperty: "top, left, right, bottom, transform",
  },
  positionerInstant: { transitionProperty: "none" },
  content: {
    position: "relative",
    display: "flex",
    width: "16rem",
    textWrap: "balance",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
    backgroundClip: "padding-box",
    padding: "1rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.textPrimary,
    boxShadow: shadows.l2,
    outline: "none",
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
  contentHidden: { scale: 0.98, opacity: 0 },
  contentInstant: { transitionDuration: "0s" },
});

function HoverCard({ ...props }: PreviewCardPrimitive.Root.Props) {
  return <PreviewCardPrimitive.Root data-slot="hover-card" {...props} />;
}

function HoverCardTrigger({
  closeDelay = 0,
  delay = 0,
  ...props
}: PreviewCardPrimitive.Trigger.Props) {
  return (
    <PreviewCardPrimitive.Trigger
      closeDelay={closeDelay}
      data-slot="hover-card-trigger"
      delay={delay}
      {...props}
    />
  );
}

function HoverCardContent({
  className,
  side = "bottom",
  sideOffset = 4,
  align = "center",
  alignOffset = 4,
  sx: sxProp,
  style,
  ...props
}: WithSx<PreviewCardPrimitive.Popup.Props> &
  Pick<
    PreviewCardPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <PreviewCardPrimitive.Portal data-slot="hover-card-portal">
      <PreviewCardPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        {...sxState<PreviewCardPrimitive.Positioner.State>(() => [styles.positioner])}
      >
        <PreviewCardPrimitive.Popup
          data-slot="hover-card-content"
          {...props}
          {...sxState<PreviewCardPrimitive.Popup.State>((state) => [
              styles.content,
              popupOrigin(state.side),
              (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
                styles.contentHidden,
              state.instant !== undefined && styles.contentInstant,
              sxProp,
            ], className, style)}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
