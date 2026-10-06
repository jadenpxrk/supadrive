import * as React from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus, iconHost, icons } from "../../styles/common.stylex";
import { colors, radii, shadows, text, weights } from "../../styles/tokens.stylex";

type TabsListVariant = "default" | "line" | "segmented";
type TabsRadius = "default" | "none" | "sm" | "md" | "lg" | "full";

type TabsListContextValue = {
  variant: TabsListVariant;
  radius: TabsRadius;
  /** Segmented lists can drop their track, which also drops the flex-fill. */
  track: boolean;
};

const TabsListContext = React.createContext<TabsListContextValue>({
  variant: "default",
  radius: "default",
  track: true,
});

const styles = stylex.create({
  root: { display: "flex", gap: "0.5rem" },
  rootHorizontal: { flexDirection: "column" },

  list: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "0.125rem",
    overflowX: "auto",
    backgroundColor: "transparent",
    padding: 0,
  },
  listSegmented: {
    alignSelf: "flex-start",
    gap: 1,
    overflowX: "visible",
    padding: 0,
  },
  listSegmentedTrack: { borderRadius: "7px", backgroundColor: colors.tintTertiary },
  listSegmentedTrackless: { backgroundColor: "transparent" },

  trigger: {
    position: "relative",
    display: "flex",
    height: "var(--control-height)",
    alignItems: "center",
    whiteSpace: "nowrap",
    borderRadius: radii.md,
    borderWidth: 0,
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: { default: "transparent", ":hover": colors.tintSecondary },
    paddingInline: "0.625rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    fontWeight: weights.medium,
    color: colors.textSecondary,
  },
  triggerSelected: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
  triggerDisabled: {
    cursor: "default",
    backgroundColor: "transparent",
    opacity: 0.5,
  },
  triggerSegmented: {
    height: "var(--control-height)",
    justifyContent: "center",
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: "transparent",
    paddingInline: "0.75rem",
    paddingBlock: "0.25rem",
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    color: { default: colors.textSecondary, ":hover": colors.textPrimary },
  },
  triggerSegmentedSelected: {
    borderColor: colors.borderSecondary,
    backgroundColor: colors.bgElevatedTransparent,
    backgroundClip: "padding-box",
    color: colors.textPrimary,
    boxShadow: shadows.l1,
  },
  triggerSegmentedTrack: { flex: 1 },
  triggerSegmentedTrackless: { flex: "none" },
  triggerVertical: { width: "100%", justifyContent: "flex-start" },
  triggerLabel: { display: "flex", alignItems: "center", gap: "0.375rem" },
  triggerLabelFill: { flex: 1 },

  panel: {
    flex: 1,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    outline: "none",
  },
});

const listRadii = stylex.create({
  default: {},
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

const triggerRadii = stylex.create({
  default: {},
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

function Tabs({
  className,
  orientation = "horizontal",
  sx: sxProp,
  style,
  ...props
}: WithSx<TabsPrimitive.Root.Props>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      {...props}
      {...sxState(() => [styles.root, orientation === "horizontal" && styles.rootHorizontal, sxProp], className, style)}
    />
  );
}

type TabsListVariantProps = {
  variant?: TabsListVariant;
  radius?: TabsRadius;
  track?: boolean;
};

function TabsList({
  className,
  variant = "default",
  radius = "default",
  track = true,
  sx: sxProp,
  style,
  ...props
}: WithSx<TabsPrimitive.List.Props> & TabsListVariantProps) {
  const showTrack = variant === "segmented" && track;

  return (
    <TabsListContext.Provider value={{ variant, radius, track: showTrack }}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={variant}
        data-radius={radius}
        data-track={variant === "segmented" ? (track ? "true" : "false") : undefined}
        {...props}
        {...sxState(() => [
            styles.list,
            variant === "segmented" && styles.listSegmented,
            showTrack && styles.listSegmentedTrack,
            variant === "segmented" && !showTrack && styles.listSegmentedTrackless,
            radius !== "default" && listRadii[radius],
            sxProp,
          ], className, style)}
      />
    </TabsListContext.Provider>
  );
}

function TabsTrigger({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<TabsPrimitive.Tab.Props>) {
  const { variant: listVariant, radius, track } = React.useContext(TabsListContext);
  const segmented = listVariant === "segmented";

  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      {...iconHost}
      {...props}
      {...sxState<TabsPrimitive.Tab.State>((state) => [
          styles.trigger,
          focus.ring,
          icons.md,
          segmented && styles.triggerSegmented,
          segmented && (track ? styles.triggerSegmentedTrack : styles.triggerSegmentedTrackless),
          state.active && (segmented ? styles.triggerSegmentedSelected : styles.triggerSelected),
          state.disabled && styles.triggerDisabled,
          state.orientation === "vertical" && styles.triggerVertical,
          radius !== "default" && triggerRadii[radius],
          sxProp,
        ], className, style)}
    >
      <span {...sx([styles.triggerLabel, !segmented && styles.triggerLabelFill])}>{children}</span>
    </TabsPrimitive.Tab>
  );
}

function TabsContent({ className, sx: sxProp, style, ...props }: WithSx<TabsPrimitive.Panel.Props>) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      {...props}
      {...sxState(() => [styles.panel, sxProp], className, style)}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
export type { TabsListVariant, TabsRadius };
