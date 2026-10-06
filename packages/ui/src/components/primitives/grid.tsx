import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { breakpoints } from "../../styles/tokens.stylex";
import {
  accessibilityProps,
  boxStyles,
  gapStyles,
  type BoxStyleFields,
  type ResponsiveSpacePair,
  type Space,
} from "./shared";
import {
  alignContentStyle,
  alignItemsStyle,
  justifyContentStyle,
  justifyItemsStyle,
  type AlignContentKeyword,
  type AlignItemsKeyword,
  type JustifyContentKeyword,
} from "./alignment.stylex";

type GridTemplate = "none" | "one" | "two" | "three" | "four" | "sidebar" | "content-sidebar";

const styles = stylex.create({
  root: { display: "grid" },
  one: { gridTemplateColumns: "1fr" },
  two: { gridTemplateColumns: { default: "1fr", [breakpoints.md]: "repeat(2, minmax(0, 1fr))" } },
  three: { gridTemplateColumns: { default: "1fr", [breakpoints.md]: "repeat(3, minmax(0, 1fr))" } },
  four: {
    gridTemplateColumns: {
      default: "1fr",
      [breakpoints.sm]: "repeat(2, minmax(0, 1fr))",
      [breakpoints.xl]: "repeat(4, minmax(0, 1fr))",
    },
  },
  sidebar: {
    gridTemplateColumns: { default: "1fr", [breakpoints.lg]: "16rem minmax(0, 1fr)" },
  },
  contentSidebar: {
    gridTemplateColumns: { default: "1fr", [breakpoints.lg]: "minmax(0, 1fr) 20rem" },
  },
});

const templates = {
  none: null,
  one: styles.one,
  two: styles.two,
  three: styles.three,
  four: styles.four,
  sidebar: styles.sidebar,
  "content-sidebar": styles.contentSidebar,
} satisfies Record<GridTemplate, unknown>;

export type GridProps = BoxStyleFields & {
  alignItems?: AlignItemsKeyword;
  justifyItems?: AlignItemsKeyword;
  placeItems?: AlignItemsKeyword;
  alignContent?: AlignContentKeyword;
  justifyContent?: JustifyContentKeyword;
  placeContent?: JustifyContentKeyword;
  gap?: ResponsiveSpacePair;
  rowGap?: "" | Space;
  columnGap?: "" | Space;
  gridTemplateColumns?: GridTemplate;
  gridTemplateRows?: "none";
  children?: React.ReactNode;
};

export function Grid({
  alignItems,
  justifyItems,
  placeItems,
  alignContent,
  justifyContent,
  placeContent,
  gap = "none",
  rowGap,
  columnGap,
  gridTemplateColumns = "none",
  children,
  ...props
}: GridProps) {
  return (
    <div
      {...accessibilityProps(props)}
      {...sx([
        styles.root,
        alignItemsStyle(placeItems ?? alignItems),
        justifyItemsStyle(placeItems ?? justifyItems),
        alignContentStyle(alignContent),
        justifyContentStyle(placeContent ?? justifyContent),
        templates[gridTemplateColumns],
        gapStyles(gap, rowGap, columnGap),
        boxStyles(props),
      ])}
    >
      {children}
    </div>
  );
}
