import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { breakpoints } from "../../styles/tokens.stylex";
import { Heading } from "./heading";
import { Stack } from "./stack";

const styles = stylex.create({
  root: {
    marginInline: "auto",
    display: "grid",
    width: "100%",
    gap: "1.5rem",
    paddingInline: "1.5rem",
    paddingBlock: "1.75rem",
  },
  sizeSmall: { maxWidth: "48rem" },
  sizeBase: { maxWidth: "64rem" },
  sizeLarge: { maxWidth: "80rem" },
  header: { display: "grid", gap: "0.75rem" },
  breadcrumbs: { display: "flex", alignItems: "center", gap: "0.5rem" },
  titleRow: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "1rem" },
  actions: { display: "flex", flexShrink: 0, alignItems: "center", gap: "0.5rem" },
  withAside: {
    display: "grid",
    gap: "1.5rem",
    gridTemplateColumns: { default: null, [breakpoints.lg]: "minmax(0, 1fr) 20rem" },
  },
});

const sizes = {
  small: styles.sizeSmall,
  base: styles.sizeBase,
  large: styles.sizeLarge,
} as const;

export type PageProps = {
  inlineSize?: "base" | "small" | "large";
  heading?: string;
  aside?: React.ReactNode;
  primaryAction?: React.ReactNode;
  secondaryActions?: React.ReactNode;
  breadcrumbActions?: React.ReactNode;
  children?: React.ReactNode;
};

export function Page({
  inlineSize = "base",
  heading,
  aside,
  primaryAction,
  secondaryActions,
  breadcrumbActions,
  children,
}: PageProps) {
  const actions = primaryAction || secondaryActions || breadcrumbActions;
  return (
    <main {...sx([styles.root, sizes[inlineSize]])}>
      {heading || actions ? (
        <header {...sx(styles.header)}>
          {breadcrumbActions ? <div {...sx(styles.breadcrumbs)}>{breadcrumbActions}</div> : null}
          <div {...sx(styles.titleRow)}>
            {heading ? <Heading>{heading}</Heading> : <span />}
            {actions ? (
              <div {...sx(styles.actions)}>
                {secondaryActions}
                {primaryAction}
              </div>
            ) : null}
          </div>
        </header>
      ) : null}
      {aside ? (
        <div {...sx(styles.withAside)}>
          <Stack gap="large">{children}</Stack>
          <aside>{aside}</aside>
        </div>
      ) : (
        children
      )}
    </main>
  );
}
