import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { SxProp } from "../../lib/stylex";
import { focus, icons } from "../../styles/common.stylex";
import { colors, layers, motion, radii, text, weights } from "../../styles/tokens.stylex";

/** The size cascades through context because StyleX has no descendant selectors. */
export type MenuSurfaceSize = "sm" | "default" | "lg";

export const MenuSurfaceSizeContext = React.createContext<MenuSurfaceSize>("default");

export function useMenuSurfaceSize(): MenuSurfaceSize {
  return React.useContext(MenuSurfaceSizeContext);
}

export const menuSurface = stylex.create({
  positioner: { zIndex: layers.floating, isolation: "isolate", outline: "none" },
  content: {
    position: "relative",
    zIndex: layers.floating,
    maxHeight: "var(--available-height)",
    overflowX: "hidden",
    overflowY: "auto",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.floating,
    backgroundClip: "padding-box",
    color: colors.floatingForeground,
    outline: "none",
    transitionDuration: motion.faster,
    /** Opaque fill inside the padding box, so `bg-clip-padding` keeps the border crisp. */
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
  contentClosed: { overflow: "hidden" },
  subContent: { width: "auto", minWidth: "6rem" },

  row: {
    position: "relative",
    display: "flex",
    height: "var(--control-height)",
    cursor: "default",
    userSelect: "none",
    alignItems: "center",
    borderRadius: radii.md,
    outline: "none",
  },
  rowInset: { paddingInlineStart: "1.75rem" },
  rowDisabled: { opacity: 0.5 },
  rowDisabledStrong: { opacity: 0.4 },
  rowHighlighted: { backgroundColor: colors.accent, color: colors.accentForeground },
  rowDestructive: { color: colors.destructive },
  rowDestructiveHighlighted: {
    backgroundColor: `color-mix(in srgb, ${colors.destructive} 10%, transparent)`,
    color: colors.destructive,
  },

  indicatorSlot: {
    pointerEvents: "none",
    position: "absolute",
    insetInlineEnd: "0.5rem",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontWeight: weights.medium, color: colors.mutedForeground },
  labelInset: { paddingInlineStart: "1.75rem" },
  separator: { height: 1, backgroundColor: colors.border },
  shortcut: { marginInlineStart: "auto", letterSpacing: "0.025em", color: colors.mutedForeground },
  chevron: { marginInlineStart: "auto" },
});

export const menuContentPadding = stylex.create({
  sm: { padding: "0.125rem" },
  default: { padding: "0.25rem" },
  lg: { padding: "0.5rem" },
});

export const menuRowSize = stylex.create({
  sm: { gap: "0.25rem", paddingInline: "0.25rem", paddingBlock: "0.125rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  default: { gap: "0.5rem", paddingInline: "0.625rem", paddingBlock: 0, fontSize: text.nav, lineHeight: text.navLineHeight },
  lg: { gap: "0.5rem", paddingInline: "0.5rem", paddingBlock: "0.375rem", fontSize: text.md, lineHeight: text.mdLineHeight },
});

export const menuRowGapCompact = stylex.create({
  sm: {},
  default: { gap: "0.375rem" },
  lg: {},
});

export const menuRowIndicatorPadding = stylex.create({
  sm: { paddingInlineEnd: "1.75rem" },
  default: { paddingInlineEnd: "2rem" },
  lg: { paddingInlineEnd: "2.25rem" },
});

export const menuLabelSize = stylex.create({
  sm: { paddingInline: "0.25rem", paddingBlock: "0.125rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  default: { paddingInline: "0.5rem", paddingBlock: "0.25rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { paddingInline: "0.5rem", paddingBlock: "0.375rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

export const menuLabelSizeCompact = stylex.create({
  sm: { paddingInline: "0.25rem", paddingBlock: "0.125rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  default: { paddingInline: "0.375rem", paddingBlock: "0.25rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { paddingInline: "0.5rem", paddingBlock: "0.375rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

export const menuSeparatorSize = stylex.create({
  sm: { marginInline: "0.25rem", marginBlock: "0.125rem" },
  default: { marginInline: "0.5rem", marginBlock: "0.25rem" },
  lg: { marginInline: "0.5rem", marginBlock: "0.375rem" },
});

export const menuSeparatorSizeCompact = stylex.create({
  sm: { marginInline: "0.25rem", marginBlock: "0.125rem" },
  default: { marginInline: "0.375rem", marginBlock: "0.25rem" },
  lg: { marginInline: "0.375rem", marginBlock: "0.375rem" },
});

export const menuShortcutSize = stylex.create({
  sm: { fontSize: text.caption, lineHeight: text.captionLineHeight },
  default: { fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { fontSize: text.xs, lineHeight: text.xsLineHeight },
});

const menuRowIcons = { sm: icons.sm, default: icons.md, lg: icons.lg } as const;

export type MenuRowState = { highlighted?: boolean; disabled?: boolean };

export function useMenuRowStyles(options: {
  inset?: boolean;
  indicator?: boolean;
  compact?: boolean;
  dim?: boolean;
  ring?: boolean;
  sx?: SxProp;
}) {
  const size = useMenuSurfaceSize();
  return (state: MenuRowState) => [
    menuSurface.row,
    options.ring && focus.ring,
    menuRowIcons[size],
    menuRowSize[size],
    options.compact && menuRowGapCompact[size],
    options.indicator && menuRowIndicatorPadding[size],
    options.inset && menuSurface.rowInset,
    state.highlighted && menuSurface.rowHighlighted,
    state.disabled && (options.dim ? menuSurface.rowDisabledStrong : menuSurface.rowDisabled),
    options.sx,
  ];
}

/** Keeps Tab inside an open menu. */
export function focusNextMenuItem(
  menu: HTMLElement,
  selector: string,
  currentTarget: EventTarget | null,
  backwards: boolean,
) {
  const items = Array.from(menu.querySelectorAll<HTMLElement>(selector)).filter(
    (item) =>
      !item.hasAttribute("data-disabled") &&
      item.getAttribute("aria-disabled") !== "true",
  );

  if (items.length === 0) return;

  const currentIndex = items.findIndex((item) => item === currentTarget);
  const fallbackIndex = backwards ? 0 : -1;
  const nextIndex =
    (currentIndex === -1 ? fallbackIndex : currentIndex) + (backwards ? -1 : 1);
  items.at(nextIndex % items.length)?.focus();
}
