import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { colors, text } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    margin: 0,
    display: "grid",
    gap: "0.5rem",
    paddingInlineStart: "1.25rem",
    listStyle: "decimal",
    fontSize: text.sm,
    lineHeight: 1.625,
    color: colors.foreground,
  },
});

export type OrderedListProps = {
  id?: string;
  children?: React.ReactNode;
};

export function OrderedList({ id, children }: OrderedListProps) {
  return (
    <ol {...sx(styles.root)} id={id}>
      {children}
    </ol>
  );
}
