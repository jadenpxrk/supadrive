"use client";

import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Menubar as MenubarPrimitive } from "@base-ui/react/menubar";
import * as stylex from "@stylexjs/stylex";
import { IconCheck } from "@tabler/icons-react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons } from "../../styles/common.stylex";
import { colors, radii, shadows, text, weights } from "../../styles/tokens.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu";

type MenubarSize = "sm" | "default" | "lg";

const styles = stylex.create({
  root: {
    display: "flex",
    height: "2rem",
    alignItems: "center",
    gap: "0.125rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderSecondary,
    backgroundColor: colors.bgElevatedTransparent,
    padding: "3px",
  },
  trigger: {
    display: "flex",
    alignItems: "center",
    borderRadius: radii.sm,
    paddingInline: "0.375rem",
    paddingBlock: 2,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    color: { default: colors.textSecondary, ":hover": colors.textPrimary },
    userSelect: "none",
    backgroundColor: { default: null, ":hover": colors.tintSecondary },
  },
  content: {
    borderRadius: radii.xl,
    backgroundColor: colors.bgElevated,
    color: colors.textPrimary,
    boxShadow: shadows.l2,
    borderColor: colors.borderPrimary,
  },
  contentDefault: { minWidth: "9rem", padding: "0.25rem" },
  contentSm: { minWidth: "8rem" },
  contentLg: { minWidth: "10.5rem" },
  subContent: { minWidth: "8rem", boxShadow: shadows.l3 },

  row: {
    borderRadius: radii.lg,
    gap: "0.375rem",
    paddingInline: "0.375rem",
    paddingBlock: "0.25rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  indicatorRow: {
    position: "relative",
    display: "flex",
    cursor: "default",
    alignItems: "center",
    gap: "0.375rem",
    borderRadius: radii.lg,
    paddingBlock: "0.25rem",
    paddingInlineEnd: "0.375rem",
    paddingInlineStart: "1.75rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    userSelect: "none",
  },
  indicatorRowDisabled: { opacity: 0.5 },
  indicatorRowHighlighted: { color: colors.textPrimary },
  indicatorSlot: {
    pointerEvents: "none",
    position: "absolute",
    insetInlineStart: "0.375rem",
    display: "flex",
    width: "1rem",
    height: "1rem",
    alignItems: "center",
    justifyContent: "center",
  },

  label: {
    paddingInline: "0.375rem",
    paddingBlock: "0.25rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
  },
  separator: {
    marginInline: "0.25rem",
    marginBlock: "0.25rem",
    height: 1,
    backgroundColor: colors.borderSecondary,
  },
  shortcut: {
    marginInlineStart: "auto",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.textSecondary,
  },
  itemDestructive: { color: colors.textDestructive },
});

const contentSizes = {
  sm: styles.contentSm,
  default: styles.contentDefault,
  lg: styles.contentLg,
} as const;

function Menubar({ className, sx: sxProp, style, ...props }: WithSx<MenubarPrimitive.Props>) {
  return (
    <MenubarPrimitive
      data-slot="menubar"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    />
  );
}

function MenubarMenu({ ...props }: React.ComponentProps<typeof DropdownMenu>) {
  return <DropdownMenu data-slot="menubar-menu" {...props} />;
}

function MenubarGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuGroup>) {
  return <DropdownMenuGroup data-slot="menubar-group" {...props} />;
}

function MenubarPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPortal>) {
  return <DropdownMenuPortal data-slot="menubar-portal" {...props} />;
}

function MenubarTrigger({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<typeof DropdownMenuTrigger>>) {
  return (
    <DropdownMenuTrigger
      data-slot="menubar-trigger"
      {...props}
      {...sxState(() => [styles.trigger, focus.ring, sxProp], className, style)}
    />
  );
}

function MenubarContent({
  size = "default",
  align = "start",
  alignOffset = -4,
  sideOffset = 8,
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
  size?: MenubarSize;
}) {
  return (
    <DropdownMenuContent
      data-slot="menubar-content"
      size={size}
      align={align}
      alignOffset={alignOffset}
      sideOffset={sideOffset}
      {...props}
      sx={[styles.content, contentSizes[size], sxProp] as SxProp}
    />
  );
}

function MenubarItem({
  inset,
  variant = "default",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuItem>) {
  return (
    <DropdownMenuItem
      data-slot="menubar-item"
      data-inset={inset}
      data-variant={variant}
      variant={variant}
      {...props}
      sx={[styles.row, sxProp] as SxProp}
    />
  );
}

function MenubarCheckboxItem({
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
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="menubar-checkbox-item"
      data-inset={inset}
      {...iconHost}
      checked={checked}
      {...props}
      {...sxState<MenuPrimitive.CheckboxItem.State>((state) => [
          styles.indicatorRow,
          icons.md,
          state.highlighted && styles.indicatorRowHighlighted,
          state.disabled && styles.indicatorRowDisabled,
          sxProp,
        ], className, style)}
    >
      <span {...sx(styles.indicatorSlot)}>
        <MenuPrimitive.CheckboxItemIndicator>
          <IconCheck />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function MenubarRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuRadioGroup>) {
  return <DropdownMenuRadioGroup data-slot="menubar-radio-group" {...props} />;
}

function MenubarRadioItem({
  className,
  children,
  inset,
  sx: sxProp,
  style,
  ...props
}: WithSx<MenuPrimitive.RadioItem.Props> & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="menubar-radio-item"
      data-inset={inset}
      {...iconHost}
      {...props}
      {...sxState<MenuPrimitive.RadioItem.State>((state) => [
          styles.indicatorRow,
          icons.md,
          state.highlighted && styles.indicatorRowHighlighted,
          state.disabled && styles.indicatorRowDisabled,
          sxProp,
        ], className, style)}
    >
      <span {...sx(styles.indicatorSlot)}>
        <MenuPrimitive.RadioItemIndicator>
          <IconCheck />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

function MenubarLabel({
  inset,
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuLabel> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuLabel
      data-slot="menubar-label"
      data-inset={inset}
      {...props}
      sx={[styles.label, sxProp] as SxProp}
    />
  );
}

function MenubarSeparator({
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuSeparator>) {
  return (
    <DropdownMenuSeparator
      data-slot="menubar-separator"
      {...props}
      sx={[styles.separator, sxProp] as SxProp}
    />
  );
}

function MenubarShortcut({
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuShortcut>) {
  return (
    <DropdownMenuShortcut
      data-slot="menubar-shortcut"
      {...props}
      sx={[styles.shortcut, sxProp] as SxProp}
    />
  );
}

function MenubarSub({
  ...props
}: React.ComponentProps<typeof DropdownMenuSub>) {
  return <DropdownMenuSub data-slot="menubar-sub" {...props} />;
}

function MenubarSubTrigger({
  inset,
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuSubTrigger> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuSubTrigger
      data-slot="menubar-sub-trigger"
      data-inset={inset}
      {...props}
      sx={[styles.row, sxProp] as SxProp}
    />
  );
}

function MenubarSubContent({
  size = "default",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof DropdownMenuSubContent> & {
  size?: MenubarSize;
}) {
  return (
    <DropdownMenuSubContent
      data-slot="menubar-sub-content"
      size={size}
      {...props}
      sx={[styles.content, styles.subContent, sxProp] as SxProp}
    />
  );
}

export {
  Menubar,
  MenubarPortal,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarGroup,
  MenubarSeparator,
  MenubarLabel,
  MenubarItem,
  MenubarShortcut,
  MenubarCheckboxItem,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSub,
  MenubarSubTrigger,
  MenubarSubContent,
};
