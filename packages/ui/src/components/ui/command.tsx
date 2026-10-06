"use client";

import * as React from "react";
import { Combobox as CommandPrimitive } from "@base-ui/react";
import * as stylex from "@stylexjs/stylex";
import { IconCheck, IconSearch } from "@tabler/icons-react";

import { cls, sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { a11y, iconHost, icons } from "../../styles/common.stylex";
import { colors, motion, radii, shadows, text, weights } from "../../styles/tokens.stylex";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";

const styles = stylex.create({
  root: {
    display: "flex",
    width: "100%",
    minHeight: 0,
    flex: 1,
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: radii.xl2,
    backgroundColor: colors.bgElevated,
    color: colors.textPrimary,
  },
  dialogContent: {
    maxWidth: "42rem",
    overflow: "hidden",
    borderRadius: radii.xl2,
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
    color: colors.textPrimary,
    boxShadow: shadows.l4,
    padding: 0,
    transitionDuration: "100ms",
  },
  dialogOverlay: {
    backdropFilter: "none",
    transitionProperty: "opacity",
    transitionDuration: motion.fastest,
  },
  inputWrapper: { padding: "0.5rem" },
  inputWrapperLg: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    paddingInline: "1rem",
    paddingBlock: "1rem",
  },
  input: {
    height: "100%",
    width: "100%",
    paddingBlock: 0,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    opacity: { default: null, ":disabled": 0.5 },
  },
  inputLg: {
    minWidth: 0,
    flexGrow: 1,
    borderWidth: 0,
    backgroundColor: "transparent",
    padding: 0,
    fontSize: text.md,
    lineHeight: text.mdLineHeight,
    boxShadow: "none",
    outline: "none",
    color: { default: null, "::placeholder": colors.textSecondary },
  },
  searchIcon: { width: "1rem", height: "1rem", flexShrink: 0, color: colors.textSecondary },
  searchIconLg: { width: "1.375rem", height: "1.375rem", flexShrink: 0, color: colors.textSecondary },
  list: {
    minHeight: 0,
    maxHeight: "24rem",
    overflowX: "hidden",
    overflowY: "auto",
    padding: "0.5rem",
    outline: "none",
    scrollbarWidth: "none",
    "::-webkit-scrollbar": { display: "none", width: 0, height: 0 },
  },
  empty: {
    paddingBlock: "2rem",
    textAlign: "center",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.textSecondary,
    padding: { default: null, ":empty": 0 },
  },
  group: { overflow: "hidden", paddingBottom: { default: "0.75rem", ":last-child": 0 }, color: colors.textSecondary },
  groupLabel: {
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontWeight: weights.medium,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.textSecondary,
  },
  separator: { marginInline: "-0.25rem", height: 1, backgroundColor: colors.border },
  item: {
    position: "relative",
    display: "flex",
    cursor: "pointer",
    userSelect: "none",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: radii.md,
    padding: "0.5rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    backgroundColor: { default: null, ":hover": colors.tintSecondary },
    color: { default: null, ":hover": colors.textPrimary },
  },
  itemHighlighted: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
  itemDisabled: { opacity: 0.5 },
  checkIcon: { marginInlineStart: "auto", opacity: 0 },
  checkIconVisible: { opacity: 1 },
  shortcut: {
    marginInlineStart: "auto",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.textSecondary,
  },
  footer: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: "1.5rem",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.borderSecondary,
    backgroundColor: colors.bgElevated,
    paddingInline: "1rem",
    paddingBlock: "0.75rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.textSecondary,
  },
  footerItem: { display: "inline-flex", alignItems: "center", gap: "0.5rem", whiteSpace: "nowrap" },
  footerItemEnd: { marginInlineStart: "auto" },
});

function Command({
  className,
  children,
  inline = false,
  style,
  sx: sxProp,
  ...props
}: Omit<React.ComponentProps<typeof CommandPrimitive.Root>, "children" | "style"> & {
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
  sx?: SxProp;
}) {
  return (
    <CommandPrimitive.Root
      inline={inline}
      data-slot="command"
      {...props}
      {...sx([styles.root, sxProp], className, style)}
    >
      {children}
    </CommandPrimitive.Root>
  );
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  sx: sxProp,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string;
  description?: string;
  className?: string;
  sx?: SxProp;
  children: React.ReactNode;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={className}
        sx={[styles.dialogContent, sxProp] as SxProp}
        bottomStickOnMobile={false}
        disableAutoFocus={false}
        overlayProps={{ className: cls(styles.dialogOverlay) }}
        placement="top"
        showCloseButton={false}
      >
        <DialogTitle sx={a11y.srOnly}>{title}</DialogTitle>
        <DialogDescription sx={a11y.srOnly}>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}

type CommandInputSize = "default" | "lg";

function CommandInput({
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: Omit<React.ComponentProps<typeof CommandPrimitive.Input>, "size" | "style"> & {
  size?: CommandInputSize;
  className?: string;
  style?: React.CSSProperties;
  sx?: SxProp;
}) {
  if (size === "lg") {
    return (
      <div data-slot="command-input-wrapper" data-size={size} {...sx(styles.inputWrapperLg)}>
        <IconSearch {...sx(styles.searchIconLg)} data-sds-icon-keep-size="" />
        <CommandPrimitive.Input
          data-slot="command-input"
          {...props}
          {...sx([styles.inputLg, sxProp], className, style)}
        />
      </div>
    );
  }

  return (
    <div data-slot="command-input-wrapper" data-size={size} {...sx(styles.inputWrapper)}>
      <InputGroup size="lg" variant="inline">
        <InputGroupAddon>
          <IconSearch {...sx(styles.searchIcon)} data-sds-icon-keep-size="" />
        </InputGroupAddon>
        <CommandPrimitive.Input
          render={<InputGroupInput sx={[styles.input, sxProp] as SxProp} />}
          data-slot="command-input"
          {...props}
          {...sx(null, className, style)}
        />
      </InputGroup>
    </div>
  );
}

function CommandList({
  className,
  inline = false,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  anchor,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List> &
  Pick<
    React.ComponentProps<typeof CommandPrimitive.Positioner>,
    "side" | "sideOffset" | "align" | "alignOffset" | "anchor"
  > & {
    inline?: boolean;
    sx?: SxProp;
  }) {
  const list = (
    <CommandPrimitive.List
      data-slot="command-list"
      {...props}
      {...sxState(() => [styles.list, sxProp], className, style)}
    />
  );

  if (inline) {
    return list;
  }

  return (
    <CommandPrimitive.Portal>
      <CommandPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
      >
        <CommandPrimitive.Popup>{list}</CommandPrimitive.Popup>
      </CommandPrimitive.Positioner>
    </CommandPrimitive.Portal>
  );
}

function CommandEmpty({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty> & { sx?: SxProp }) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      {...props}
      {...sxState(() => [styles.empty, sxProp], className, style)}
    />
  );
}

function CommandGroup({
  className,
  heading,
  children,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group> & {
  heading?: React.ReactNode;
  sx?: SxProp;
}) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      {...props}
      {...sxState(() => [styles.group, sxProp], className, style)}
    >
      {heading != null && (
        <CommandPrimitive.GroupLabel {...sx(styles.groupLabel)}>
          {heading}
        </CommandPrimitive.GroupLabel>
      )}
      {children}
    </CommandPrimitive.Group>
  );
}

function CommandSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator> & { sx?: SxProp }) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      {...props}
      {...sxState(() => [styles.separator, sxProp], className, style)}
    />
  );
}

function CommandItem({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & { sx?: SxProp }) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      {...iconHost}
      {...props}
      {...sxState<{ highlighted?: boolean; disabled?: boolean }>((state) => [
          styles.item,
          icons.lg,
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className as never, style)}
    >
      {children}
      <CommandPrimitive.ItemIndicator
        render={<span {...sx([styles.checkIcon, styles.checkIconVisible])} />}
      >
        <IconCheck />
      </CommandPrimitive.ItemIndicator>
    </CommandPrimitive.Item>
  );
}

function CommandShortcut({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"span">>) {
  return (
    <span data-slot="command-shortcut" {...props} {...sx([styles.shortcut, sxProp], className, style)} />
  );
}

function CommandFooter({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="command-footer" {...props} {...sx([styles.footer, sxProp], className, style)} />;
}

function CommandFooterItem({
  align = "start",
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"span">> & {
  align?: "start" | "end";
}) {
  return (
    <span
      data-slot="command-footer-item"
      data-align={align}
      {...props}
      {...sx([styles.footerItem, align === "end" && styles.footerItemEnd, sxProp], className, style)}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandFooter,
  CommandFooterItem,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
