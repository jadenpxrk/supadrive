import * as React from "react";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { dialogSurface } from "../../styles/dialog-surface.stylex";
import { Button } from "./button";

export const AlertDialogCreateHandle: typeof AlertDialogPrimitive.createHandle =
  AlertDialogPrimitive.createHandle;

export const AlertDialog: typeof AlertDialogPrimitive.Root =
  AlertDialogPrimitive.Root;

export const AlertDialogPortal: typeof AlertDialogPrimitive.Portal =
  AlertDialogPrimitive.Portal;

export function AlertDialogTrigger(
  props: AlertDialogPrimitive.Trigger.Props,
): React.ReactElement {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  );
}

export function AlertDialogBackdrop({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AlertDialogPrimitive.Backdrop.Props>): React.ReactElement {
  return (
    <AlertDialogPrimitive.Backdrop
      data-slot="alert-dialog-backdrop"
      {...props}
      {...sxState<AlertDialogPrimitive.Backdrop.State>((state) => [
          dialogSurface.backdrop,
          (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
            dialogSurface.backdropHidden,
          sxProp,
        ], className, style)}
    />
  );
}

export const AlertDialogOverlay = AlertDialogBackdrop;

export function AlertDialogViewport({
  className,
  bottomStickOnMobile = false,
  sx: sxProp,
  style,
  ...props
}: WithSx<AlertDialogPrimitive.Viewport.Props> & {
  bottomStickOnMobile?: boolean;
}): React.ReactElement {
  return (
    <AlertDialogPrimitive.Viewport
      data-slot="alert-dialog-viewport"
      {...props}
      {...sxState(() => [
          dialogSurface.viewport,
          dialogSurface.viewportCenter,
          bottomStickOnMobile && dialogSurface.viewportBottomStick,
          sxProp,
        ], className, style)}
    />
  );
}

export function AlertDialogPopup({
  className,
  bottomStickOnMobile = true,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<AlertDialogPrimitive.Popup.Props> & {
  bottomStickOnMobile?: boolean;
  portalProps?: AlertDialogPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <AlertDialogPortal {...portalProps}>
      <AlertDialogBackdrop />
      <AlertDialogViewport
        data-bottom-stick-on-mobile={bottomStickOnMobile}
        bottomStickOnMobile={bottomStickOnMobile}
      >
        <AlertDialogPrimitive.Popup
          data-slot="alert-dialog-popup"
          data-bottom-stick-on-mobile={bottomStickOnMobile}
          {...props}
          {...sxState<AlertDialogPrimitive.Popup.State>((state) => {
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
        />
      </AlertDialogViewport>
    </AlertDialogPortal>
  );
}

export const AlertDialogContent = AlertDialogPopup;

export function AlertDialogHeader({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return (
    <div
      data-slot="alert-dialog-header"
      {...props}
      {...sx([dialogSurface.header, sxProp], className, style)}
    />
  );
}

export function AlertDialogFooter({
  className,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  variant?: "default" | "bare";
}): React.ReactElement {
  return (
    <div
      data-slot="alert-dialog-footer"
      {...props}
      {...sx([dialogSurface.footer, variant === "bare" && dialogSurface.panel, sxProp], className, style)}
    />
  );
}

export function AlertDialogTitle({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AlertDialogPrimitive.Title.Props>): React.ReactElement {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      {...props}
      {...sxState(() => [dialogSurface.title, sxProp], className, style)}
    />
  );
}

export function AlertDialogDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AlertDialogPrimitive.Description.Props>): React.ReactElement {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      {...props}
      {...sxState(() => [dialogSurface.description, sxProp], className, style)}
    />
  );
}

export function AlertDialogAction({
  ...props
}: React.ComponentProps<typeof Button>) {
  return <Button data-slot="alert-dialog-action" {...props} />;
}

export function AlertDialogCancel({
  className,
  variant = "outline",
  size = "default",
  ...props
}: AlertDialogPrimitive.Close.Props &
  Pick<
    React.ComponentProps<typeof Button>,
    "variant" | "size"
  >): React.ReactElement {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-cancel"
      className={className}
      render={<Button variant={variant} size={size} />}
      {...props}
    />
  );
}

export function AlertDialogClose(
  props: AlertDialogPrimitive.Close.Props,
): React.ReactElement {
  return (
    <AlertDialogPrimitive.Close data-slot="alert-dialog-close" {...props} />
  );
}

export { AlertDialogPrimitive };
