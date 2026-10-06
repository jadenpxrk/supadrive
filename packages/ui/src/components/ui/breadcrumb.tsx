import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import { IconChevronRight, IconDots } from "@tabler/icons-react";

import { sx, type SxProp, type WithSx } from "../../lib/stylex";
import { a11y, focus, icons } from "../../styles/common.stylex";
import { colors, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  list: {
    listStyleType: "none",
    listStylePosition: "inside",
    display: "flex",
    flexWrap: "nowrap",
    alignItems: "center",
    gap: "0.5rem",
    paddingInline: "0.25rem",
    margin: 0,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  item: {
    display: "inline-flex",
    minWidth: 0,
    alignItems: "center",
    gap: "0.375rem",
  },
  link: {
    display: "inline-flex",
    cursor: "pointer",
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
    textDecorationLine: "none",
  },
  page: {
    fontWeight: weights.medium,
    color: colors.foreground,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  separator: {
    display: "inline-flex",
    alignItems: "center",
    color: colors.mutedForeground,
    flexShrink: 0,
  },
  ellipsis: {
    display: "flex",
    width: "1.25rem",
    height: "1.25rem",
    alignItems: "center",
    justifyContent: "center",
  },
});

function Breadcrumb({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"nav">>) {
  return <nav aria-label="breadcrumb" data-slot="breadcrumb" {...props} {...sx(sxProp, className, style)} />;
}

function BreadcrumbList({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"ol">>) {
  return <ol data-slot="breadcrumb-list" {...props} {...sx([styles.list, sxProp], className, style)} />;
}

function BreadcrumbItem({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"li">>) {
  return <li data-slot="breadcrumb-item" {...props} {...sx([styles.item, sxProp], className, style)} />;
}

function BreadcrumbLink({
  className,
  render,
  sx: sxProp,
  style,
  ...props
}: useRender.ComponentProps<"a"> & { sx?: SxProp }) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      sx([styles.link, focus.ring, sxProp], className, style),
      props,
    ),
    render,
    state: {
      slot: "breadcrumb-link",
    },
  });
}

function BreadcrumbPage({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"span">>) {
  return (
    <span
      data-slot="breadcrumb-page"
      role="link"
      aria-disabled="true"
      aria-current="page"
      {...props}
      {...sx([styles.page, sxProp], className, style)}
    />
  );
}

function BreadcrumbSeparator({
  children,
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"li">>) {
  return (
    <li
      data-slot="breadcrumb-separator"
      role="presentation"
      aria-hidden="true"
      data-sds-icons=""
      {...props}
      {...sx([styles.separator, icons.sm, sxProp], className, style)}
    >
      {children ?? <IconChevronRight />}
    </li>
  );
}

function BreadcrumbEllipsis({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"span">>) {
  return (
    <span
      data-slot="breadcrumb-ellipsis"
      role="presentation"
      aria-hidden="true"
      data-sds-icons=""
      {...props}
      {...sx([styles.ellipsis, focus.ring, icons.md, sxProp], className, style)}
    >
      <IconDots />
      <span {...sx(a11y.srOnly)}>More</span>
    </span>
  );
}

export {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbEllipsis,
};
