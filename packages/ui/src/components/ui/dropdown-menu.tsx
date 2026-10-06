import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import * as stylex from "@stylexjs/stylex";
import { IconChevronRight, IconCheck } from "@tabler/icons-react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { iconHost, popupOrigin } from "../../styles/common.stylex";
import { shadows } from "../../styles/tokens.stylex";
import {
  focusNextMenuItem,
  menuContentPadding,
  menuLabelSize,
  menuSeparatorSize,
  menuShortcutSize,
  menuSurface,
  MenuSurfaceSizeContext,
  useMenuRowStyles,
  useMenuSurfaceSize,
  type MenuSurfaceSize,
} from "./menu-surface";

type DropdownMenuSize = MenuSurfaceSize;

const styles = stylex.create({
  content: {
    minWidth: "11rem",
    boxShadow: shadows.l4,
    opacity: 1,
    transitionDuration: "0ms",
  },
});

const dropdownMenuItemSelector = [
  "[data-slot='dropdown-menu-item']",
  "[data-slot='dropdown-menu-sub-trigger']",
  "[data-slot='dropdown-menu-checkbox-item']",
  "[data-slot='dropdown-menu-radio-item']",
].join(",");

function DropdownMenu({ ...props }: MenuPrimitive.Root.Props) {
  return <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  size = "default",
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  onKeyDown,
  sx: sxProp,
  style,
  ...props
}: Omit<WithSx<MenuPrimitive.Popup.Props>, "size"> & {
  size?: DropdownMenuSize;
} & Pick<
    MenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        {...sx(menuSurface.positioner)}
      >
        <MenuSurfaceSizeContext.Provider value={size}>
          <MenuPrimitive.Popup
            data-slot="dropdown-menu-content"
            onKeyDown={(event) => {
              onKeyDown?.(event);
              if (event.defaultPrevented || event.key !== "Tab") return;

              event.preventDefault();
              focusNextMenuItem(
                event.currentTarget,
                dropdownMenuItemSelector,
                event.target,
                event.shiftKey,
              );
            }}
            {...props}
            {...sxState<MenuPrimitive.Popup.State>((state) => [
                menuSurface.content,
                styles.content,
                menuContentPadding[size],
                popupOrigin(state.side),
                !state.open && menuSurface.contentClosed,
                sxProp,
              ], className, { ...style, opacity: 1 })}
          />
        </MenuSurfaceSizeContext.Provider>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.GroupLabel.Props> & {
  inset?: boolean;
}) {
  const size = useMenuSurfaceSize();
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      {...props}
      {...sxState(() => [menuSurface.label, menuLabelSize[size], inset && menuSurface.labelInset, sxProp], className, style)}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.Item.Props> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  const rowStyles = useMenuRowStyles({ inset, dim: true, sx: sxProp });
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      {...iconHost}
      {...props}
      {...sxState<MenuPrimitive.Item.State>((state) => [
          rowStyles(state),
          variant === "destructive" && menuSurface.rowDestructive,
          variant === "destructive" && state.highlighted && menuSurface.rowDestructiveHighlighted,
        ], className, style)}
    />
  );
}

function DropdownMenuSub({ ...props }: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.SubmenuTrigger.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, dim: true, sx: sxProp });
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      {...iconHost}
      {...props}
      {...sxState<MenuPrimitive.SubmenuTrigger.State>((state) => [rowStyles(state), state.open && menuSurface.rowHighlighted], className, style)}
    >
      {children}
      <IconChevronRight {...sx(menuSurface.chevron)} />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({
  size = "default",
  align = "start",
  alignOffset = -3,
  side = "right",
  sideOffset = 0,
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      size={size}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
      sx={[menuSurface.subContent, sxProp] as SxProp}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.CheckboxItem.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, indicator: true, dim: true, sx: sxProp });
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      {...iconHost}
      checked={checked}
      {...props}
      {...sxState<MenuPrimitive.CheckboxItem.State>((state) => rowStyles(state), className, style)}
    >
      <span
        {...sx(menuSurface.indicatorSlot)}
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <IconCheck />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  return (
    <MenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  );
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.RadioItem.Props> & {
  inset?: boolean;
}) {
  const rowStyles = useMenuRowStyles({ inset, indicator: true, dim: true, sx: sxProp });
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      {...iconHost}
      {...props}
      {...sxState<MenuPrimitive.RadioItem.State>((state) => rowStyles(state), className, style)}
    >
      <span
        {...sx(menuSurface.indicatorSlot)}
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.RadioItemIndicator>
          <IconCheck />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

function DropdownMenuSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.Separator.Props>) {
  const size = useMenuSurfaceSize();
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      {...props}
      {...sxState(() => [menuSurface.separator, menuSeparatorSize[size], sxProp], className, style)}
    />
  );
}

function DropdownMenuShortcut({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"span">>) {
  const size = useMenuSurfaceSize();
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      {...props}
      {...sx([menuSurface.shortcut, menuShortcutSize[size], sxProp], className, style)}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
