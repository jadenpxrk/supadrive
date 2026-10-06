import * as React from "react"
import * as stylex from "@stylexjs/stylex"
import { IconChevronLeft, IconChevronRight, IconDots } from "@tabler/icons-react"

import { sx, type WithSx } from "../../lib/stylex"
import { a11y, iconHost, icons } from "../../styles/common.stylex"
import { breakpoints, colors } from "../../styles/tokens.stylex"
import { buttonVariants, type ButtonVariantProps } from "./button-variants"

const styles = stylex.create({
  root: { marginInline: "auto", display: "flex", width: "100%", justifyContent: "center" },
  content: { display: "flex", alignItems: "center", gap: "0.125rem", margin: 0, padding: 0, listStyle: "none" },
  item: { listStyle: "none" },
  link: { textDecoration: "none" },
  linkActive: {
    cursor: "default",
    pointerEvents: "none",
    backgroundImage: { default: "none", ":hover": "none" },
    backgroundColor: { default: colors.bgElevatedTransparent, ":hover": colors.bgElevatedTransparent },
    color: { default: colors.textPrimary, ":hover": colors.textPrimary },
  },
  previous: { paddingInlineStart: "0.375rem" },
  next: { paddingInlineEnd: "0.375rem" },
  label: { display: { default: "none", [breakpoints.sm]: "block" } },
  ellipsis: { display: "flex", width: "2rem", height: "2rem", alignItems: "center", justifyContent: "center" },
})

function Pagination({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"nav">>) {
  return (
    <nav
      aria-label="pagination"
      role="navigation"
      data-slot="pagination"
      {...props}
      {...sx([styles.root, sxProp], className, style)}
    />
  )
}

function PaginationContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"ul">>) {
  return <ul data-slot="pagination-content" {...props} {...sx([styles.content, sxProp], className, style)} />
}

function PaginationItem({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"li">>) {
  return <li data-slot="pagination-item" {...props} {...sx([styles.item, sxProp], className, style)} />
}

type PaginationLinkProps = {
  isActive?: boolean
} & Pick<ButtonVariantProps, "size"> &
  WithSx<React.ComponentProps<"a">>

function PaginationLink({
  className,
  isActive,
  size = "icon",
  children,
  sx: sxProp,
  style,
  ...props
}: PaginationLinkProps) {
  return (
    <a
      aria-current={isActive ? "page" : undefined}
      data-slot="pagination-link"
      data-active={isActive}
      {...iconHost}
      {...props}
      {...sx([
          buttonVariants({ variant: isActive ? "outline" : "ghost", size }),
          styles.link,
          isActive && styles.linkActive,
          sxProp,
        ], className, style)}
    >
      {children}
    </a>
  )
}

function PaginationPrevious({
  text = "Previous",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof PaginationLink> & { text?: string }) {
  return (
    <PaginationLink
      aria-label="Go to previous page"
      size="default"
      {...props}
      sx={[styles.previous, sxProp]}
    >
      <IconChevronLeft data-icon="inline-start" />
      <span {...sx(styles.label)}>{text}</span>
    </PaginationLink>
  )
}

function PaginationNext({
  text = "Next",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof PaginationLink> & { text?: string }) {
  return (
    <PaginationLink
      aria-label="Go to next page"
      size="default"
      {...props}
      sx={[styles.next, sxProp]}
    >
      <span {...sx(styles.label)}>{text}</span>
      <IconChevronRight data-icon="inline-end" />
    </PaginationLink>
  )
}

function PaginationEllipsis({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"span">>) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      data-sds-icons=""
      {...props}
      {...sx([styles.ellipsis, icons.md, sxProp], className, style)}
    >
      <IconDots />
      <span {...sx(a11y.srOnly)}>More pages</span>
    </span>
  )
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
}
