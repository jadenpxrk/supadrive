"use client";

import * as React from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import * as stylex from "@stylexjs/stylex";
import {
  IconSelector,
  IconCheck,
  IconChevronUp,
  IconChevronDown,
} from "@tabler/icons-react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons } from "../../styles/common.stylex";
import { colors, layers, radii, shadows, text } from "../../styles/tokens.stylex";
import { useGroupSeam } from "./group-seam";

const Select = SelectPrimitive.Root;

type SelectSize = "sm" | "default" | "lg";
type SelectTriggerRadius = "default" | "none" | "sm" | "md" | "lg" | "full";

const SelectSizeContext = React.createContext<SelectSize>("default");

const styles = stylex.create({
  value: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  triggerIcon: { width: "1rem", height: "1rem", flexShrink: 0, color: colors.mutedForeground },
  positioner: { zIndex: layers.floating },
  content: {
    position: "relative",
    zIndex: layers.floating,
    maxHeight: "24rem",
    minWidth: "var(--anchor-width)",
    overflow: "hidden",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.floating,
    backgroundClip: "padding-box",
    boxShadow: shadows.l2,
    padding: "0.25rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.floatingForeground,
    outline: "none",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      zIndex: 0,
      borderRadius: "calc(0.5rem - 1px)",
      backgroundColor: colors.floating,
    },
  },
  trigger: {
    display: "flex",
    width: "100%",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.25rem",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.field,
    paddingInline: "0.625rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.foreground,
    cursor: { default: null, ":disabled": "not-allowed" },
    opacity: { default: null, ":disabled": 0.5 },
  },
  label: {
    paddingInline: "0.25rem",
    paddingBlock: "0.25rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    color: colors.mutedForeground,
  },
  item: {
    position: "relative",
    display: "flex",
    height: "var(--control-height)",
    cursor: "default",
    userSelect: "none",
    alignItems: "center",
    borderRadius: radii.md,
    outline: "none",
  },
  itemDisabled: { pointerEvents: "none", opacity: 0.5 },
  itemHighlighted: { backgroundColor: colors.accent, color: colors.accentForeground },
  itemText: { display: "flex", alignItems: "center", gap: "0.375rem" },
  itemIndicator: {
    position: "absolute",
    insetInlineEnd: "0.5rem",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  checkIcon: { width: "1rem", height: "1rem" },
  separator: { marginInline: "0.375rem", marginBlock: "0.25rem", height: 1, backgroundColor: colors.border },
  scrollButton: { display: "flex", cursor: "default", alignItems: "center", justifyContent: "center", paddingBlock: "0.25rem" },
});

const triggerSizes = stylex.create({
  default: { height: "var(--control-height)", fontSize: text.nav, lineHeight: text.navLineHeight },
  sm: { height: "1.5rem", gap: "0.25rem", paddingInline: "0.5rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { height: "2.25rem", gap: "0.5rem", paddingInline: "0.75rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

const triggerRadii = stylex.create({
  default: {},
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

const itemSizes = stylex.create({
  default: { gap: "0.375rem", paddingBlock: 0, paddingInline: "0.625rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  sm: { gap: "0.375rem", paddingBlock: 0, paddingInline: "0.625rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  lg: { height: "2.25rem", gap: "0.5rem", paddingBlock: 0, paddingInline: "0.75rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

const sizeIcons = { sm: icons.sm, default: icons.md, lg: icons.lg } as const;

function SelectGroup({ className, sx: sxProp, style, ...props }: WithSx<SelectPrimitive.Group.Props>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      {...props}
      {...sxState(() => sxProp, className, style)}
    />
  );
}

function SelectValue({ className, sx: sxProp, style, ...props }: WithSx<SelectPrimitive.Value.Props>) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      {...props}
      {...sxState(() => [styles.value, sxProp], className, style)}
    />
  );
}

function SelectTrigger({
  className,
  size = "default",
  radius = "default",
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<SelectPrimitive.Trigger.Props> & {
  size?: SelectSize;
  radius?: SelectTriggerRadius;
}) {
  const seam = useGroupSeam();
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      {...iconHost}
      {...props}
      {...sxState(() => [styles.trigger, focus.ring, sizeIcons[size], triggerSizes[size], triggerRadii[radius], seam, sxProp], className, style)}
    >
      {children}
      <SelectPrimitive.Icon
        render={<IconSelector {...sx(styles.triggerIcon)} data-sds-icon-keep-size="" />}
      />
    </SelectPrimitive.Trigger>
  );
}

function SelectContent({
  size = "default",
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  sx: sxProp,
  style,
  ...props
}: WithSx<SelectPrimitive.Popup.Props> & {
  size?: SelectSize;
} & Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger"
  >) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        {...sx(styles.positioner)}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          data-align-trigger={alignItemWithTrigger}
          {...props}
          {...sxState(() => [styles.content, sxProp], className, style)}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List>
            <SelectSizeContext.Provider value={size}>
              {children}
            </SelectSizeContext.Provider>
          </SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<SelectPrimitive.GroupLabel.Props>) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      {...props}
      {...sxState(() => [styles.label, sxProp], className, style)}
    />
  );
}

function SelectItem({
  className,
  children,
  size,
  sx: sxProp,
  style,
  ...props
}: WithSx<SelectPrimitive.Item.Props> & { size?: SelectSize }) {
  const contextSize = React.useContext(SelectSizeContext);
  const itemSize = size ?? contextSize;

  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      {...iconHost}
      {...props}
      {...sxState<SelectPrimitive.Item.State>((state) => [
          styles.item,
          sizeIcons[itemSize],
          itemSizes[itemSize],
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      <SelectPrimitive.ItemText {...sx(styles.itemText)}>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator render={<span {...sx(styles.itemIndicator)} />}>
        <IconCheck {...sx(styles.checkIcon)} data-sds-icon-keep-size="" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<SelectPrimitive.Separator.Props>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      {...props}
      {...sxState(() => [styles.separator, sxProp], className, style)}
    />
  );
}

function SelectScrollUpButton({
  className,
  style,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      {...props}
      {...sxState(() => styles.scrollButton, className, style)}
    >
      <IconChevronUp />
    </SelectPrimitive.ScrollUpArrow>
  );
}

function SelectScrollDownButton({
  className,
  style,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      {...props}
      {...sxState(() => styles.scrollButton, className, style)}
    >
      <IconChevronDown />
    </SelectPrimitive.ScrollDownArrow>
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
