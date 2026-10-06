"use client";

import * as React from "react";
import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import * as stylex from "@stylexjs/stylex";
import { IconChevronRight, IconCheck } from "@tabler/icons-react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { iconHost, popupAnimation } from "../../styles/common.stylex";
import { motion, shadows } from "../../styles/tokens.stylex";
import {
  focusNextMenuItem,
  menuContentPadding,
  menuLabelSizeCompact,
  menuSeparatorSizeCompact,
  menuShortcutSize,
  menuSurface,
  MenuSurfaceSizeContext,
  useMenuRowStyles,
  useMenuSurfaceSize,
  type MenuSurfaceSize,
} from "./menu-surface";

type ContextMenuSize = MenuSurfaceSize;

const styles = stylex.create({
  trigger: { userSelect: "none", outline: "none" },
  content: { minWidth: "9rem", boxShadow: shadows.l2, transitionDuration: motion.faster },
});

const contextMenuItemSelector = [
  "[data-slot='context-menu-item']",
  "[data-slot='context-menu-sub-trigger']",
  "[data-slot='context-menu-checkbox-item']",
  "[data-slot='context-menu-radio-item']",
].join(",");

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuPortal({ ...props }: ContextMenuPrimitive.Portal.Props) {
  return (
    <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />
  );
}

function ContextMenuTrigger({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.Trigger.Props>) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      {...props}
      {...sxState(() => [styles.trigger, sxProp], className, style)}
    />
  );
}

function ContextMenuContent({
  size = "default",
  className,
  align = "start",
  alignOffset = 4,
  side = "right",
  sideOffset = 0,
  onKeyDown,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.Popup.Props> & {
  size?: ContextMenuSize;
} & Pick<
    ContextMenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        {...sx(menuSurface.positioner)}
      >
        <MenuSurfaceSizeContext.Provider value={size}>
          <ContextMenuPrimitive.Popup
            data-slot="context-menu-content"
            onKeyDown={(event) => {
              onKeyDown?.(event);
              if (event.defaultPrevented || event.key !== "Tab") return;

              event.preventDefault();
              focusNextMenuItem(
                event.currentTarget,
                contextMenuItemSelector,
                event.target,
                event.shiftKey,
              );
            }}
            {...props}
            {...sxState<ContextMenuPrimitive.Popup.State>((state) => [
                menuSurface.content,
                styles.content,
                menuContentPadding[size],
                popupAnimation(state),
                !state.open && menuSurface.contentClosed,
                sxProp,
              ], className, style)}
          />
        </MenuSurfaceSizeContext.Provider>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuGroup({ ...props }: ContextMenuPrimitive.Group.Props) {
  return (
    <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />
  );
}

function ContextMenuLabel({
  className,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.GroupLabel.Props> & {
  inset?: boolean;
}) {
  const size = useMenuSurfaceSize();
  return (
    <ContextMenuPrimitive.GroupLabel
      data-slot="context-menu-label"
      data-inset={inset}
      {...props}
      {...sxState(() => [menuSurface.label, menuLabelSizeCompact[size], inset && menuSurface.labelInset, sxProp], className, style)}
    />
  );
}

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.Item.Props> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  const rowStyles = useMenuRowStyles({ inset, compact: true, ring: true, sx: sxProp });
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      {...iconHost}
      {...props}
      {...sxState<ContextMenuPrimitive.Item.State>((state) => [
          rowStyles(state),
          variant === "destructive" && menuSurface.rowDestructive,
          variant === "destructive" && state.highlighted && menuSurface.rowDestructiveHighlighted,
        ], className, style)}
    />
  );
}

function ContextMenuSub({ ...props }: ContextMenuPrimitive.SubmenuRoot.Props) {
  return (
    <ContextMenuPrimitive.SubmenuRoot data-slot="context-menu-sub" {...props} />
  );
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.SubmenuTrigger.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, compact: true, ring: true, sx: sxProp });
  return (
    <ContextMenuPrimitive.SubmenuTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      {...iconHost}
      {...props}
      {...sxState<ContextMenuPrimitive.SubmenuTrigger.State>((state) => [rowStyles(state), state.open && menuSurface.rowHighlighted], className, style)}
    >
      {children}
      <IconChevronRight {...sx(menuSurface.chevron)} />
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({
  size = "default",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof ContextMenuContent>) {
  return (
    <ContextMenuContent
      data-slot="context-menu-sub-content"
      size={size}
      side="right"
      {...props}
      sx={[menuSurface.subContent, sxProp] as SxProp}
    />
  );
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.CheckboxItem.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, indicator: true, compact: true, ring: true, sx: sxProp });
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      {...iconHost}
      checked={checked}
      {...props}
      {...sxState<ContextMenuPrimitive.CheckboxItem.State>((state) => rowStyles(state), className, style)}
    >
      <span {...sx(menuSurface.indicatorSlot)}>
        <ContextMenuPrimitive.CheckboxItemIndicator>
          <IconCheck />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioGroup({
  ...props
}: ContextMenuPrimitive.RadioGroup.Props) {
  return (
    <ContextMenuPrimitive.RadioGroup
      data-slot="context-menu-radio-group"
      {...props}
    />
  );
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.RadioItem.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, indicator: true, compact: true, ring: true, sx: sxProp });
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      {...iconHost}
      {...props}
      {...sxState<ContextMenuPrimitive.RadioItem.State>((state) => rowStyles(state), className, style)}
    >
      <span {...sx(menuSurface.indicatorSlot)}>
        <ContextMenuPrimitive.RadioItemIndicator>
          <IconCheck />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

function ContextMenuSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ContextMenuPrimitive.Separator.Props>) {
  const size = useMenuSurfaceSize();
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      {...props}
      {...sxState(() => [menuSurface.separator, menuSeparatorSizeCompact[size], sxProp], className, style)}
    />
  );
}

function ContextMenuShortcut({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"span">>) {
  const size = useMenuSurfaceSize();
  return (
    <span
      data-slot="context-menu-shortcut"
      {...props}
      {...sx([menuSurface.shortcut, menuShortcutSize[size], sxProp], className, style)}
    />
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
};
