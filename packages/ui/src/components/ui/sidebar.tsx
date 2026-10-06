"use client";

import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import * as stylex from "@stylexjs/stylex";

import { useIsMobile } from "../../hooks/use-mobile";
import { sx, type SxProp, type WithSx } from "../../lib/stylex";
import { a11y, focus, iconHost, icons } from "../../styles/common.stylex";
import { breakpoints, colors, radii, text, weights } from "../../styles/tokens.stylex";
import { Button, buttonVariants } from "./button";
import { Input } from "./input";
import { Separator } from "./separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./sheet";
import { Skeleton } from "./skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";
import { IconLayoutSidebar } from "@tabler/icons-react";
import { useMountEffect } from "../../hooks/use-mount-effect";

const SIDEBAR_COOKIE_NAME = "sidebar_state";
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const SIDEBAR_WIDTH = 256;
const SIDEBAR_MIN_WIDTH = 224;
const SIDEBAR_MAX_WIDTH = 384;
const SIDEBAR_WIDTH_MOBILE = "18rem";
const SIDEBAR_WIDTH_ICON = "3rem";
const SIDEBAR_MENU_ITEM_GAP = "1px";
const SIDEBAR_MENU_BUTTON_GAP = "0.125rem";
const SIDEBAR_MENU_BUTTON_HEIGHT = "var(--control-height)";
const SIDEBAR_MENU_BUTTON_HEIGHT_SM = "1.75rem";
const SIDEBAR_MENU_BUTTON_HEIGHT_LG = "2.75rem";
const SIDEBAR_BUTTON_Y_PADDING_ONE_LINE = "0";
const SIDEBAR_BUTTON_Y_PADDING_TWO_LINE = "0.5rem";
const SIDEBAR_CONTENT_BUTTON_X_PADDING = "0.625rem";
const SIDEBAR_KEYBOARD_SHORTCUT = "b";

type SidebarContextProps = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
};

/**
 * Layout that depends on the sidebar's collapsed state reaching into arbitrary
 * descendants stays in the `sds.compat` layer, keyed on the `data-slot` /
 * `data-collapsible` attributes these components already render.
 */
const styles = stylex.create({
  wrapper: { display: "flex", minHeight: "100svh", width: "100%" },
  static: {
    display: "flex",
    height: "100%",
    width: "var(--sidebar-width)",
    flexDirection: "column",
    backgroundColor: colors.sidebar,
    color: colors.sidebarForeground,
  },
  mobilePanel: {
    width: "var(--sidebar-width)",
    backgroundColor: colors.sidebar,
    padding: 0,
    color: colors.sidebarForeground,
  },
  mobileInner: { display: "flex", height: "100%", width: "100%", flexDirection: "column" },
  root: {
    position: "relative",
    display: { default: "none", [breakpoints.md]: "block" },
    color: colors.sidebarForeground,
  },
  gap: { position: "relative", width: "var(--sidebar-width)", backgroundColor: "transparent" },
  gapOffcanvas: { width: 0 },
  gapRight: { rotate: "180deg" },
  gapIcon: { width: "var(--sidebar-width-icon)" },
  gapIconInset: { width: "calc(var(--sidebar-width-icon) + 1rem)" },
  container: {
    position: "fixed",
    zIndex: 10,
    display: { default: "none", [breakpoints.md]: "flex" },
    height: "100svh",
    width: "var(--sidebar-width)",
  },
  containerPadded: { padding: "0.5rem" },
  containerOffcanvasLeft: { left: "calc(var(--sidebar-width) * -1)" },
  containerOffcanvasRight: { right: "calc(var(--sidebar-width) * -1)" },
  containerIcon: { width: "var(--sidebar-width-icon)" },
  containerIconInset: { width: "calc(var(--sidebar-width-icon) + 1rem + 2px)" },
  containerBorderLeft: {
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.sidebarBorder,
  },
  containerBorderRight: {
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.sidebarBorder,
  },
  innerFloating: { outlineColor: colors.sidebarBorder },
  inner: {
    display: "flex",
    width: "100%",
    height: "100%",
    flexDirection: "column",
    backgroundColor: colors.sidebar,
  },
  rail: {
    position: "absolute",
    zIndex: 20,
    insetBlock: 0,
    display: { default: "none", [breakpoints.sm]: "flex" },
    width: "0.5rem",
    borderWidth: 0,
    backgroundColor: "transparent",
    "::after": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      insetBlock: 0,
      insetInlineStart: 0,
      width: 1,
      backgroundColor: "transparent",
      transitionProperty: "width, background-color",
    },
  },
  railLeft: { insetInlineEnd: "-0.5rem", cursor: "w-resize" },
  railRight: { insetInlineStart: "-0.5rem", cursor: "e-resize" },
  railLeftCollapsed: { cursor: "e-resize" },
  railRightCollapsed: { cursor: "w-resize" },
  railAfterRight: { "::after": { content: "''", insetInlineEnd: 0, insetInlineStart: "auto" } },
  railHoverPrimary: {
    "::after": { content: "''", backgroundColor: { default: "transparent", ":hover": colors.primary } },
  },
  railDragging: { "::after": { content: "''", width: "3px", backgroundColor: colors.primary } },
  railOffcanvasHover: { backgroundColor: { default: null, ":hover": colors.sidebar } },
  inset: {
    position: "relative",
    display: "flex",
    width: "100%",
    flex: "1 1 0%",
    flexDirection: "column",
    backgroundColor: colors.background,
  },
  input: {
    height: "var(--sidebar-menu-button-height)",
    width: "100%",
    backgroundColor: colors.background,
    boxShadow: "none",
  },
  header: { display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.5rem" },
  footer: { display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.5rem" },
  separator: { marginInline: "0.5rem", width: "auto", backgroundColor: colors.sidebarBorder },
  contentIcon: { overflow: "hidden" },
  content: {
    display: "flex",
    minHeight: 0,
    flex: "1 1 0%",
    flexDirection: "column",
    gap: 0,
    overflow: "auto",
  },
  group: {
    position: "relative",
    display: "flex",
    width: "100%",
    minWidth: 0,
    flexDirection: "column",
    padding: "0.5rem",
  },
  hiddenWhenIcon: { display: "none" },
  groupLabelIcon: { opacity: 0 },
  groupLabel: {
    display: "flex",
    height: "2rem",
    flexShrink: 0,
    alignItems: "center",
    borderRadius: radii.lg,
    paddingInline: "0.5rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.medium,
    color: colors.sidebarForeground,
  },
  groupAction: {
    position: "absolute",
    top: "0.875rem",
    insetInlineEnd: "0.75rem",
    display: "flex",
    width: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    borderWidth: 0,
    backgroundColor: "transparent",
    padding: 0,
    color: { default: colors.sidebarForeground, ":hover": colors.sidebarAccentForeground },
  },
  groupContent: { width: "100%", fontSize: text.sm, lineHeight: text.smLineHeight },
  menu: { display: "flex", width: "100%", minWidth: 0, flexDirection: "column", gap: 0 },
  menuItem: { isolation: "isolate", position: "relative", marginBlock: "var(--sidebar-menu-item-gap)" },
  menuButton: {
    display: "flex",
    width: "100%",
    minWidth: 0,
    overflow: "hidden",
    justifyContent: "flex-start",
    gap: "var(--sidebar-menu-button-gap)",
    paddingInline: "var(--sidebar-content-button-x-padding)",
    paddingBlock: "var(--sidebar-button-y-padding-one-line)",
    textAlign: "left",
    color: colors.textPrimary,
  },
  menuButtonContent: {
    pointerEvents: "none",
    display: "flex",
    minWidth: 0,
    width: "100%",
    flexGrow: 1,
    alignItems: "center",
    gap: "0.5rem",
    overflow: "hidden",
    textAlign: "left",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.textPrimary,
  },
  menuButtonContentCollapsed: {
    width: "fit-content",
    flexGrow: 0,
    flexShrink: 0,
    gap: 0,
  },
  menuButtonActive: { backgroundColor: colors.tintSecondary },
  menuButtonIcon: { justifyContent: "center", paddingInline: 0 },
  menuButtonOutline: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
  },
  menuAction: {
    position: "absolute",
    top: "0.375rem",
    insetInlineEnd: "0.25rem",
    display: "flex",
    width: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    borderWidth: 0,
    backgroundColor: "transparent",
    padding: 0,
    color: { default: colors.sidebarForeground, ":hover": colors.sidebarAccentForeground },
  },
  menuActionOnHover: { opacity: { default: null, [breakpoints.md]: 0 } },
  menuBadge: {
    pointerEvents: "none",
    position: "absolute",
    insetInlineEnd: "0.25rem",
    display: "flex",
    height: "1.25rem",
    minWidth: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    paddingInline: "0.25rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.medium,
    color: colors.sidebarForeground,
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  skeletonRow: {
    display: "flex",
    height: "2rem",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: radii.lg,
    paddingInline: "0.5rem",
  },
  skeletonIcon: { width: "1rem", height: "1rem", borderRadius: radii.lg },
  skeletonText: { height: "1rem", maxWidth: "var(--skeleton-width)", flex: "1 1 0%" },
  menuSub: {
    marginInlineStart: "0.875rem",
    display: "flex",
    minWidth: 0,
    translate: "1px 0",
    flexDirection: "column",
    gap: "0.25rem",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderColor: colors.sidebarBorder,
    paddingInlineStart: "0.625rem",
    paddingBlock: "0.125rem",
  },
  menuSubItem: { position: "relative" },
  menuSubButton: {
    display: "flex",
    height: "1.75rem",
    minWidth: 0,
    translate: "-1px 0",
    alignItems: "center",
    gap: "0.5rem",
    overflow: "hidden",
    borderRadius: radii.lg,
    paddingInline: "0.5rem",
    color: {
      default: colors.sidebarForeground,
      ":hover": colors.sidebarAccentForeground,
      ":active": colors.sidebarAccentForeground,
    },
    opacity: { default: null, ":disabled": 0.5 },
  },
  menuSubButtonMd: { fontSize: text.sm, lineHeight: text.smLineHeight },
  menuSubButtonSm: { fontSize: text.xs, lineHeight: text.xsLineHeight },
});

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

type SidebarLayout = {
  side: "left" | "right";
  variant: "sidebar" | "floating" | "inset";
  collapsible: "offcanvas" | "icon" | "none";
  collapsed: boolean;
};

const SidebarLayoutContext = React.createContext<SidebarLayout>({
  side: "left",
  variant: "sidebar",
  collapsible: "offcanvas",
  collapsed: false,
});

function useSidebarLayout(): SidebarLayout {
  return React.useContext(SidebarLayoutContext);
}

function useIconCollapsed(): boolean {
  const { collapsed, collapsible } = useSidebarLayout();
  return collapsed && collapsible === "icon";
}

function useSidebar() {
  const context = React.use(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.");
  }

  return context;
}

function SidebarProvider({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  sx: sxProp,
  children,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const isMobile = useIsMobile();
  const [openMobile, setOpenMobile] = React.useState(false);
  const [sidebarWidth, setSidebarWidth] = React.useState(SIDEBAR_WIDTH);

  const [_open, _setOpen] = React.useState(defaultOpen);
  const open = openProp ?? _open;
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === "function" ? value(open) : value;
      if (setOpenProp) {
        setOpenProp(openState);
      } else {
        _setOpen(openState);
      }

      document.cookie = `${SIDEBAR_COOKIE_NAME}=${openState}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`;
    },
    [setOpenProp, open],
  );

  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open);
  }, [isMobile, setOpen, setOpenMobile]);
  const toggleSidebarRef = React.useRef(toggleSidebar);
  toggleSidebarRef.current = toggleSidebar;

  useMountEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        toggleSidebarRef.current();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  const state = open ? "expanded" : "collapsed";

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
    }),
    [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar, sidebarWidth],
  );

  return (
    <SidebarContext.Provider value={contextValue}>
      <div
        data-slot="sidebar-wrapper"
        {...props}
        {...sx([styles.wrapper, sxProp], className, {
          "--sidebar-menu-item-gap": SIDEBAR_MENU_ITEM_GAP,
          "--sidebar-menu-button-gap": SIDEBAR_MENU_BUTTON_GAP,
          "--sidebar-menu-button-height": SIDEBAR_MENU_BUTTON_HEIGHT,
          "--sidebar-menu-button-height-sm": SIDEBAR_MENU_BUTTON_HEIGHT_SM,
          "--sidebar-menu-button-height-lg": SIDEBAR_MENU_BUTTON_HEIGHT_LG,
          "--sidebar-menu-button-two-line-height": SIDEBAR_MENU_BUTTON_HEIGHT_LG,
          "--sidebar-button-y-padding-one-line": SIDEBAR_BUTTON_Y_PADDING_ONE_LINE,
          "--sidebar-button-y-padding-two-line": SIDEBAR_BUTTON_Y_PADDING_TWO_LINE,
          "--sidebar-content-button-x-padding": SIDEBAR_CONTENT_BUTTON_X_PADDING,
          // A consumer `style` may add or override the defaults above...
          ...style,
          // ...but not the two width vars: the rail drag handle writes
          // `sidebarWidth` into state, so these are ours to own.
          "--sidebar-width": `${sidebarWidth}px`,
          "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
        } as React.CSSProperties)}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  );
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  className,
  children,
  dir,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  side?: "left" | "right";
  variant?: "sidebar" | "floating" | "inset";
  collapsible?: "offcanvas" | "icon" | "none";
}) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const collapsed = state === "collapsed";
  const inset = variant === "floating" || variant === "inset";
  const layout = React.useMemo<SidebarLayout>(
    () => ({ side, variant, collapsible, collapsed }),
    [side, variant, collapsible, collapsed],
  );

  if (collapsible === "none") {
    return (
      <div
        data-slot="sidebar"
        {...props}
        {...sx([styles.static, sxProp], className, style)}
      >
        {children}
      </div>
    );
  }

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          dir={dir}
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          sx={styles.mobilePanel}
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
        >
          <SheetHeader sx={a11y.srOnly}>
            <SheetTitle>Sidebar</SheetTitle>
            <SheetDescription>Displays the mobile sidebar.</SheetDescription>
          </SheetHeader>
          <div {...sx(styles.mobileInner)}>{children}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <SidebarLayoutContext.Provider value={layout}>
      <div
        {...sx(styles.root)}
        data-state={state}
        data-collapsible={collapsed ? collapsible : ""}
        data-variant={variant}
        data-side={side}
        data-slot="sidebar"
      >
        <div
          data-slot="sidebar-gap"
          {...sx([
            styles.gap,
            side === "right" && styles.gapRight,
            collapsed && collapsible === "offcanvas" && styles.gapOffcanvas,
            collapsed && collapsible === "icon" && (inset ? styles.gapIconInset : styles.gapIcon),
          ])}
        />
        <div
          data-slot="sidebar-container"
          data-side={side}
          {...props}
          {...sx(
            [
              styles.container,
              inset && styles.containerPadded,
              !inset && (side === "left" ? styles.containerBorderLeft : styles.containerBorderRight),
              collapsed &&
                collapsible === "offcanvas" &&
                (side === "left"
                  ? styles.containerOffcanvasLeft
                  : styles.containerOffcanvasRight),
              collapsed &&
                collapsible === "icon" &&
                (inset ? styles.containerIconInset : styles.containerIcon),
              sxProp,
            ],
            className,
            style,
          )}
        >
          <div
            data-sidebar="sidebar"
            data-slot="sidebar-inner"
            {...sx([styles.inner, variant === "floating" && styles.innerFloating])}
          >
            {children}
          </div>
        </div>
      </div>
    </SidebarLayoutContext.Provider>
  );
}

function SidebarTrigger({
  "aria-label": ariaLabel = "Toggle sidebar",
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar();

  return (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon-sm"
      aria-label={ariaLabel}
      className={className}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      {...props}
    >
      <IconLayoutSidebar />
    </Button>
  );
}

function SidebarRail({
  className,
  toggleOnClick = true,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"button">> & {
  toggleOnClick?: boolean;
}) {
  const { isMobile, sidebarWidth, setSidebarWidth, toggleSidebar } = useSidebar();
  const { side, collapsible, collapsed } = useSidebarLayout();
  const dragState = React.useRef({ active: false, moved: false });
  const [isDragging, setIsDragging] = React.useState(false);

  function handlePointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (isMobile || event.button !== 0) return;

    const startX = event.clientX;
    const startWidth = sidebarWidth;
    dragState.current = { active: true, moved: false };
    setIsDragging(true);

    function handlePointerMove(moveEvent: PointerEvent) {
      const nextWidth = Math.min(
        SIDEBAR_MAX_WIDTH,
        Math.max(SIDEBAR_MIN_WIDTH, startWidth + moveEvent.clientX - startX),
      );
      if (Math.abs(moveEvent.clientX - startX) > 3) {
        dragState.current.moved = true;
      }
      setSidebarWidth(nextWidth);
    }

    function handlePointerUp() {
      dragState.current.active = false;
      setIsDragging(false);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
    window.addEventListener("pointercancel", handlePointerUp, { once: true });
  }

  return (
    <button
      type="button"
      data-sidebar="rail"
      data-slot="sidebar-rail"
      data-dragging={isDragging}
      aria-label={toggleOnClick ? "Toggle Sidebar" : "Resize Sidebar"}
      tabIndex={-1}
      onPointerDown={handlePointerDown}
      onClick={(event) => {
        if (dragState.current.moved) {
          event.preventDefault();
          dragState.current.moved = false;
          return;
        }
        if (toggleOnClick) {
          toggleSidebar();
        }
      }}
      title={toggleOnClick ? "Toggle Sidebar" : "Resize Sidebar"}
      {...props}
      {...sx(
        [
          styles.rail,
          styles.railHoverPrimary,
          side === "left" ? styles.railLeft : styles.railRight,
          collapsed && (side === "left" ? styles.railLeftCollapsed : styles.railRightCollapsed),
          side === "right" && styles.railAfterRight,
          isDragging && styles.railDragging,
          collapsed && collapsible === "offcanvas" && styles.railOffcanvasHover,
          sxProp,
        ],
        className,
        style,
      )}
    />
  );
}

function SidebarInset({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"main">>) {
  const { state } = useSidebar();

  return (
    <main
      data-slot="sidebar-inset"
      data-state={state}
      {...props}
      {...sx([styles.inset, sxProp], className, style)}
    />
  );
}

function SidebarInput({
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Input>) {
  return (
    <Input
      data-slot="sidebar-input"
      data-sidebar="input"
      {...props}
      sx={[styles.input, sxProp] as SxProp}
    />
  );
}

function SidebarHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      {...props}
      {...sx([styles.header, sxProp], className, style)}
    />
  );
}

function SidebarFooter({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      {...props}
      {...sx([styles.footer, sxProp], className, style)}
    />
  );
}

function SidebarSeparator({
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="sidebar-separator"
      data-sidebar="separator"
      {...props}
      sx={[styles.separator, sxProp] as SxProp}
    />
  );
}

function SidebarContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const iconCollapsed = useIconCollapsed();
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      {...props}
      {...sx([styles.content, iconCollapsed && styles.contentIcon, sxProp], className, style)}
    />
  );
}

function SidebarGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      {...props}
      {...sx([styles.group, sxProp], className, style)}
    />
  );
}

function SidebarGroupLabel({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }) {
  const iconCollapsed = useIconCollapsed();
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      sx([styles.groupLabel, focus.ring, iconCollapsed && styles.groupLabelIcon, sxProp], className),
      props,
    ),
    render,
    state: {
      slot: "sidebar-group-label",
      sidebar: "group-label",
    },
  });
}

function SidebarGroupAction({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"button"> & { sx?: SxProp }) {
  const iconCollapsed = useIconCollapsed();
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        ...iconHost,
        ...sx(
          [styles.groupAction, focus.ring, icons.md, iconCollapsed && styles.hiddenWhenIcon, sxProp],
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "sidebar-group-action",
      sidebar: "group-action",
    },
  });
}

function SidebarGroupContent({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      {...props}
      {...sx([styles.groupContent, sxProp], className, style)}
    />
  );
}

function SidebarMenu({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"ul">>) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      {...props}
      {...sx([styles.menu, sxProp], className, style)}
    />
  );
}

function SidebarMenuItem({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"li">>) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      {...props}
      {...sx([styles.menuItem, sxProp], className, style)}
    />
  );
}

type SidebarMenuButtonVariantProps = {
  variant?: "default" | "outline";
  size?: "default" | "sm" | "lg";
};

const menuButtonSizes = {
  default: buttonVariants({ variant: "inline", size: "provider", layout: "full" }),
  sm: buttonVariants({ variant: "inline", size: "sm", layout: "full" }),
  lg: buttonVariants({ variant: "inline", size: "lg", layout: "full" }),
} as const;

function sidebarMenuButtonVariants({
  variant = "default",
  size = "default",
  active = false,
  iconCollapsed = false,
}: SidebarMenuButtonVariantProps & { active?: boolean; iconCollapsed?: boolean } = {}) {
  return [
    menuButtonSizes[size],
    // 54ce125 always used size-4 on sidebar menu svgs, including sm/lg rows.
    icons.md,
    variant === "outline" && styles.menuButtonOutline,
    styles.menuButton,
    active && styles.menuButtonActive,
    iconCollapsed && styles.menuButtonIcon,
  ];
}

function SidebarMenuButton({
  render,
  isActive = false,
  variant = "default",
  size = "default",
  tooltip,
  className,
  children,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"button"> & {
    isActive?: boolean;
    tooltip?: string | React.ComponentProps<typeof TooltipContent>;
    sx?: SxProp;
  } & SidebarMenuButtonVariantProps) {
  const { isMobile, state } = useSidebar();
  const iconCollapsed = useIconCollapsed();
  const comp = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        "data-slot": "sidebar-menu-button",
        "data-sidebar": "menu-button",
        "data-size": size,
        "data-active": isActive ? "" : undefined,
        ...iconHost,
        ...sx(
          [
            sidebarMenuButtonVariants({ variant, size, active: isActive, iconCollapsed }),
            sxProp,
          ],
          className,
        ),
        children: (
          <div
            data-slot="sidebar-menu-button-content"
            {...sx([
              styles.menuButtonContent,
              iconCollapsed && styles.menuButtonContentCollapsed,
            ])}
          >
            {children}
          </div>
        ),
      } as unknown as React.ComponentProps<"button">,
      props,
    ),
    render: !tooltip ? render : <TooltipTrigger render={render} />,
    state: {
      slot: "sidebar-menu-button",
      sidebar: "menu-button",
      size,
      active: isActive,
    },
  });

  if (!tooltip) {
    return comp;
  }

  if (typeof tooltip === "string") {
    tooltip = {
      children: tooltip,
    };
  }

  return (
    <Tooltip>
      {comp}
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isMobile}
        {...tooltip}
      />
    </Tooltip>
  );
}

function SidebarMenuAction({
  className,
  render,
  showOnHover = false,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"button"> & {
    showOnHover?: boolean;
    sx?: SxProp;
  }) {
  const iconCollapsed = useIconCollapsed();
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        ...iconHost,
        ...sx(
          [
            styles.menuAction,
            focus.ring,
            icons.md,
            showOnHover && styles.menuActionOnHover,
            iconCollapsed && styles.hiddenWhenIcon,
            sxProp,
          ],
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "sidebar-menu-action",
      sidebar: "menu-action",
    },
  });
}

function SidebarMenuBadge({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>) {
  const iconCollapsed = useIconCollapsed();
  return (
    <div
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      {...props}
      {...sx([styles.menuBadge, iconCollapsed && styles.hiddenWhenIcon, sxProp], className, style)}
    />
  );
}

function SidebarMenuSkeleton({
  className,
  showIcon = false,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  showIcon?: boolean;
}) {
  const [width] = React.useState(() => {
    return `${Math.floor(Math.random() * 40) + 50}%`;
  });

  return (
    <div
      data-slot="sidebar-menu-skeleton"
      data-sidebar="menu-skeleton"
      {...props}
      {...sx([styles.skeletonRow, sxProp], className, style)}
    >
      {showIcon && <Skeleton sx={styles.skeletonIcon} data-sidebar="menu-skeleton-icon" />}
      <Skeleton
        sx={styles.skeletonText}
        data-sidebar="menu-skeleton-text"
        style={
          {
            "--skeleton-width": width,
          } as React.CSSProperties
        }
      />
    </div>
  );
}

function SidebarMenuSub({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"ul">>) {
  const iconCollapsed = useIconCollapsed();
  return (
    <ul
      data-slot="sidebar-menu-sub"
      data-sidebar="menu-sub"
      {...props}
      {...sx([styles.menuSub, iconCollapsed && styles.hiddenWhenIcon, sxProp], className, style)}
    />
  );
}

function SidebarMenuSubItem({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"li">>) {
  return (
    <li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      {...props}
      {...sx([styles.menuSubItem, sxProp], className, style)}
    />
  );
}

function SidebarMenuSubButton({
  render,
  size = "md",
  isActive = false,
  className,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"a"> & {
    size?: "sm" | "md";
    isActive?: boolean;
    sx?: SxProp;
  }) {
  const iconCollapsed = useIconCollapsed();
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      sx(
        [
          styles.menuSubButton,
          iconCollapsed && styles.hiddenWhenIcon,
          focus.ring,
          size === "sm" ? styles.menuSubButtonSm : styles.menuSubButtonMd,
          sxProp,
        ],
        className,
      ),
      props,
    ),
    render,
    state: {
      slot: "sidebar-menu-sub-button",
      sidebar: "menu-sub-button",
      size,
      active: isActive,
    },
  });
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
};
