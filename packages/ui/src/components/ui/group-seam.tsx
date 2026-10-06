"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { SxInput } from "../../lib/stylex";
import { colors } from "../../styles/tokens.stylex";

export type GroupOrientation = "horizontal" | "vertical";

export type GroupSeamContextValue = {
  orientation: GroupOrientation;
  fieldFocused: boolean;
};

export const GroupSeamContext = React.createContext<GroupSeamContextValue | null>(null);

const FIELD_SLOTS = new Set([
  "input",
  "textarea",
  "input-control",
  "input-group",
  "input-group-control",
  "number-field",
  "number-field-group",
  "number-field-input",
  "select-trigger",
  "native-select",
  "native-select-wrapper",
]);

export function isGroupFieldTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  let node: Element | null = target;
  while (node && node.getAttribute("data-slot") !== "group") {
    const slot = node.getAttribute("data-slot");
    if (slot != null && FIELD_SLOTS.has(slot)) return true;
    node = node.parentElement;
  }
  return false;
}

/**
 * Seam styles for a direct child of `Group`. `:first-child` / `:last-child`
 * are relative to the Group flex container, which is the same condition the
 * old `:has(~ …)` rules encoded in CSS.
 *
 * Nested SDS parts (an Input inside InputGroup, a NumberField stepper) must
 * not apply this. Those composites wrap their descendants in `GroupSeamReset`.
 */
const styles = stylex.create({
  host: {
    position: "relative",
    zIndex: { default: null, ":hover": 1, ":focus-visible": 1 },
  },
  fieldFocused: {
    zIndex: "auto",
    borderColor: colors.ring,
  },
  separatorFieldFocused: {
    backgroundColor: colors.ring,
  },
  horizontal: {
    marginInlineStart: { default: -1, ":first-child": 0 },
    borderStartStartRadius: { default: null, ":not(:first-child)": 0 },
    borderEndStartRadius: { default: null, ":not(:first-child)": 0 },
    borderStartEndRadius: { default: null, ":not(:last-child)": 0 },
    borderEndEndRadius: { default: null, ":not(:last-child)": 0 },
  },
  vertical: {
    marginBlockStart: { default: -1, ":first-child": 0 },
    borderStartStartRadius: { default: null, ":not(:first-child)": 0 },
    borderStartEndRadius: { default: null, ":not(:first-child)": 0 },
    borderEndStartRadius: { default: null, ":not(:last-child)": 0 },
    borderEndEndRadius: { default: null, ":not(:last-child)": 0 },
  },
});

export function useGroupSeam(kind: "control" | "separator" = "control"): SxInput {
  const group = React.useContext(GroupSeamContext);
  if (!group) return null;
  if (kind === "separator") {
    return [
      styles.host,
      group.orientation === "vertical" ? styles.vertical : styles.horizontal,
      group.fieldFocused && styles.separatorFieldFocused,
    ];
  }
  return [
    styles.host,
    group.orientation === "vertical" ? styles.vertical : styles.horizontal,
    group.fieldFocused && styles.fieldFocused,
  ];
}

export function GroupSeamReset({ children }: { children: React.ReactNode }) {
  return <GroupSeamContext.Provider value={null}>{children}</GroupSeamContext.Provider>;
}
