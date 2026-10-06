"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import * as React from "react";

import { sx, type SxProp, type WithSx } from "../../lib/stylex";
import { icons } from "../../styles/common.stylex";
import { breakpoints, colors, radii, shadows, text } from "../../styles/tokens.stylex";
import {
  GroupSeamContext,
  isGroupFieldTarget,
  useGroupSeam,
  type GroupOrientation,
} from "./group-seam";
import { Separator } from "./separator";

const styles = stylex.create({
  root: { display: "flex", width: "fit-content", alignItems: "stretch", isolation: "isolate" },
  vertical: { flexDirection: "column" },
  nested: { gap: "0.5rem" },
  text: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: "0.5rem",
    whiteSpace: "nowrap",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.muted,
    backgroundClip: "padding-box",
    paddingInline: "calc(0.75rem - 1px)",
    fontSize: { default: text.md, [breakpoints.sm]: text.sm },
    color: colors.mutedForeground,
    boxShadow: shadows.l1,
    outline: "none",
    transitionProperty: "box-shadow",
    "::before": {
      content: "''",
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      borderRadius: `calc(${radii.lg} - 1px)`,
      boxShadow: shadows.innerHighlightStrong,
    },
  },
  separator: { pointerEvents: "none", position: "relative", zIndex: 2, backgroundColor: colors.input },
});

export function Group({
  className,
  orientation,
  children,
  sx: sxProp,
  style,
  onFocusCapture,
  onBlurCapture,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  orientation?: GroupOrientation;
}): React.ReactElement {
  const seam = useGroupSeam();
  const resolved = orientation ?? "horizontal";
  const [fieldFocused, setFieldFocused] = React.useState(false);
  const nested = React.Children.toArray(children).some(
    (child) => React.isValidElement(child) && child.type === Group,
  );

  const syncFieldFocus = (root: EventTarget | null) => {
    if (!(root instanceof Element)) return;
    setFieldFocused(root.contains(document.activeElement) && isGroupFieldTarget(document.activeElement));
  };

  return (
    <div
      data-orientation={resolved}
      data-slot="group"
      role="group"
      {...props}
      onFocusCapture={(event) => {
        syncFieldFocus(event.currentTarget);
        onFocusCapture?.(event);
      }}
      onBlurCapture={(event) => {
        const root = event.currentTarget;
        requestAnimationFrame(() => syncFieldFocus(root));
        onBlurCapture?.(event);
      }}
      {...sx(
        [styles.root, resolved === "vertical" && styles.vertical, nested && styles.nested, seam, sxProp],
        className,
        style,
      )}
    >
      <GroupSeamContext.Provider value={{ orientation: resolved, fieldFocused }}>
        {children}
      </GroupSeamContext.Provider>
    </div>
  );
}

export function GroupText({
  className,
  render,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & { sx?: SxProp }): React.ReactElement {
  const seam = useGroupSeam();
  const defaultProps = {
    ...sx([styles.text, icons.menu, seam, sxProp], className),
    "data-slot": "group-text",
    "data-sds-icons": "",
  } as React.ComponentProps<"div">;

  return useRender({
    defaultTagName: "div",
    props: mergeProps(defaultProps, props),
    render,
  });
}

export function GroupSeparator({
  orientation = "vertical",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Separator>): React.ReactElement {
  const seam = useGroupSeam("separator");
  return (
    <Separator
      orientation={orientation}
      {...props}
      sx={[styles.separator, seam, sxProp] as SxProp}
    />
  );
}
