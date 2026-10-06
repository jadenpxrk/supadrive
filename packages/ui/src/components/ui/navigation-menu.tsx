import * as React from "react";
import { NavigationMenu as NavigationMenuPrimitive } from "@base-ui/react/navigation-menu";
import * as stylex from "@stylexjs/stylex";
import { IconChevronDown } from "@tabler/icons-react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons, transitions } from "../../styles/common.stylex";
import { colors, layers, motion, radii, shadows, text, weights } from "../../styles/tokens.stylex";

type NavigationMenuSize = "sm" | "default" | "lg";

const NavigationMenuSizeContext = React.createContext<NavigationMenuSize>("default");

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    maxWidth: "max-content",
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  list: {
    margin: 0,
    display: "flex",
    flex: 1,
    listStyle: "none",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    padding: 0,
  },
  item: { position: "relative" },

  trigger: {
    display: "inline-flex",
    height: "2.25rem",
    width: "max-content",
    cursor: "pointer",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    backgroundColor: { default: colors.background, ":hover": colors.accent, ":focus": colors.accent },
    paddingInline: "1rem",
    paddingBlock: "0.5rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    color: { default: colors.foreground, ":hover": colors.accentForeground, ":focus": colors.accentForeground },
    textDecoration: "none",
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.5 },
  },
  triggerOpen: {
    backgroundColor: {
      default: `color-mix(in srgb, ${colors.accent} 50%, transparent)`,
      ":hover": colors.accent,
      ":focus": colors.accent,
    },
    color: colors.accentForeground,
  },
  triggerIcon: { position: "relative", top: 1, marginInlineStart: "0.25rem", width: "0.75rem", height: "0.75rem" },
  triggerIconOpen: { transform: "rotate(180deg)" },

  content: { height: "100%", width: "auto", padding: "0.5rem", paddingInlineEnd: "0.625rem" },
  contentFromRight: { "--sds-enter-x": "13rem", "--sds-exit-x": "-13rem" },
  contentFromLeft: { "--sds-enter-x": "-13rem", "--sds-exit-x": "13rem" },

  positioner: {
    zIndex: layers.floating,
    isolation: "isolate",
    marginTop: "0.375rem",
    height: "var(--positioner-height)",
    width: "var(--positioner-width)",
    maxWidth: "var(--available-width)",
    transitionProperty: "top, left, right, bottom, transform",
  },
  positionerInstant: { transitionProperty: "none" },

  popup: {
    position: "relative",
    height: "var(--popup-height)",
    width: "var(--popup-width)",
    transformOrigin: "var(--transform-origin)",
    overflow: "hidden",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.popover,
    backgroundClip: "padding-box",
    color: colors.popoverForeground,
    boxShadow: shadows.l2,
    outline: "none",
    transitionProperty: "width, height, scale, opacity",
  },
  popupStarting: { scale: 0.9, opacity: 0 },
  popupEnding: { scale: 0.95, opacity: 0 },

  viewport: { position: "relative", height: "100%", width: "100%", overflow: "hidden" },

  link: {
    display: "flex",
    flexDirection: "column",
    gap: "0.25rem",
    borderRadius: radii.sm,
    padding: "0.5rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.foreground,
    textDecoration: "none",
    backgroundColor: { default: null, ":hover": colors.accent, ":focus": colors.accent },
  },
  linkActive: { backgroundColor: colors.accent, color: colors.accentForeground },

  indicator: {
    top: "100%",
    zIndex: 1,
    display: "flex",
    height: "0.375rem",
    alignItems: "flex-end",
    justifyContent: "center",
    overflow: "hidden",
  },
  indicatorArrow: {
    position: "relative",
    top: "60%",
    width: "0.5rem",
    height: "0.5rem",
    transform: "rotate(45deg)",
    borderStartStartRadius: radii.sm,
    backgroundColor: colors.border,
    boxShadow: shadows.l1,
  },
});

const triggerSizes = stylex.create({
  sm: { paddingInline: "0.5rem", paddingBlock: "0.25rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  default: {},
  lg: { paddingInline: "1rem", paddingBlock: "0.75rem", fontSize: text.md, lineHeight: text.mdLineHeight },
});

const contentSizes = stylex.create({
  sm: { padding: "0.5rem" },
  default: {},
  lg: { padding: "1rem" },
});

const linkSizes = stylex.create({
  sm: { paddingInline: "0.5rem", paddingBlock: "0.25rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  default: {},
  lg: { paddingInline: "0.75rem", paddingBlock: "0.375rem", fontSize: text.md, lineHeight: text.mdLineHeight },
});

function NavigationMenu({
  align = "start",
  className,
  children,
  viewport = true,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Root.Props> &
  Pick<NavigationMenuPrimitive.Positioner.Props, "align"> & {
    viewport?: boolean;
  }) {
  return (
    <NavigationMenuPrimitive.Root
      data-slot="navigation-menu"
      data-viewport={viewport}
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    >
      {children}
      <NavigationMenuPositioner align={align} />
    </NavigationMenuPrimitive.Root>
  );
}

function NavigationMenuList({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentPropsWithRef<typeof NavigationMenuPrimitive.List>>) {
  return (
    <NavigationMenuPrimitive.List
      data-slot="navigation-menu-list"
      {...props}
      {...sxState(() => [styles.list, sxProp], className, style)}
    />
  );
}

function NavigationMenuItem({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentPropsWithRef<typeof NavigationMenuPrimitive.Item>>) {
  return (
    <NavigationMenuPrimitive.Item
      data-slot="navigation-menu-item"
      {...props}
      {...sxState(() => [styles.item, sxProp], className, style)}
    />
  );
}

function NavigationMenuTrigger({
  size = "default",
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Trigger.Props> & {
  size?: NavigationMenuSize;
}) {
  return (
    <NavigationMenuPrimitive.Trigger
      data-slot="navigation-menu-trigger"
      render={(triggerProps, state) => (
        <button {...triggerProps}>
          {children}{" "}
          <IconChevronDown
            {...sx([styles.triggerIcon, state.open && styles.triggerIconOpen])}
            aria-hidden="true"
          />
        </button>
      )}
      {...props}
      {...sxState<NavigationMenuPrimitive.Trigger.State>((state) => [
          styles.trigger,
          focus.ring,
          triggerSizes[size],
          state.open && styles.triggerOpen,
          sxProp,
        ], className, style)}
    />
  );
}

function NavigationMenuContent({
  size = "default",
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Content.Props> & {
  size?: NavigationMenuSize;
}) {
  return (
    <NavigationMenuPrimitive.Content
      data-slot="navigation-menu-content"
      {...props}
      {...sxState<NavigationMenuPrimitive.Content.State>((state) => [
          styles.content,
          contentSizes[size],
          state.activationDirection === "right" && styles.contentFromRight,
          state.activationDirection === "left" && styles.contentFromLeft,
          state.transitionStatus === "starting" && transitions.enter,
          state.transitionStatus === "ending" && transitions.exit,
          sxProp,
        ], className, style)}
    />
  );
}

function NavigationMenuPositioner({
  size = "default",
  className,
  side = "bottom",
  sideOffset = 8,
  align = "start",
  alignOffset = 0,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Positioner.Props> & {
  size?: NavigationMenuSize;
}) {
  return (
    <NavigationMenuPrimitive.Portal>
      <NavigationMenuPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        {...props}
        {...sxState(() => [styles.positioner, sxProp], className, style)}
      >
        <NavigationMenuSizeContext.Provider value={size}>
          <NavigationMenuPrimitive.Popup
            {...sxState<NavigationMenuPrimitive.Popup.State>((state) => [
              styles.popup,
              state.transitionStatus === "starting" && styles.popupStarting,
              state.transitionStatus === "ending" && styles.popupEnding,
            ])}
          >
            <NavigationMenuViewport />
          </NavigationMenuPrimitive.Popup>
        </NavigationMenuSizeContext.Provider>
      </NavigationMenuPrimitive.Positioner>
    </NavigationMenuPrimitive.Portal>
  );
}

function NavigationMenuViewport({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Viewport.Props>) {
  return (
    <NavigationMenuPrimitive.Viewport
      data-slot="navigation-menu-viewport"
      {...props}
      {...sxState(() => [styles.viewport, sxProp], className, style)}
    />
  );
}

function NavigationMenuLink({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<NavigationMenuPrimitive.Link.Props>) {
  const size = React.useContext(NavigationMenuSizeContext);
  return (
    <NavigationMenuPrimitive.Link
      data-slot="navigation-menu-link"
      {...iconHost}
      {...props}
      {...sxState<NavigationMenuPrimitive.Link.State>((state) => [
          styles.link,
          focus.ring,
          icons.md,
          linkSizes[size],
          state.active && styles.linkActive,
          sxProp,
        ], className, style)}
    />
  );
}

function NavigationMenuIndicator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentPropsWithRef<typeof NavigationMenuPrimitive.Icon>>) {
  return (
    <NavigationMenuPrimitive.Icon
      data-slot="navigation-menu-indicator"
      {...props}
      {...sxState<{ open?: boolean }>((state) => [
          styles.indicator,
          state.open ? transitions.enter : transitions.exit,
          sxProp,
        ], className as never, style)}
    >
      <div {...sx(styles.indicatorArrow)} />
    </NavigationMenuPrimitive.Icon>
  );
}

export {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuIndicator,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
  NavigationMenuPositioner,
  NavigationMenuViewport,
};
