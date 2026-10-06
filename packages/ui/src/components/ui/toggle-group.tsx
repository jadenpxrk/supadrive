import * as React from "react";
import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import * as stylex from "@stylexjs/stylex";

import { sxState, type WithSx } from "../../lib/stylex";
import { iconHost } from "../../styles/common.stylex";
import { colors, radii } from "../../styles/tokens.stylex";
import { toggleVariants, type ToggleVariantProps } from "./toggle-variants";

type ToggleGroupContextValue = ToggleVariantProps & {
  spacing?: number;
  orientation?: "horizontal" | "vertical";
};

const ToggleGroupContext = React.createContext<ToggleGroupContextValue>({
  size: "default",
  variant: "outline",
  spacing: 0,
  orientation: "horizontal",
});

const styles = stylex.create({
  root: {
    display: "flex",
    alignItems: "center",
    borderRadius: radii.lg,
    gap: "calc(0.25rem * var(--sds-toggle-gap, 0))",
  },
  rootSegmented: { gap: 1, backgroundColor: colors.tintTertiary },
  rootSm: { borderRadius: `min(${radii.md}, 10px)` },
  rootVertical: { flexDirection: "column", alignItems: "stretch" },

  item: { flexShrink: 0, zIndex: { default: null, ":focus-visible": 1 } },
  itemSegmented: { flex: 1, borderRadius: radii.md, paddingInline: "0.75rem", paddingBlock: "0.25rem" },
  itemJoined: { borderRadius: 0, paddingInline: "0.5rem" },
  itemJoinedHorizontal: { marginInlineStart: { default: -1, ":first-child": 0 } },
  itemJoinedVertical: { marginTop: { default: -1, ":first-child": 0 } },
  itemJoinedHorizontalFirst: {
    borderStartStartRadius: { default: null, ":first-child": radii.lg },
    borderEndStartRadius: { default: null, ":first-child": radii.lg },
    borderStartEndRadius: { default: null, ":last-child": radii.lg },
    borderEndEndRadius: { default: null, ":last-child": radii.lg },
  },
  itemJoinedVerticalFirst: {
    borderStartStartRadius: { default: null, ":first-child": radii.lg },
    borderStartEndRadius: { default: null, ":first-child": radii.lg },
    borderEndStartRadius: { default: null, ":last-child": radii.lg },
    borderEndEndRadius: { default: null, ":last-child": radii.lg },
  },
});

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 0,
  orientation = "horizontal",
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<ToggleGroupPrimitive.Props> &
  ToggleVariantProps & {
    spacing?: number;
    orientation?: "horizontal" | "vertical";
  }) {
  const contextValue = React.useMemo(
    () => ({ variant, size, spacing, orientation }),
    [variant, size, spacing, orientation],
  );

  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      {...props}
      {...sxState<ToggleGroupPrimitive.State>(
        () => [
          styles.root,
          variant === "segmented" && styles.rootSegmented,
          size === "sm" && styles.rootSm,
          orientation === "vertical" && styles.rootVertical,
          sxProp,
        ],
        className,
        { "--sds-toggle-gap": spacing, ...style } as unknown as React.CSSProperties,
      )}
    >
      <ToggleGroupContext.Provider value={contextValue}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  );
}

function ToggleGroupItem({
  className,
  children,
  variant = "outline",
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<TogglePrimitive.Props> & ToggleVariantProps) {
  const context = React.useContext(ToggleGroupContext);
  const resolvedVariant = context.variant || variant;
  const resolvedSize = context.size || size;
  const joined = context.spacing === 0 && resolvedVariant !== "segmented";
  const vertical = context.orientation === "vertical";

  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      data-variant={resolvedVariant}
      data-size={resolvedSize}
      data-spacing={context.spacing}
      {...iconHost}
      {...props}
      {...sxState<TogglePrimitive.State>((state) => [
          toggleVariants({ variant: resolvedVariant, size: resolvedSize, pressed: state.pressed }),
          styles.item,
          resolvedVariant === "segmented" && styles.itemSegmented,
          joined && styles.itemJoined,
          joined && (vertical ? styles.itemJoinedVertical : styles.itemJoinedHorizontal),
          joined && (vertical ? styles.itemJoinedVerticalFirst : styles.itemJoinedHorizontalFirst),
          sxProp,
        ], className, style)}
    >
      {children}
    </TogglePrimitive>
  );
}

export { ToggleGroup, ToggleGroupItem };
