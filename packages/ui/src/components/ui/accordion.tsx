"use client";

import type * as React from "react";
import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";
import * as stylex from "@stylexjs/stylex";
import { ChevronDownIcon } from "lucide-react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, motion, radii, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: { display: "grid" },
  item: {
    borderBottomWidth: { default: 1, ":last-child": 0 },
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  header: { display: "flex" },
  trigger: {
    display: "flex",
    flex: 1,
    cursor: { default: "pointer", ":disabled": "default" },
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "1rem",
    borderRadius: radii.md,
    borderWidth: 0,
    backgroundColor: "transparent",
    paddingBlock: "1rem",
    textAlign: "left",
    fontFamily: "inherit",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
    color: "inherit",
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.64 },
  },
  indicator: {
    pointerEvents: "none",
    width: "1rem",
    height: "1rem",
    flexShrink: 0,
    translate: "0 0.125rem",
    opacity: 0.8,
    transitionProperty: "transform",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
  },
  indicatorOpen: { transform: "rotate(180deg)" },
  panel: {
    height: "var(--accordion-panel-height)",
    overflow: "hidden",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
    transitionProperty: "height",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
  },
  panelCollapsed: { height: 0 },
  content: { paddingTop: 0, paddingBottom: "1rem" },
});

function Accordion({ className, sx: sxProp, style, ...props }: WithSx<AccordionPrimitive.Root.Props>) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      {...props}
      {...sxState<AccordionPrimitive.Root.State>(() => [styles.root, sxProp], className, style)}
    />
  );
}

function AccordionItem({ className, sx: sxProp, style, ...props }: WithSx<AccordionPrimitive.Item.Props>) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      {...props}
      {...sxState(() => [styles.item, sxProp], className, style)}
    />
  );
}

function AccordionTrigger({
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<AccordionPrimitive.Trigger.Props>) {
  return (
    <AccordionPrimitive.Header {...sx(styles.header)}>
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        render={(triggerProps, state) => (
          <button {...triggerProps}>
            {children}
            <ChevronDownIcon
              data-slot="accordion-indicator"
              aria-hidden
              {...sx([styles.indicator, state.open && styles.indicatorOpen])}
            />
          </button>
        )}
        {...props}
        {...sxState(() => [styles.trigger, focus.ring, sxProp], className, style)}
      />
    </AccordionPrimitive.Header>
  );
}

function AccordionContent({
  className,
  style,
  children,
  sx: sxProp,
  ...props
}: WithSx<
  // `className`/`style` are forwarded to the inner content element, which has
  // no Base UI state to resolve a callback against.
  Omit<AccordionPrimitive.Panel.Props, "className" | "style"> & {
    className?: string;
    style?: React.CSSProperties;
  }
>) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-panel"
      {...props}
      {...sxState<AccordionPrimitive.Panel.State>((state) => [
        styles.panel,
        (state.transitionStatus === "starting" || state.transitionStatus === "ending") && styles.panelCollapsed,
      ])}
    >
      <div {...sx([styles.content, sxProp], className, style)}>{children}</div>
    </AccordionPrimitive.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
