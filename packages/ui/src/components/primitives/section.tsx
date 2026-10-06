import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { Heading } from "./heading";

const styles = stylex.create({
  root: { display: "grid", gap: "1rem" },
  padded: { paddingBlock: "1rem" },
});

export type SectionProps = {
  accessibilityLabel?: string;
  heading?: string;
  padding?: "base" | "none";
  children?: React.ReactNode;
};

export function Section({ accessibilityLabel, heading, padding = "base", children }: SectionProps) {
  return (
    <section aria-label={accessibilityLabel} {...sx([styles.root, padding === "base" && styles.padded])}>
      {heading ? <Heading>{heading}</Heading> : null}
      {children}
    </section>
  );
}
