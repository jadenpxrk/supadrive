import * as React from "react";
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import * as stylex from "@stylexjs/stylex";
import { IconChevronDown, IconX, IconCheck } from "@tabler/icons-react";

import { sx, sxState, type SxProp, type WithSx } from "../../lib/stylex";
import { iconHost, icons } from "../../styles/common.stylex";
import { colors, layers, radii, text, weights } from "../../styles/tokens.stylex";
import { Button } from "./button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./input-group";

const Combobox = ComboboxPrimitive.Root;

type ComboboxSize = "sm" | "default" | "lg";

/** Content parts read their density from the popup, not from descendant selectors. */
const ComboboxSizeContext = React.createContext<ComboboxSize>("default");

const styles = stylex.create({
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "1.25rem",
    height: "1.25rem",
    minWidth: "1.25rem",
    minHeight: "1.25rem",
    borderRadius: radii.sm,
    appearance: "none",
    backgroundClip: "padding-box",
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    borderWidth: 0,
    outline: "none",
    padding: 0,
    boxShadow: "none",
    cursor: "pointer",
  },
  triggerSm: { minHeight: "1rem", minWidth: "1rem" },
  triggerLg: { minHeight: "1.5rem", minWidth: "1.5rem" },
  triggerIcon: { pointerEvents: "none", width: "1rem", height: "1rem", color: colors.mutedForeground },

  inputGroup: { width: "auto" },
  positioner: { isolation: "isolate", zIndex: layers.floating },
  content: {
    position: "relative",
    maxHeight: "var(--available-height)",
    width: "var(--anchor-width)",
    maxWidth: "var(--available-width)",
    minWidth: "calc(var(--anchor-width) + 1.75rem)",
    overflow: "hidden",
    borderRadius: radii.xl,
    backgroundColor: colors.popover,
    color: colors.popoverForeground,
    boxShadow: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${colors.foreground} 10%, transparent)`,
    transitionDuration: "0ms",
  },
  contentAnchored: { minWidth: "var(--anchor-width)" },

  list: { maxHeight: "min(15.75rem, calc(var(--available-height) - 2.25rem))", overflowY: "auto", padding: "0.25rem" },

  item: {
    position: "relative",
    display: "flex",
    width: "100%",
    cursor: "default",
    alignItems: "center",
    borderRadius: radii.lg,
    userSelect: "none",
  },
  itemHighlighted: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
  itemDisabled: { opacity: 0.5 },
  itemIndicator: {
    pointerEvents: "none",
    position: "absolute",
    insetInlineEnd: "0.5rem",
    display: "flex",
    width: "1rem",
    height: "1rem",
    alignItems: "center",
    justifyContent: "center",
  },

  label: { color: colors.mutedForeground },
  empty: {
    display: "none",
    width: "100%",
    justifyContent: "center",
    paddingBlock: "0.5rem",
    textAlign: "center",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
  },
  separator: { backgroundColor: colors.border },

  chips: {
    display: "flex",
    minHeight: "2rem",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.25rem",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.controlSurface,
    paddingInline: "0.625rem",
    paddingBlock: "0.25rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  chip: {
    display: "flex",
    height: "1.3125rem",
    width: "fit-content",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.25rem",
    borderRadius: radii.sm,
    backgroundColor: colors.muted,
    paddingInline: "0.375rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.medium,
    whiteSpace: "nowrap",
    color: colors.foreground,
  },
  chipRemove: { marginInlineStart: "-0.25rem", opacity: { default: 0.5, ":hover": 1 } },
  chipsInput: { minWidth: "4rem", flex: "1 1 0%", outline: "none" },
});

const contentPadding = stylex.create({
  sm: { padding: "0.25rem" },
  default: {},
  lg: { padding: "0.875rem" },
});

const listSizes = stylex.create({
  sm: { maxHeight: "min(11.5rem, calc(var(--available-height) - 1.5rem))", padding: "0.125rem" },
  default: {},
  lg: { maxHeight: "min(18rem, calc(var(--available-height) - 2.25rem))", padding: "0.5rem" },
});

const labelSizes = stylex.create({
  sm: { paddingInline: "0.25rem", paddingBlock: "0.125rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  default: { paddingInline: "0.5rem", paddingBlock: "0.375rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { paddingInline: "0.625rem", paddingBlock: "0.5rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

const itemSizes = stylex.create({
  sm: { gap: "0.375rem", paddingBlock: "0.125rem", paddingInlineEnd: "1.5rem", paddingInlineStart: "0.3125rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  default: { gap: "0.5rem", paddingBlock: "0.25rem", paddingInlineEnd: "2rem", paddingInlineStart: "0.375rem", fontSize: text.sm, lineHeight: text.smLineHeight },
  lg: { gap: "0.625rem", paddingBlock: "0.375rem", paddingInlineEnd: "2.25rem", paddingInlineStart: "0.5rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

const separatorSizes = stylex.create({
  sm: { marginInline: "-0.25rem", marginBlock: "0.25rem", height: 1 },
  default: { marginInline: "-0.25rem", marginBlock: "0.25rem", height: 1 },
  lg: { marginInline: "-0.25rem", marginBlock: "0.25rem", height: 1 },
});

const sizeIcons = { sm: icons.sm, default: icons.md, lg: icons.lg } as const;

function ComboboxValue({ ...props }: ComboboxPrimitive.Value.Props) {
  return <ComboboxPrimitive.Value data-slot="combobox-value" {...props} />;
}

function ComboboxTrigger({
  size = "default",
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: Omit<WithSx<ComboboxPrimitive.Trigger.Props>, "size"> & {
  size?: ComboboxSize;
}) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      {...iconHost}
      {...props}
      {...sxState(() => [
          styles.trigger,
          sizeIcons[size],
          size === "sm" && styles.triggerSm,
          size === "lg" && styles.triggerLg,
          sxProp,
        ], className, style)}
    >
      {children}
      <IconChevronDown {...sx(styles.triggerIcon)} data-sds-icon-keep-size="" />
    </ComboboxPrimitive.Trigger>
  );
}

function ComboboxClear({ className, ...props }: ComboboxPrimitive.Clear.Props) {
  return (
    <ComboboxPrimitive.Clear
      data-slot="combobox-clear"
      render={<InputGroupButton variant="ghost" size="icon-xs" />}
      className={className}
      {...props}
    >
      <IconX />
    </ComboboxPrimitive.Clear>
  );
}

function ComboboxInput({
  className,
  size = "default",
  children,
  disabled = false,
  showTrigger = true,
  showClear = false,
  style,
  sx: sxProp,
  ...props
}: Omit<WithSx<ComboboxPrimitive.Input.Props>, "size" | "className" | "style"> & {
  showTrigger?: boolean;
  showClear?: boolean;
  size?: ComboboxSize;
  // Forwarded to the `InputGroup` wrapper, which has no Base UI state.
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <InputGroup
      size={size}
      sx={[styles.inputGroup, sxProp] as SxProp}
      className={className}
      style={style}
    >
      <ComboboxPrimitive.Input
        render={<InputGroupInput size={size} disabled={disabled} />}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        {showTrigger && (
          <ComboboxTrigger
            size={size}
            data-slot="input-group-button"
            disabled={disabled}
          />
        )}
        {showClear && <ComboboxClear disabled={disabled} />}
      </InputGroupAddon>
      {children}
    </InputGroup>
  );
}

function ComboboxContent({
  size = "default",
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  sx: sxProp,
  style,
  ...props
}: Omit<WithSx<ComboboxPrimitive.Popup.Props>, "size"> & {
  size?: ComboboxSize;
} & Pick<
    ComboboxPrimitive.Positioner.Props,
    "side" | "align" | "sideOffset" | "alignOffset" | "anchor"
  >) {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        {...sx(styles.positioner)}
      >
        <ComboboxSizeContext.Provider value={size}>
          <ComboboxPrimitive.Popup
            data-slot="combobox-content"
            data-chips={!!anchor}
            {...props}
            {...sxState<ComboboxPrimitive.Popup.State>(() => [
                styles.content,
                contentPadding[size],
                anchor && styles.contentAnchored,
                sxProp,
              ], className, style)}
          />
        </ComboboxSizeContext.Provider>
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({ className, sx: sxProp, style, ...props }: WithSx<ComboboxPrimitive.List.Props>) {
  const size = React.useContext(ComboboxSizeContext);
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      {...props}
      {...sxState(() => [styles.list, listSizes[size], sxProp], className, style)}
    />
  );
}

function ComboboxItem({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<ComboboxPrimitive.Item.Props>) {
  const size = React.useContext(ComboboxSizeContext);
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      {...iconHost}
      {...props}
      {...sxState<ComboboxPrimitive.Item.State>((state) => [
          styles.item,
          sizeIcons[size],
          itemSizes[size],
          state.highlighted && styles.itemHighlighted,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator render={<span {...sx(styles.itemIndicator)} />}>
        <IconCheck />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

function ComboboxGroup({ className, ...props }: ComboboxPrimitive.Group.Props) {
  return (
    <ComboboxPrimitive.Group data-slot="combobox-group" className={className} {...props} />
  );
}

function ComboboxLabel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ComboboxPrimitive.GroupLabel.Props>) {
  const size = React.useContext(ComboboxSizeContext);
  return (
    <ComboboxPrimitive.GroupLabel
      data-slot="combobox-label"
      {...props}
      {...sxState(() => [styles.label, labelSizes[size], sxProp], className, style)}
    />
  );
}

function ComboboxCollection({ ...props }: ComboboxPrimitive.Collection.Props) {
  return (
    <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />
  );
}

function ComboboxEmpty({ className, sx: sxProp, style, ...props }: WithSx<ComboboxPrimitive.Empty.Props>) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      {...props}
      {...sxState(() => [styles.empty, sxProp], className, style)}
    />
  );
}

function ComboboxSeparator({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ComboboxPrimitive.Separator.Props>) {
  const size = React.useContext(ComboboxSizeContext);
  return (
    <ComboboxPrimitive.Separator
      data-slot="combobox-separator"
      {...props}
      {...sxState(() => [styles.separator, separatorSizes[size], sxProp], className, style)}
    />
  );
}

function ComboboxChips({
  className,
  sx: sxProp,
  style,
  ...props
}: React.ComponentPropsWithRef<typeof ComboboxPrimitive.Chips> &
  WithSx<ComboboxPrimitive.Chips.Props>) {
  return (
    <ComboboxPrimitive.Chips
      data-slot="combobox-chips"
      {...props}
      {...sxState(() => [styles.chips, sxProp], className, style)}
    />
  );
}

function ComboboxChip({
  className,
  children,
  showRemove = true,
  sx: sxProp,
  style,
  ...props
}: WithSx<ComboboxPrimitive.Chip.Props> & {
  showRemove?: boolean;
}) {
  return (
    <ComboboxPrimitive.Chip
      data-slot="combobox-chip"
      {...props}
      {...sxState(() => [styles.chip, sxProp], className, style)}
    >
      {children}
      {showRemove && (
        <ComboboxPrimitive.ChipRemove
          render={<Button variant="ghost" size="icon-xs" sx={styles.chipRemove} />}
          data-slot="combobox-chip-remove"
        >
          <IconX />
        </ComboboxPrimitive.ChipRemove>
      )}
    </ComboboxPrimitive.Chip>
  );
}

function ComboboxChipsInput({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<ComboboxPrimitive.Input.Props>) {
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-chip-input"
      {...props}
      {...sxState(() => [styles.chipsInput, sxProp], className, style)}
    />
  );
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export {
  Combobox,
  ComboboxInput,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxGroup,
  ComboboxLabel,
  ComboboxCollection,
  ComboboxEmpty,
  ComboboxSeparator,
  ComboboxChips,
  ComboboxChip,
  ComboboxChipsInput,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
};
