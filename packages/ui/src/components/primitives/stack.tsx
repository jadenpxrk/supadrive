import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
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
  type AlignContentKeyword,
  type AlignItemsKeyword,
  type JustifyContentKeyword,
} from "./alignment.stylex";

const styles = stylex.create({
  root: { display: "flex" },
  block: { flexDirection: "column" },
  inline: { flexDirection: "row" },
});

export type StackProps = BoxStyleFields & {
  justifyContent?: JustifyContentKeyword;
  alignItems?: AlignItemsKeyword;
  alignContent?: AlignContentKeyword;
  gap?: ResponsiveSpacePair;
  rowGap?: "" | Space;
  columnGap?: "" | Space;
  direction?: "block" | "inline";
  children?: React.ReactNode;
};

export function Stack({
  justifyContent = "normal",
  alignItems = "normal",
  alignContent = "normal",
  gap = "none",
  rowGap,
  columnGap,
  direction = "block",
  children,
  ...props
}: StackProps) {
  return (
    <div
      {...accessibilityProps(props)}
      {...sx([
        styles.root,
        direction === "inline" ? styles.inline : styles.block,
        justifyContentStyle(justifyContent),
        alignItemsStyle(alignItems),
        alignContentStyle(alignContent),
        gapStyles(gap, rowGap, columnGap),
        boxStyles(props),
      ])}
    >
      {children}
    </div>
  );
}
