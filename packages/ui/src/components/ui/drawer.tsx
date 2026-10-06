"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { mergeProps } from "@base-ui/react/merge-props";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import { ChevronRightIcon, XIcon } from "lucide-react";
import type React from "react";
import { createContext, useContext } from "react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons } from "../../styles/common.stylex";
import { breakpoints, colors, layers, radii, shadows, text, weights } from "../../styles/tokens.stylex";
import { Button } from "./button";
import { ScrollArea } from "./scroll-area";

type DrawerPosition = "right" | "left" | "top" | "bottom";

const DrawerContext: React.Context<{ position: DrawerPosition }> =
  createContext<{ position: DrawerPosition }>({
    position: "bottom",
  });

const directionMap: Record<
  DrawerPosition,
  DrawerPrimitive.Root.Props["swipeDirection"]
> = {
  bottom: "down",
  left: "left",
  right: "right",
  top: "up",
};

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

const styles = stylex.create({
  swipeArea: { position: "fixed", zIndex: layers.modal, touchAction: "none" },
  swipeBottom: { insetInline: 0, bottom: 0, height: "2rem" },
  swipeTop: { insetInline: 0, top: 0, height: "2rem" },
  swipeLeft: { insetBlock: 0, left: 0, width: "2rem" },
  swipeRight: { insetBlock: 0, right: 0, width: "2rem" },

  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: layers.modal,
    backgroundColor: colors.bgScrim,
    backdropFilter: "blur(4px)",
    transitionProperty: "opacity",
    transitionDuration: "450ms",
    transitionTimingFunction: EASE,
  },
  backdropHidden: { opacity: 0 },

  viewport: {
    position: "fixed",
    inset: 0,
    zIndex: layers.modal,
    touchAction: "none",
    "--bleed": "3rem",
    "--inset": "0rem",
  },
  viewportBottom: { display: "grid", gridTemplateRows: "1fr auto", paddingTop: "3rem" },
  viewportTop: { display: "grid", gridTemplateRows: "auto 1fr", paddingBottom: "3rem" },
  viewportLeft: { display: "flex", justifyContent: "flex-start" },
  viewportRight: { display: "flex", justifyContent: "flex-end" },
  viewportInset: {
    "--inset": { default: "0rem", [breakpoints.sm]: "1rem" },
    paddingInline: "var(--inset)",
  },
  viewportInsetTop: { paddingTop: "var(--inset)" },
  viewportInsetBottom: { paddingBottom: "var(--inset)" },

  popup: {
    position: "relative",
    display: "flex",
    maxHeight: "100%",
    minHeight: 0,
    width: "100%",
    minWidth: 0,
    translate: "0 0",
    flexDirection: "column",
    backgroundColor: colors.bgElevated,
    backgroundClip: "padding-box",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.textPrimary,
    boxShadow: shadows.l2,
    outline: "none",
    transitionProperty: "translate, box-shadow, height, background-color",
    transitionDuration: "450ms",
    transitionTimingFunction: EASE,
    willChange: "transform",
  },
  popupTransitioning: { boxShadow: "0 0 transparent" },

  sideBottom: {
    gridRowStart: 2,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.borderSecondary,
  },
  sideTop: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSecondary,
  },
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

  offscreenBottom: { translate: "0 100%" },
  offscreenTop: { translate: "0 -100%" },
  offscreenLeft: { translate: "-100% 0" },
  offscreenRight: { translate: "100% 0" },

  roundedBottom: { borderStartStartRadius: radii.xl2, borderStartEndRadius: radii.xl2 },
  roundedTop: { borderEndStartRadius: radii.xl2, borderEndEndRadius: radii.xl2 },
  roundedLeft: { borderStartEndRadius: radii.xl2, borderEndEndRadius: radii.xl2 },
  roundedRight: { borderStartStartRadius: radii.xl2, borderEndStartRadius: radii.xl2 },
  popupInset: {
    borderRadius: { default: null, [breakpoints.sm]: radii.xl2 },
    borderWidth: { default: null, [breakpoints.sm]: 1 },
    borderStyle: "solid",
    borderColor: colors.borderSecondary,
  },
  barPadBottom: { paddingTop: "0.5rem" },
  barPadTop: { paddingBottom: "0.5rem" },
  barPadLeft: { paddingInlineEnd: "0.5rem" },
  barPadRight: { paddingInlineStart: "0.5rem" },

  close: { position: "absolute", insetInlineEnd: "0.5rem", top: "0.5rem" },
  header: { display: "flex", flexDirection: "column", gap: "0.125rem", padding: "1rem" },
  noSelect: { cursor: "default" },
  footer: {
    marginTop: "auto",
    display: "flex",
    flexDirection: { default: "column", [breakpoints.sm]: "row" },
    justifyContent: { default: null, [breakpoints.sm]: "flex-end" },
    gap: "0.5rem",
    padding: "1rem",
  },
  footerBordered: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.borderSecondary,
    backgroundColor: colors.tintTertiary,
  },
  title: { fontSize: text.md, lineHeight: text.mdLineHeight, fontWeight: weights.medium, color: colors.textPrimary },
  description: { fontSize: text.nav, lineHeight: text.navLineHeight, color: colors.textSecondary },
  panel: { padding: "1rem" },
  panelScroller: { touchAction: "auto" },

  bar: {
    position: "absolute",
    display: "flex",
    touchAction: "none",
    alignItems: "center",
    justifyContent: "center",
    padding: "0.75rem",
    "::before": { content: "''", borderRadius: radii.full, backgroundColor: colors.tintPrimary },
  },
  barHorizontal: {
    insetBlock: 0,
    "::before": { content: "''", height: "3rem", width: "0.25rem" },
  },
  barVertical: {
    insetInline: 0,
    "::before": { content: "''", height: "0.25rem", width: "3rem" },
  },
  barTop: { bottom: 0 },
  barBottom: { top: 0 },
  barLeft: { right: 0 },
  barRight: { left: 0 },

  menu: { margin: "-0.5rem", display: "flex", flexDirection: "column" },
  menuRow: {
    display: "flex",
    minHeight: { default: "2.25rem", [breakpoints.sm]: "2rem" },
    width: "100%",
    cursor: "default",
    userSelect: "none",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: radii.sm,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover": colors.accent },
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: { default: colors.foreground, ":hover": colors.accentForeground },
    outline: "none",
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.64 },
  },
  menuRowDestructive: { color: colors.destructiveForeground },
  menuGridRow: { display: "grid" },
  menuGridCheck: { gridTemplateColumns: "1rem 1fr", paddingInlineEnd: "1rem" },
  menuGridSwitch: { gridTemplateColumns: "1fr auto", gap: "1rem", paddingInlineEnd: "0.375rem" },
  menuSeparator: { marginInline: "0.5rem", marginBlock: "0.25rem", height: 1, backgroundColor: colors.border },
  menuGroup: { display: "flex", flexDirection: "column" },
  menuGroupLabel: {
    paddingInline: "0.5rem",
    paddingBlock: "0.375rem",
    fontSize: text.caption,
    lineHeight: text.captionLineHeight,
    fontWeight: weights.medium,
    color: colors.textSecondary,
  },
  triggerChevron: { marginInlineStart: "auto", marginInlineEnd: "-0.125rem", opacity: 0.8 },

  colStart1: { gridColumnStart: 1 },
  colStart2: { gridColumnStart: 2 },
  switchTrack: {
    gridColumnStart: 2,
    display: "inline-flex",
    height: "calc(var(--thumb-size) + 2px)",
    width: "calc(var(--thumb-size) * 2 - 2px)",
    flexShrink: 0,
    alignItems: "center",
    borderRadius: radii.full,
    padding: 1,
    outline: "none",
    backgroundColor: colors.input,
    "--thumb-size": { default: "1rem", [breakpoints.sm]: "0.75rem" },
  },
  switchTrackChecked: { backgroundColor: colors.primary },
  switchThumb: {
    pointerEvents: "none",
    display: "block",
    aspectRatio: 1,
    height: "100%",
    transformOrigin: "left",
    borderRadius: "var(--thumb-size)",
    backgroundColor: colors.background,
    boxShadow: shadows.l1,
  },
  switchThumbChecked: {
    transform: "translateX(calc(var(--thumb-size) - 4px))",
    transformOrigin: "var(--thumb-size) 50%",
  },
});

const sideStyles = {
  bottom: styles.sideBottom,
  top: styles.sideTop,
  left: styles.sideLeft,
  right: styles.sideRight,
} as const;

const offscreenStyles = {
  bottom: styles.offscreenBottom,
  top: styles.offscreenTop,
  left: styles.offscreenLeft,
  right: styles.offscreenRight,
} as const;

const roundedStyles = {
  bottom: styles.roundedBottom,
  top: styles.roundedTop,
  left: styles.roundedLeft,
  right: styles.roundedRight,
} as const;

const barPadStyles = {
  bottom: styles.barPadBottom,
  top: styles.barPadTop,
  left: styles.barPadLeft,
  right: styles.barPadRight,
} as const;

const viewportSideStyles = {
  bottom: styles.viewportBottom,
  top: styles.viewportTop,
  left: styles.viewportLeft,
  right: styles.viewportRight,
} as const;

const swipeAreaStyles = {
  bottom: styles.swipeBottom,
  top: styles.swipeTop,
  left: styles.swipeLeft,
  right: styles.swipeRight,
} as const;

const barSideStyles = {
  top: styles.barTop,
  bottom: styles.barBottom,
  left: styles.barLeft,
  right: styles.barRight,
} as const;

const checkIcon = (
  <svg
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M5.252 12.7 10.2 18.63 18.748 5.37" />
  </svg>
);

const DrawerCreateHandle: typeof DrawerPrimitive.createHandle =
  DrawerPrimitive.createHandle;

function Drawer({
  swipeDirection,
  position = "bottom",
  ...props
}: DrawerPrimitive.Root.Props & {
  position?: DrawerPosition;
}): React.ReactElement {
  return (
    <DrawerContext.Provider value={{ position }}>
      <DrawerPrimitive.Root
        swipeDirection={swipeDirection ?? directionMap[position]}
        {...props}
      />
    </DrawerContext.Provider>
  );
}

const DrawerPortal: typeof DrawerPrimitive.Portal = DrawerPrimitive.Portal;

function DrawerTrigger(
  props: DrawerPrimitive.Trigger.Props,
): React.ReactElement {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose(props: DrawerPrimitive.Close.Props): React.ReactElement {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerSwipeArea({
  className,
  position: positionProp,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.SwipeArea.Props> & {
  position?: DrawerPosition;
}): React.ReactElement {
  const { position: contextPosition } = useContext(DrawerContext);
  const position = positionProp ?? contextPosition;

  return (
    <DrawerPrimitive.SwipeArea
      data-slot="drawer-swipe-area"
      {...props}
      {...sxState(() => [styles.swipeArea, swipeAreaStyles[position], sxProp], className, style)}
    />
  );
}

function DrawerBackdrop({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Backdrop.Props>): React.ReactElement {
  return (
    <DrawerPrimitive.Backdrop
      data-slot="drawer-backdrop"
      {...props}
      {...sxState<DrawerPrimitive.Backdrop.State>((state) => [
          styles.backdrop,
          (state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
            styles.backdropHidden,
          sxProp,
        ], className, style)}
    />
  );
}

function DrawerViewport({
  className,
  position = "bottom",
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Viewport.Props> & {
  position?: DrawerPosition;
  variant?: "default" | "straight" | "inset";
}): React.ReactElement {
  return (
    <DrawerPrimitive.Viewport
      data-slot="drawer-viewport"
      {...props}
      {...sxState(() => [
          styles.viewport,
          viewportSideStyles[position],
          variant === "inset" && styles.viewportInset,
          variant === "inset" && position !== "bottom" && styles.viewportInsetTop,
          variant === "inset" && position !== "top" && styles.viewportInsetBottom,
          sxProp,
        ], className, style)}
    />
  );
}

function DrawerPopup({
  className,
  children,
  showCloseButton = false,
  position: positionProp,
  variant = "default",
  showBar = false,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Popup.Props> & {
  showCloseButton?: boolean;
  position?: DrawerPosition;
  variant?: "default" | "straight" | "inset";
  showBar?: boolean;
  portalProps?: DrawerPrimitive.Portal.Props;
}): React.ReactElement {
  const { position: contextPosition } = useContext(DrawerContext);
  const position = positionProp ?? contextPosition;

  return (
    <DrawerPortal {...portalProps}>
      <DrawerBackdrop />
      <DrawerViewport position={position} variant={variant}>
        <DrawerPrimitive.Popup
          data-slot="drawer-popup"
          data-position={position}
          data-variant={variant}
          {...props}
          {...sxState<DrawerPrimitive.Popup.State>((state) => {
            const transitioning =
              state.transitionStatus === "starting" || state.transitionStatus === "ending";
            return [
              styles.popup,
              sideStyles[position],
              variant !== "straight" && roundedStyles[position],
              variant === "inset" && styles.popupInset,
              showBar && barPadStyles[position],
              transitioning && styles.popupTransitioning,
              transitioning && offscreenStyles[position],
              sxProp,
            ];
          }, className, style)}
        >
          {children}
          {showCloseButton && (
            <DrawerPrimitive.Close
              aria-label="Close"
              {...sx(styles.close)}
              render={<Button size="icon-2xs" variant="ghost" />}
            >
              <XIcon />
            </DrawerPrimitive.Close>
          )}
          {showBar && <DrawerBar />}
        </DrawerPrimitive.Popup>
      </DrawerViewport>
    </DrawerPortal>
  );
}

function DrawerHeader({
  className,
  allowSelection = false,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & {
  allowSelection?: boolean;
  sx?: SxProp;
}): React.ReactElement {
  const defaultProps = {
    ...sx([styles.header, !allowSelection && styles.noSelect, sxProp], className),
    "data-slot": "drawer-header",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });
}

function DrawerFooter({
  className,
  variant = "bare",
  allowSelection = true,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & {
  variant?: "default" | "bare";
  allowSelection?: boolean;
  sx?: SxProp;
}): React.ReactElement {
  const defaultProps = {
    ...sx(
      [
        styles.footer,
        !allowSelection && styles.noSelect,
        variant === "default" && styles.footerBordered,
        sxProp,
      ],
      className,
    ),
    "data-slot": "drawer-footer",
    "data-variant": variant,
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });
}

function DrawerTitle({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Title.Props>): React.ReactElement {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      {...props}
      {...sxState(() => [styles.title, sxProp], className, style)}
    />
  );
}

function DrawerDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Description.Props>): React.ReactElement {
  return (
    <DrawerPrimitive.Description
      data-slot="drawer-description"
      {...props}
      {...sxState(() => [styles.description, sxProp], className, style)}
    />
  );
}

function DrawerPanel({
  className,
  scrollFade: _scrollFade,
  scrollable = true,
  allowSelection = true,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
  scrollable?: boolean;
  allowSelection?: boolean;
  sx?: SxProp;
}): React.ReactElement {
  const defaultProps = {
    ...sx([styles.panel, !allowSelection && styles.noSelect, sxProp], className),
    "data-slot": "drawer-panel",
  } as React.ComponentProps<"div">;

  const content = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render: allowSelection ? <DrawerContent render={render} /> : render,
  });

  if (scrollable) {
    return <ScrollArea sx={styles.panelScroller}>{content}</ScrollArea>;
  }

  return content;
}

function DrawerBar({
  className,
  position: positionProp,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & {
  position?: DrawerPosition;
  sx?: SxProp;
}): React.ReactElement {
  const { position: contextPosition } = useContext(DrawerContext);
  const position = positionProp ?? contextPosition;
  const horizontal = position === "left" || position === "right";
  const defaultProps = {
    "aria-hidden": true as const,
    ...sx(
      [
        styles.bar,
        horizontal ? styles.barHorizontal : styles.barVertical,
        barSideStyles[position],
        sxProp,
      ],
      className,
    ),
    "data-slot": "drawer-bar",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

const DrawerContent: typeof DrawerPrimitive.Content = DrawerPrimitive.Content;

function DrawerMenu({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"nav"> & { sx?: SxProp }): React.ReactElement {
  const defaultProps = {
    ...sx([styles.menu, sxProp], className),
    "data-slot": "drawer-menu",
  } as React.ComponentProps<"nav">;

  return useRender({
    defaultTagName: "nav",
    props: mergeProps<"nav">(defaultProps, props),
    render,
  });
}

function DrawerMenuItem({
  className,
  variant = "default",
  render,
  disabled,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"button"> & {
  variant?: "default" | "destructive";
  sx?: SxProp;
}): React.ReactElement {
  const defaultProps = {
    ...sx(
      [
        styles.menuRow,
        icons.menu,
        variant === "destructive" && styles.menuRowDestructive,
        sxProp,
      ],
      className,
    ),
    ...iconHost,
    "data-slot": "drawer-menu-item",
    "data-variant": variant,
    disabled,
    type: "button" as const,
  } as React.ComponentProps<"button">;

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

function DrawerMenuSeparator({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }): React.ReactElement {
  const defaultProps = {
    ...sx([styles.menuSeparator, sxProp], className),
    "data-slot": "drawer-menu-separator",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function DrawerMenuGroup({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }): React.ReactElement {
  const defaultProps = {
    ...sx([styles.menuGroup, sxProp], className),
    "data-slot": "drawer-menu-group",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function DrawerMenuGroupLabel({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }): React.ReactElement {
  const defaultProps = {
    ...sx([styles.menuGroupLabel, sxProp], className),
    "data-slot": "drawer-menu-group-label",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

function DrawerMenuTrigger({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<DrawerPrimitive.Trigger.Props>): React.ReactElement {
  return (
    <DrawerTrigger
      {...iconHost}
      data-slot="drawer-menu-trigger"
      {...props}
      {...sxState(() => [styles.menuRow, icons.menu, sxProp], className, style)}
    >
      {children}
      <ChevronRightIcon {...sx(styles.triggerChevron)} data-sds-icon-keep-size="" />
    </DrawerTrigger>
  );
}

function DrawerMenuCheckboxItem({
  className,
  children,
  checked,
  defaultChecked,
  onCheckedChange,
  variant = "default",
  disabled,
  render,
  sx: sxProp,
  style,
  ...props
}: WithSx<CheckboxPrimitive.Root.Props> & {
  variant?: "default" | "switch";
  render?: React.ReactElement;
}): React.ReactElement {
  return (
    <CheckboxPrimitive.Root
      checked={checked}
      {...iconHost}
      data-slot="drawer-menu-checkbox-item"
      defaultChecked={defaultChecked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      render={render}
      {...props}
      {...sxState<CheckboxPrimitive.Root.State>((state) => [
          styles.menuRow,
          styles.menuGridRow,
          icons.menu,
          variant === "switch" ? styles.menuGridSwitch : styles.menuGridCheck,
          state.disabled && styles.noSelect,
          sxProp,
        ], className, style)}
    >
      {variant === "switch" ? (
        <>
          <span {...sx(styles.colStart1)}>{children}</span>
          <CheckboxPrimitive.Indicator
            {...sxState<CheckboxPrimitive.Indicator.State>((state) => [
              styles.switchTrack,
              focus.ring,
              state.checked && styles.switchTrackChecked,
            ])}
            keepMounted
            render={(indicatorProps, state) => (
              <span {...indicatorProps}>
                <span {...sx([styles.switchThumb, state.checked && styles.switchThumbChecked])} />
              </span>
            )}
          />
        </>
      ) : (
        <>
          <CheckboxPrimitive.Indicator {...sx(styles.colStart1)}>
            {checkIcon}
          </CheckboxPrimitive.Indicator>
          <span {...sx(styles.colStart2)}>{children}</span>
        </>
      )}
    </CheckboxPrimitive.Root>
  );
}

function DrawerMenuRadioGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<RadioGroupPrimitive.Props>): React.ReactElement {
  return (
    <RadioGroupPrimitive
      data-slot="drawer-menu-radio-group"
      {...props}
      {...sxState(() => [styles.menuGroup, sxProp], className, style)}
    />
  );
}

function DrawerMenuRadioItem({
  className,
  children,
  value,
  disabled,
  render,
  sx: sxProp,
  style,
  ...props
}: WithSx<RadioPrimitive.Root.Props> & {
  value: string;
  render?: React.ReactElement;
}): React.ReactElement {
  return (
    <RadioPrimitive.Root
      {...iconHost}
      data-slot="drawer-menu-radio-item"
      disabled={disabled}
      render={render}
      value={value}
      {...props}
      {...sxState<RadioPrimitive.Root.State>((state) => [
          styles.menuRow,
          styles.menuGridRow,
          styles.menuGridCheck,
          icons.menu,
          state.disabled && styles.noSelect,
          sxProp,
        ], className, style)}
    >
      <RadioPrimitive.Indicator {...sx(styles.colStart1)}>{checkIcon}</RadioPrimitive.Indicator>
      <span {...sx(styles.colStart2)}>{children}</span>
    </RadioPrimitive.Root>
  );
}

export {
  Drawer,
  DrawerCreateHandle,
  DrawerPortal,
  DrawerTrigger,
  DrawerClose,
  DrawerSwipeArea,
  DrawerBackdrop,
  DrawerViewport,
  DrawerPopup,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
  DrawerPanel,
  DrawerBar,
  DrawerContent,
  DrawerMenu,
  DrawerMenuItem,
  DrawerMenuSeparator,
  DrawerMenuGroup,
  DrawerMenuGroupLabel,
  DrawerMenuTrigger,
  DrawerMenuCheckboxItem,
  DrawerMenuRadioGroup,
  DrawerMenuRadioItem,
  DrawerPrimitive,
};
