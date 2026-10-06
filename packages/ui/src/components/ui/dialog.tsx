import { IconX } from "@tabler/icons-react";
import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { iconHost, icons } from "../../styles/common.stylex";
import { dialogSurface } from "../../styles/dialog-surface.stylex";
import { Button } from "./button";

export const DialogCreateHandle: typeof DialogPrimitive.createHandle =
  DialogPrimitive.createHandle;

export const Dialog: typeof DialogPrimitive.Root = DialogPrimitive.Root;

export const DialogPortal: typeof DialogPrimitive.Portal =
  DialogPrimitive.Portal;

export function DialogTrigger({
  className,
  style,
  ...props
}: DialogPrimitive.Trigger.Props): React.ReactElement {
  return (
    <DialogPrimitive.Trigger
      data-slot="dialog-trigger"
      {...props}
      {...sxState(() => dialogSurface.trigger, className, style)}
    />
  );
}

export function DialogClose({
  className,
  ...props
}: DialogPrimitive.Close.Props): React.ReactElement {
  return (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      className={className}
      {...props}
    />
  );
}

export function DialogOverlay({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DialogPrimitive.Backdrop.Props>): React.ReactElement {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      {...props}
      {...sxState<DialogPrimitive.Backdrop.State>((state) => [
          dialogSurface.backdrop,
          (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
            dialogSurface.backdropHidden,
          sxProp,
        ], className, style)}
    />
  );
}

export const DialogBackdrop = DialogOverlay;

export function DialogViewport({
  className,
  placement = "center",
  bottomStickOnMobile = false,
  sx: sxProp,
  style,
  ...props
}: WithSx<DialogPrimitive.Viewport.Props> & {
  placement?: "center" | "top";
  bottomStickOnMobile?: boolean;
}): React.ReactElement {
  return (
    <DialogPrimitive.Viewport
      data-slot="dialog-viewport"
      {...props}
      {...sxState(() => [
          dialogSurface.viewport,
          placement === "top" ? dialogSurface.viewportTop : dialogSurface.viewportCenter,
          bottomStickOnMobile && dialogSurface.viewportBottomStick,
          sxProp,
        ], className, style)}
    />
  );
}

type DialogContentProps = WithSx<DialogPrimitive.Popup.Props> & {
  showCloseButton?: boolean;
  disableAutoFocus?: boolean;
  bottomStickOnMobile?: boolean;
  placement?: "center" | "top";
  closeProps?: DialogPrimitive.Close.Props;
  overlayProps?: DialogPrimitive.Backdrop.Props;
  portalProps?: DialogPrimitive.Portal.Props;
};

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  disableAutoFocus = true,
  bottomStickOnMobile = true,
  placement = "center",
  closeProps,
  overlayProps,
  portalProps,
  initialFocus,
  sx: sxProp,
  style,
  ...props
}: DialogContentProps): React.ReactElement {
  return (
    <DialogPortal {...portalProps}>
      <DialogOverlay {...overlayProps} />
      <DialogViewport
        data-bottom-stick-on-mobile={bottomStickOnMobile}
        bottomStickOnMobile={bottomStickOnMobile}
        placement={placement}
      >
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          data-bottom-stick-on-mobile={bottomStickOnMobile}
          initialFocus={initialFocus ?? (disableAutoFocus ? false : undefined)}
          {...props}
          {...sxState<DialogPrimitive.Popup.State>((state) => {
            const transitioning =
              state.transitionStatus === "starting" || state.transitionStatus === "ending";
            return [
              dialogSurface.content,
              bottomStickOnMobile && dialogSurface.contentBottomStick,
              state.nestedDialogOpen && dialogSurface.contentDimmed,
              transitioning && dialogSurface.contentHidden,
              transitioning && bottomStickOnMobile && dialogSurface.contentBottomStickHidden,
              sxProp,
            ];
          }, className, style)}
        >
          {children}
          {showCloseButton ? (
            <DialogPrimitive.Close
              aria-label="Close"
              data-slot="dialog-close"
              render={<Button size="icon-2xs" variant="ghost" />}
              {...iconHost}
              {...sx([dialogSurface.close, icons.sm])}
              {...closeProps}
            >
              <IconX />
            </DialogPrimitive.Close>
          ) : null}
        </DialogPrimitive.Popup>
      </DialogViewport>
    </DialogPortal>
  );
}

export function DialogHeader({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return (
    <div
      data-slot="dialog-header"
      data-dialog-section="true"
      {...props}
      {...sx([dialogSurface.header, sxProp], className, style)}
    />
  );
}

export function DialogFooter({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return (
    <div
      data-slot="dialog-footer"
      data-dialog-section="true"
      {...props}
      {...sx([dialogSurface.footer, sxProp], className, style)}
    />
  );
}

export function DialogTitle({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DialogPrimitive.Title.Props>): React.ReactElement {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      {...props}
      {...sxState(() => [dialogSurface.title, sxProp], className, style)}
    />
  );
}

export function DialogDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DialogPrimitive.Description.Props>): React.ReactElement {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      {...props}
      {...sxState(() => [dialogSurface.description, sxProp], className, style)}
    />
  );
}

export function DialogPanel({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return (
    <div
      data-slot="dialog-panel"
      data-dialog-section="true"
      {...props}
      {...sx([dialogSurface.panel, sxProp], className, style)}
    >
      {children}
    </div>
  );
}

export { DialogPrimitive, DialogContent as DialogPopup };
