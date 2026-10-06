"use client";

import * as React from "react";
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import { IconX } from "@tabler/icons-react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { breakpoints, colors, layers, motion, radii, shadows, text, weights } from "../../styles/tokens.stylex";
import { Button } from "./button";
import { ScrollArea } from "./scroll-area";

type SheetSide = "right" | "left" | "top" | "bottom";
type SheetVariant = "default" | "inset";

const styles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: layers.modal,
    backgroundColor: colors.bgScrim,
    backdropFilter: "blur(4px)",
    transitionProperty: "opacity",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
  },
  backdropHidden: { opacity: 0 },

  viewport: { position: "fixed", inset: 0, zIndex: layers.modal, display: "grid" },
  viewportBottom: { gridTemplateRows: "1fr auto", paddingTop: "3rem" },
  viewportTop: { gridTemplateRows: "auto 1fr", paddingBottom: "3rem" },
  viewportLeft: { display: "flex", justifyContent: "flex-start" },
  viewportRight: { display: "flex", justifyContent: "flex-end" },
  viewportInset: { padding: { default: null, [breakpoints.sm]: "1rem" } },

  popup: {
    position: "relative",
    display: "flex",
    maxHeight: "100%",
    minHeight: 0,
    width: "100%",
    minWidth: 0,
    flexDirection: "column",
    backgroundColor: colors.bgElevated,
    backgroundClip: "padding-box",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.textPrimary,
    boxShadow: shadows.l2,
    outline: "none",
    transitionProperty: "opacity, translate",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
    willChange: "transform",
  },
  popupHidden: { opacity: 0 },
  popupInset: {
    borderRadius: { default: null, [breakpoints.sm]: radii.xl },
    borderWidth: { default: null, [breakpoints.sm]: 1 },
    borderStyle: "solid",
    borderColor: colors.borderSecondary,
  },

  sideBottom: { gridRowStart: 2, borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: colors.borderSecondary },
  sideTop: { borderBottomWidth: 1, borderBottomStyle: "solid", borderBottomColor: colors.borderSecondary },
  sideLeft: {
    width: "calc(100% - 3rem)",
    maxWidth: "28rem",
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.borderSecondary,
  },
  sideRight: {
    gridColumnStart: 2,
    width: "calc(100% - 3rem)",
    maxWidth: "28rem",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.borderSecondary,
  },

  offscreenBottom: { translate: "0 2rem" },
  offscreenTop: { translate: "0 -2rem" },
  offscreenLeft: { translate: "-2rem 0" },
  offscreenRight: { translate: "2rem 0" },

  close: { position: "absolute", insetInlineEnd: "0.75rem", top: "0.75rem" },
  header: { display: "flex", flexDirection: "column", gap: "0.125rem", padding: "1rem" },
  footer: { marginTop: "auto", display: "flex", flexDirection: "column", gap: "0.5rem", padding: "1rem" },
  footerBordered: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.borderSecondary,
    backgroundColor: colors.tintTertiary,
  },
  title: { fontSize: text.md, lineHeight: text.mdLineHeight, fontWeight: weights.medium, color: colors.textPrimary },
  description: { fontSize: text.sm, lineHeight: text.smLineHeight, color: colors.textSecondary },
  panel: { padding: "1rem", paddingTop: 0 },
  panelScroller: { minHeight: 0, flex: 1 },
});

const sideStyles = {
  bottom: styles.sideBottom,
  top: styles.sideTop,
  left: styles.sideLeft,
  right: styles.sideRight,
} satisfies Record<SheetSide, unknown>;

const offscreenStyles = {
  bottom: styles.offscreenBottom,
  top: styles.offscreenTop,
  left: styles.offscreenLeft,
  right: styles.offscreenRight,
} satisfies Record<SheetSide, unknown>;

const viewportSideStyles = {
  bottom: styles.viewportBottom,
  top: styles.viewportTop,
  left: styles.viewportLeft,
  right: styles.viewportRight,
} satisfies Record<SheetSide, unknown>;

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetBackdrop({ className, sx: sxProp, style, ...props }: WithSx<SheetPrimitive.Backdrop.Props>) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-backdrop"
      {...props}
      {...sxState<SheetPrimitive.Backdrop.State>((state) => [
          styles.backdrop,
          (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
            styles.backdropHidden,
          sxProp,
        ], className, style)}
    />
  );
}

function SheetViewport({
  className,
  side,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<SheetPrimitive.Viewport.Props> & {
  side?: SheetSide;
  variant?: SheetVariant;
}) {
  return (
    <SheetPrimitive.Viewport
      data-slot="sheet-viewport"
      {...props}
      {...sxState(() => [
          styles.viewport,
          side && viewportSideStyles[side],
          variant === "inset" && styles.viewportInset,
          sxProp,
        ], className, style)}
    />
  );
}

function SheetPopup({
  className,
  children,
  side = "right",
  variant = "default",
  showCloseButton = true,
  closeProps,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<SheetPrimitive.Popup.Props> & {
  side?: SheetSide;
  variant?: SheetVariant;
  showCloseButton?: boolean;
  closeProps?: SheetPrimitive.Close.Props;
  portalProps?: SheetPrimitive.Portal.Props;
}) {
  return (
    <SheetPortal {...portalProps}>
      <SheetBackdrop />
      <SheetViewport side={side} variant={variant}>
        <SheetPrimitive.Popup
          data-slot="sheet-popup"
          data-side={side}
          {...props}
          {...sxState<SheetPrimitive.Popup.State>((state) => {
            const transitioning =
              state.transitionStatus === "starting" || state.transitionStatus === "ending";
            return [
              styles.popup,
              sideStyles[side],
              variant === "inset" && styles.popupInset,
              transitioning && styles.popupHidden,
              transitioning && offscreenStyles[side],
              sxProp,
            ];
          }, className, style)}
        >
          {children}
          {showCloseButton && (
            <SheetPrimitive.Close
              aria-label="Close"
              data-slot="sheet-close"
              {...sx(styles.close)}
              render={<Button size="icon-2xs" variant="ghost" />}
              {...closeProps}
            >
              <IconX />
            </SheetPrimitive.Close>
          )}
        </SheetPrimitive.Popup>
      </SheetViewport>
    </SheetPortal>
  );
}

function SheetHeader({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }) {
  const defaultProps = {
    ...sx([styles.header, sxProp], className),
    "data-slot": "sheet-header",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function SheetFooter({
  className,
  variant = "bare",
  render,
  sx: sxProp,
  style,
  ...props
}: useRender.ComponentProps<"div"> & {
  variant?: "default" | "bare";
  sx?: SxProp;
}) {
  const defaultProps = {
    ...sx([styles.footer, variant === "default" && styles.footerBordered, sxProp], className, style),
    "data-slot": "sheet-footer",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function SheetTitle({ className, sx: sxProp, style, ...props }: WithSx<SheetPrimitive.Title.Props>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      {...props}
      {...sxState(() => [styles.title, sxProp], className, style)}
    />
  );
}

function SheetDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<SheetPrimitive.Description.Props>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      {...props}
      {...sxState(() => [styles.description, sxProp], className, style)}
    />
  );
}

function SheetPanel({
  className,
  scrollFade: _scrollFade = true,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
  sx?: SxProp;
}) {
  const defaultProps = {
    ...sx([styles.panel, sxProp], className),
    "data-slot": "sheet-panel",
  } as React.ComponentProps<"div">;

  return (
    <ScrollArea sx={styles.panelScroller}>
      {useRender({
        defaultTagName: "div",
        props: mergeProps<"div">(defaultProps, props),
        render,
      })}
    </ScrollArea>
  );
}

const SheetContent = SheetPopup;
const SheetOverlay = SheetBackdrop;

export {
  Sheet,
  SheetBackdrop,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetPanel,
  SheetPopup,
  SheetPortal,
  SheetPrimitive,
  SheetTitle,
  SheetTrigger,
  SheetViewport,
};
