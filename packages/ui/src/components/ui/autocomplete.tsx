"use client";

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import * as stylex from "@stylexjs/stylex";
import { ChevronsUpDownIcon, XIcon } from "lucide-react";
import type React from "react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { iconHost, icons, popupOrigin } from "../../styles/common.stylex";
import { breakpoints, colors, layers, radii, shadows, text, weights } from "../../styles/tokens.stylex";
import { Input } from "./input";
import { ScrollArea } from "./scroll-area";

const styles = stylex.create({
  inputGroup: { position: "relative", width: "100%", color: colors.foreground },
  startAddon: {
    pointerEvents: "none",
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: 1,
    zIndex: 10,
    display: "flex",
    alignItems: "center",
    paddingInlineStart: "calc(0.75rem - 1px)",
    opacity: 0.8,
  },
  inputWithStartAddon: { paddingInlineStart: "calc(2.125rem - 1px)" },
  inputWithStartAddonSm: { paddingInlineStart: "calc(1.875rem - 1px)" },
  inputWithAffordance: { paddingInlineEnd: "1.75rem" },
  inputWithAffordanceSm: { paddingInlineEnd: "1.625rem" },

  affordance: {
    position: "absolute",
    top: "50%",
    display: "inline-flex",
    width: { default: "2rem", [breakpoints.sm]: "1.75rem" },
    height: { default: "2rem", [breakpoints.sm]: "1.75rem" },
    flexShrink: 0,
    transform: "translateY(-50%)",
    cursor: "pointer",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    opacity: { default: 0.8, ":hover": 1 },
    outline: "none",
  },
  affordanceEnd: { insetInlineEnd: "0.125rem" },
  affordanceEndSm: { insetInlineEnd: 0 },

  positioner: { zIndex: layers.floating, userSelect: "none" },
  surface: {
    position: "relative",
    display: "flex",
    maxHeight: "100%",
    minWidth: "var(--anchor-width)",
    maxWidth: "var(--available-width)",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.popover,
    backgroundClip: "padding-box",
    boxShadow: shadows.l3,
    transitionProperty: "scale, opacity",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  popup: {
    display: "flex",
    maxHeight: "min(var(--available-height), 23rem)",
    flex: 1,
    flexDirection: "column",
    color: colors.foreground,
  },

  item: {
    display: "flex",
    minHeight: { default: "2rem", [breakpoints.sm]: "1.75rem" },
    cursor: "default",
    userSelect: "none",
    alignItems: "center",
    borderRadius: radii.sm,
    paddingInline: "0.5rem",
    paddingBlock: "0.25rem",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    outline: "none",
  },
  itemHighlighted: { backgroundColor: colors.accent, color: colors.accentForeground },
  itemDisabled: { pointerEvents: "none", opacity: 0.64 },

  separator: {
    marginInline: "0.5rem",
    marginBlock: "0.25rem",
    height: 1,
    backgroundColor: colors.border,
    display: { default: null, ":last-child": "none" },
  },
  groupLabel: {
    paddingInline: "0.5rem",
    paddingBlock: "0.375rem",
    fontWeight: weights.medium,
    color: colors.mutedForeground,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
  },
  empty: {
    padding: { default: 0, ":not(:empty)": "0.5rem" },
    textAlign: "center",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: colors.mutedForeground,
  },
  list: {
    scrollPaddingBlock: "0.25rem",
    padding: { default: 0, ":not(:empty)": "0.25rem" },
  },
  status: {
    paddingInline: "0.75rem",
    paddingBlock: "0.5rem",
    fontWeight: weights.medium,
    color: colors.mutedForeground,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    margin: { default: null, ":empty": 0 },
  },
});

export const Autocomplete: typeof AutocompletePrimitive.Root =
  AutocompletePrimitive.Root;

export function AutocompleteInput({
  className,
  showTrigger = false,
  showClear = false,
  startAddon,
  size,
  triggerProps,
  clearProps,
  sx: sxProp,
  ...props
}: Omit<WithSx<AutocompletePrimitive.Input.Props>, "size"> & {
  showTrigger?: boolean;
  showClear?: boolean;
  startAddon?: React.ReactNode;
  size?: "sm" | "default" | "lg" | number;
  ref?: React.Ref<HTMLInputElement>;
  triggerProps?: AutocompletePrimitive.Trigger.Props;
  clearProps?: AutocompletePrimitive.Clear.Props;
}): React.ReactElement {
  const sizeValue = (size ?? "default") as "sm" | "default" | "lg" | number;
  const isSm = sizeValue === "sm";
  const hasAffordance = showTrigger || showClear;

  return (
    <AutocompletePrimitive.InputGroup
      {...sx(styles.inputGroup)}
      data-slot="autocomplete-input-group"
    >
      {startAddon && (
        <div
          aria-hidden="true"
          data-slot="autocomplete-start-addon"
          data-sds-icons=""
          {...sx([styles.startAddon, icons.menu])}
        >
          {startAddon}
        </div>
      )}
      <AutocompletePrimitive.Input
        data-slot="autocomplete-input"
        className={className}
        render={
          <Input
            size={sizeValue}
            sx={
              [
                startAddon && (isSm ? styles.inputWithStartAddonSm : styles.inputWithStartAddon),
                hasAffordance &&
                  (isSm ? styles.inputWithAffordanceSm : styles.inputWithAffordance),
                sxProp,
              ] as SxProp
            }
          />
        }
        {...props}
      />
      {showTrigger && !showClear && (
        <AutocompleteTrigger
          sx={[styles.affordance, isSm ? styles.affordanceEndSm : styles.affordanceEnd] as SxProp}
          {...triggerProps}
        >
          <AutocompletePrimitive.Icon data-slot="autocomplete-icon">
            <ChevronsUpDownIcon />
          </AutocompletePrimitive.Icon>
        </AutocompleteTrigger>
      )}
      {showClear && (
        <AutocompleteClear
          sx={[styles.affordance, isSm ? styles.affordanceEndSm : styles.affordanceEnd] as SxProp}
          {...clearProps}
        />
      )}
    </AutocompletePrimitive.InputGroup>
  );
}

export function AutocompletePopup({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  alignOffset,
  align = "start",
  anchor,
  portalProps,
  sx: sxProp,
  style,
  ...props
}: WithSx<
  // `className`/`style` are forwarded to the surface wrapper, a plain element
  // with no Base UI state to resolve a callback against.
  Omit<AutocompletePrimitive.Popup.Props, "className" | "style"> & {
    className?: string;
    style?: React.CSSProperties;
  }
> & {
  align?: AutocompletePrimitive.Positioner.Props["align"];
  sideOffset?: AutocompletePrimitive.Positioner.Props["sideOffset"];
  alignOffset?: AutocompletePrimitive.Positioner.Props["alignOffset"];
  side?: AutocompletePrimitive.Positioner.Props["side"];
  anchor?: AutocompletePrimitive.Positioner.Props["anchor"];
  portalProps?: AutocompletePrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <AutocompletePrimitive.Portal {...portalProps}>
      <AutocompletePrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        data-slot="autocomplete-positioner"
        side={side}
        sideOffset={sideOffset}
        {...sxState<AutocompletePrimitive.Positioner.State>((state) => [
          styles.positioner,
          popupOrigin(state.side),
        ])}
      >
        <span {...sx([styles.surface, sxProp], className, style)}>
          <AutocompletePrimitive.Popup
            data-slot="autocomplete-popup"
            {...props}
            {...sxState(() => styles.popup)}
          >
            {children}
          </AutocompletePrimitive.Popup>
        </span>
      </AutocompletePrimitive.Positioner>
    </AutocompletePrimitive.Portal>
  );
}

export function AutocompleteItem({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Item.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Item
      data-slot="autocomplete-item"
      {...props}
      {...sxState<AutocompletePrimitive.Item.State>((state) => [
          styles.item,
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      {children}
    </AutocompletePrimitive.Item>
  );
}

export function AutocompleteSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Separator.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Separator
      data-slot="autocomplete-separator"
      {...props}
      {...sxState(() => [styles.separator, sxProp], className, style)}
    />
  );
}

export function AutocompleteGroup({
  className,
  ...props
}: AutocompletePrimitive.Group.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Group
      className={className}
      data-slot="autocomplete-group"
      {...props}
    />
  );
}

export function AutocompleteGroupLabel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.GroupLabel.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.GroupLabel
      data-slot="autocomplete-group-label"
      {...props}
      {...sxState(() => [styles.groupLabel, sxProp], className, style)}
    />
  );
}

export function AutocompleteEmpty({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Empty.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Empty
      data-slot="autocomplete-empty"
      {...props}
      {...sxState(() => [styles.empty, sxProp], className, style)}
    />
  );
}

export function AutocompleteRow({
  className,
  ...props
}: AutocompletePrimitive.Row.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Row
      className={className}
      data-slot="autocomplete-row"
      {...props}
    />
  );
}

export function AutocompleteValue({
  ...props
}: AutocompletePrimitive.Value.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Value data-slot="autocomplete-value" {...props} />
  );
}

export function AutocompleteList({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.List.Props>): React.ReactElement {
  return (
    <ScrollArea>
      <AutocompletePrimitive.List
        data-slot="autocomplete-list"
        {...props}
        {...sxState(() => [styles.list, sxProp], className, style)}
      />
    </ScrollArea>
  );
}

export function AutocompleteClear({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Clear.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Clear
      {...iconHost}
      data-slot="autocomplete-clear"
      {...props}
      {...sxState(() => [styles.affordance, styles.affordanceEnd, icons.menu, sxProp], className, style)}
    >
      {children ?? <XIcon />}
    </AutocompletePrimitive.Clear>
  );
}

export function AutocompleteStatus({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Status.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Status
      data-slot="autocomplete-status"
      {...props}
      {...sxState(() => [styles.status, sxProp], className, style)}
    />
  );
}

export function AutocompleteCollection({
  ...props
}: AutocompletePrimitive.Collection.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Collection
      data-slot="autocomplete-collection"
      {...props}
    />
  );
}

export function AutocompleteTrigger({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<AutocompletePrimitive.Trigger.Props>): React.ReactElement {
  return (
    <AutocompletePrimitive.Trigger
      {...iconHost}
      data-slot="autocomplete-trigger"
      {...props}
      {...sxState(() => [icons.menu, sxProp], className, style)}
    >
      {children}
    </AutocompletePrimitive.Trigger>
  );
}

export const useAutocompleteFilter: typeof AutocompletePrimitive.useFilter =
  AutocompletePrimitive.useFilter;

export { AutocompletePrimitive };
