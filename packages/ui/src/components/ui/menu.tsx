"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import * as stylex from "@stylexjs/stylex";
import { ChevronRightIcon } from "lucide-react";
import type * as React from "react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons, popupOrigin } from "../../styles/common.stylex";
import {
  breakpoints,
  colors,
  fonts,
  layers,
  radii,
  shadows,
  text,
  weights,
} from "../../styles/tokens.stylex";

const styles = stylex.create({
  positioner: { zIndex: layers.floating },
  popup: {
    position: "relative",
    display: "flex",
    minWidth: "8rem",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.popover,
    backgroundClip: "padding-box",
    boxShadow: shadows.l3,
    outline: "none",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  scroller: {
    maxHeight: "var(--available-height)",
    width: "100%",
    overflowY: "auto",
    padding: "0.25rem",
  },

  item: {
    display: "flex",
    minHeight: { default: "2rem", [breakpoints.sm]: "1.75rem" },
    cursor: "default",
    userSelect: "none",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: radii.sm,
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: colors.foreground,
    outline: "none",
  },
  itemInset: { paddingInlineStart: "2rem" },
  itemHighlighted: { backgroundColor: colors.accent, color: colors.accentForeground },
  itemDisabled: { pointerEvents: "none", opacity: 0.64 },
  itemDestructive: { color: colors.destructiveForeground },

  gridItem: {
    display: "grid",
    minHeight: { default: "2rem", [breakpoints.sm]: "1.75rem" },
    cursor: "default",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: radii.sm,
    paddingBlock: "0.25rem",
    paddingInlineStart: "0.5rem",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: colors.foreground,
    outline: "none",
  },
  gridItemCheck: { gridTemplateColumns: ".75rem 1fr", paddingInlineEnd: "1rem" },
  gridItemSwitch: { gridTemplateColumns: "1fr auto", gap: "1rem", paddingInlineEnd: "0.375rem" },

  colStart1: { gridColumnStart: 1 },
  colStart2: { gridColumnStart: 2 },
  indicator: { gridColumnStart: 1, marginInlineStart: "-0.125rem" },

  switchTrack: {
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

  groupLabel: {
    paddingInline: "0.5rem",
    paddingBlock: "0.375rem",
    fontWeight: weights.medium,
    color: colors.mutedForeground,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
  },
  groupLabelInset: { paddingInlineStart: { default: "2.25rem", [breakpoints.sm]: "2rem" } },

  separator: {
    marginInline: "0.5rem",
    marginBlock: "0.25rem",
    height: 1,
    backgroundColor: colors.border,
  },

  shortcut: {
    marginInlineStart: "auto",
    fontWeight: weights.medium,
    fontFamily: fonts.sans,
    color: `color-mix(in srgb, ${colors.mutedForeground} 72%, transparent)`,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    letterSpacing: "0.1em",
  },

  subTriggerIcon: { marginInlineStart: "auto", marginInlineEnd: "-0.125rem", opacity: 0.8 },
});

export const MenuCreateHandle: typeof MenuPrimitive.createHandle =
  MenuPrimitive.createHandle;

export const Menu: typeof MenuPrimitive.Root = MenuPrimitive.Root;

export const MenuPortal: typeof MenuPrimitive.Portal = MenuPrimitive.Portal;

export function MenuTrigger({
  className,
  children,
  ...props
}: MenuPrimitive.Trigger.Props): React.ReactElement {
  return (
    <MenuPrimitive.Trigger
      className={className}
      data-slot="menu-trigger"
      {...props}
    >
      {children}
    </MenuPrimitive.Trigger>
  );
}

export function MenuPopup({
  children,
  className,
  sideOffset = 4,
  align = "center",
  alignOffset,
  side = "bottom",
  anchor,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.Popup.Props> & {
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
  side?: MenuPrimitive.Positioner.Props["side"];
  anchor?: MenuPrimitive.Positioner.Props["anchor"];
  portalProps?: MenuPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <MenuPortal {...portalProps}>
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        data-slot="menu-positioner"
        side={side}
        sideOffset={sideOffset}
        {...sx(styles.positioner)}
      >
        <MenuPrimitive.Popup
          data-slot="menu-popup"
          {...props}
          {...sxState<MenuPrimitive.Popup.State>((state) => [styles.popup, popupOrigin(state.side), sxProp], className, style)}
        >
          <div {...sx(styles.scroller)}>{children}</div>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPortal>
  );
}

export function MenuGroup(
  props: MenuPrimitive.Group.Props,
): React.ReactElement {
  return <MenuPrimitive.Group data-slot="menu-group" {...props} />;
}

function itemStyles(
  state: { highlighted: boolean; disabled?: boolean },
  options: { inset?: boolean; destructive?: boolean; sx?: SxProp },
) {
  return [
    styles.item,
    options.inset && styles.itemInset,
    options.destructive && styles.itemDestructive,
    state.highlighted && styles.itemHighlighted,
    state.disabled && styles.itemDisabled,
    options.sx,
  ];
}

export function MenuItem({
  className,
  inset,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.Item.Props> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}): React.ReactElement {
  return (
    <MenuPrimitive.Item
      {...iconHost}
      data-inset={inset}
      data-slot="menu-item"
      data-variant={variant}
      {...props}
      {...sxState<MenuPrimitive.Item.State>((state) => [
          icons.menu,
          itemStyles(state, { inset, destructive: variant === "destructive", sx: sxProp }),
        ], className, style)}
    />
  );
}

export function MenuLinkItem({
  className,
  inset,
  variant = "default",
  closeOnClick = true,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.LinkItem.Props> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}): React.ReactElement {
  return (
    <MenuPrimitive.LinkItem
      {...iconHost}
      closeOnClick={closeOnClick}
      data-inset={inset}
      data-slot="menu-link-item"
      data-variant={variant}
      {...props}
      {...sxState<MenuPrimitive.LinkItem.State>((state) => [
          icons.menu,
          itemStyles(state, { inset, destructive: variant === "destructive", sx: sxProp }),
        ], className, style)}
    />
  );
}

const checkIcon = (
  <svg
    aria-hidden="true"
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

export function MenuCheckboxItem({
  className,
  children,
  checked,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.CheckboxItem.Props> & {
  variant?: "default" | "switch";
}): React.ReactElement {
  return (
    <MenuPrimitive.CheckboxItem
      checked={checked}
      {...iconHost}
      data-slot="menu-checkbox-item"
      {...props}
      {...sxState<MenuPrimitive.CheckboxItem.State>((state) => [
          styles.gridItem,
          icons.menu,
          variant === "switch" ? styles.gridItemSwitch : styles.gridItemCheck,
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      {variant === "switch" ? (
        <>
          <span {...sx(styles.colStart1)}>{children}</span>
          <MenuPrimitive.CheckboxItemIndicator
            {...sxState<MenuPrimitive.CheckboxItemIndicator.State>((state) => [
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
          <MenuPrimitive.CheckboxItemIndicator {...sx(styles.indicator)}>
            {checkIcon}
          </MenuPrimitive.CheckboxItemIndicator>
          <span {...sx(styles.colStart2)}>{children}</span>
        </>
      )}
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuRadioGroup(
  props: MenuPrimitive.RadioGroup.Props,
): React.ReactElement {
  return <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />;
}

export function MenuRadioItem({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.RadioItem.Props>): React.ReactElement {
  return (
    <MenuPrimitive.RadioItem
      {...iconHost}
      data-slot="menu-radio-item"
      {...props}
      {...sxState<MenuPrimitive.RadioItem.State>((state) => [
          styles.gridItem,
          styles.gridItemCheck,
          icons.menu,
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      <MenuPrimitive.RadioItemIndicator {...sx(styles.indicator)}>
        {checkIcon}
      </MenuPrimitive.RadioItemIndicator>
      <span {...sx(styles.colStart2)}>{children}</span>
    </MenuPrimitive.RadioItem>
  );
}

export function MenuGroupLabel({
  className,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.GroupLabel.Props> & {
  inset?: boolean;
}): React.ReactElement {
  return (
    <MenuPrimitive.GroupLabel
      data-inset={inset}
      data-slot="menu-label"
      {...props}
      {...sxState(() => [styles.groupLabel, inset && styles.groupLabelInset, sxProp], className, style)}
    />
  );
}

export function MenuSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.Separator.Props>): React.ReactElement {
  return (
    <MenuPrimitive.Separator
      data-slot="menu-separator"
      {...props}
      {...sxState(() => [styles.separator, sxProp], className, style)}
    />
  );
}

export function MenuShortcut({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"kbd">>): React.ReactElement {
  return <kbd  data-slot="menu-shortcut" {...props} {...sx([styles.shortcut, sxProp], className, style)} />;
}

export function MenuSub(
  props: MenuPrimitive.SubmenuRoot.Props,
): React.ReactElement {
  return <MenuPrimitive.SubmenuRoot data-slot="menu-sub" {...props} />;
}

export function MenuSubTrigger({
  className,
  inset,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.SubmenuTrigger.Props> & {
  inset?: boolean;
}): React.ReactElement {
  return (
    <MenuPrimitive.SubmenuTrigger
      {...iconHost}
      data-inset={inset}
      data-slot="menu-sub-trigger"
      {...props}
      {...sxState<MenuPrimitive.SubmenuTrigger.State>((state) => [
          icons.menu,
          itemStyles(state, { inset, sx: sxProp }),
          state.open && styles.itemHighlighted,
        ], className, style)}
    >
      {children}
      <ChevronRightIcon {...sx(styles.subTriggerIcon)} data-sds-icon-keep-size="" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

export function MenuSubPopup({
  className,
  sideOffset = 0,
  alignOffset,
  align = "start",
  ...props
}: MenuPrimitive.Popup.Props & {
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
}): React.ReactElement {
  const defaultAlignOffset = align !== "center" ? -5 : undefined;

  return (
    <MenuPopup
      align={align}
      alignOffset={alignOffset ?? defaultAlignOffset}
      className={className}
      data-slot="menu-sub-content"
      side="inline-end"
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export {
  MenuPrimitive,
};
