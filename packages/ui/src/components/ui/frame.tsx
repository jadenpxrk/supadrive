import * as stylex from "@stylexjs/stylex";
import type * as React from "react";

import { sx, type WithSx } from "../../lib/stylex";
import { colors, radii, shadows, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.xl2,
    backgroundColor: `color-mix(in srgb, ${colors.muted} 72%, transparent)`,
    padding: "0.25rem",
  },
  panel: {
    position: "relative",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.background,
    backgroundClip: "padding-box",
    padding: "1.25rem",
    boxShadow: shadows.l1,
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.xl} - 1px)`,
      boxShadow: shadows.innerHighlight,
    },
  },
  header: { display: "flex", flexDirection: "column", paddingInline: "1.25rem", paddingBlock: "1rem" },
  title: { fontWeight: weights.semibold, fontSize: text.sm, lineHeight: text.smLineHeight },
  description: { color: colors.mutedForeground, fontSize: text.sm, lineHeight: text.smLineHeight },
  footer: { paddingInline: "1.25rem", paddingBlock: "1rem" },
});

export function Frame({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return <div data-slot="frame" {...props} {...sx([styles.root, sxProp], className, style)} />;
}

export function FramePanel({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return <div data-slot="frame-panel" {...props} {...sx([styles.panel, sxProp], className, style)} />;
}

export function FrameHeader({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"header">>): React.ReactElement {
  return (
    <header data-slot="frame-panel-header" {...props} {...sx([styles.header, sxProp], className, style)} />
  );
}

export function FrameTitle({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return <div data-slot="frame-panel-title" {...props} {...sx([styles.title, sxProp], className, style)} />;
}

export function FrameDescription({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">>): React.ReactElement {
  return (
    <div
      data-slot="frame-panel-description"
      {...props}
      {...sx([styles.description, sxProp], className, style)}
    />
  );
}

export function FrameFooter({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"footer">>): React.ReactElement {
  return (
    <footer data-slot="frame-panel-footer" {...props} {...sx([styles.footer, sxProp], className, style)} />
  );
}
