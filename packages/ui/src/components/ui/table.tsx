"use client"

import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { breakpoints, colors, text, weights } from "../../styles/tokens.stylex"

/** Only body rows drop their bottom border on the last row. */
const TableSectionContext = React.createContext<"head" | "body" | "foot">("body")

const styles = stylex.create({
  container: {
    containerType: "inline-size",
    position: "relative",
    width: "100%",
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  table: {
    width: "100%",
    captionSide: "bottom",
    overflowX: "clip",
    borderCollapse: "collapse",
    borderSpacing: 0,
    tableLayout: "auto",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.textSecondary,
  },
  header: { borderColor: colors.borderSecondary },
  footer: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.borderSecondary,
    backgroundColor: colors.tintSecondary,
    fontWeight: weights.medium,
  },
  /**
   * Restates the default: StyleX merges by property, so a `null` default here
   * would erase `row`'s border for every body row, not just the last.
   */
  rowLast: { borderBottomWidth: { default: 1, ":last-child": 0 } },
  row: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSecondary,
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    backgroundColor: { default: null, ":hover": colors.tintSecondary },
    color: { default: null, ":hover": colors.textPrimary },
  },
  head: {
    backgroundColor: "transparent",
    color: colors.textPrimary,
    paddingBlock: "0.625rem",
    paddingInline: { default: "0.5rem", [breakpoints.sm]: "1rem" },
    textAlign: "left",
    verticalAlign: "middle",
    fontWeight: weights.medium,
    whiteSpace: "nowrap",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
  },
  cell: {
    paddingBlock: "0.75rem",
    paddingInline: { default: "0.5rem", [breakpoints.sm]: "1rem" },
    verticalAlign: "middle",
    whiteSpace: "nowrap",
  },
  caption: {
    marginTop: "1rem",
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.textSecondary,
  },
})

function Table({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"table">>) {
  return (
    <div data-slot="table-container" {...sx(styles.container)}>
      <table data-slot="table" {...props} {...sx([styles.table, sxProp], className, style)} />
    </div>
  )
}

function TableHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"thead">>) {
  return (
    <TableSectionContext.Provider value="head">
      <thead data-slot="table-header" {...props} {...sx([styles.header, sxProp], className, style)} />
    </TableSectionContext.Provider>
  )
}

function TableBody({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"tbody">>) {
  return (
    <TableSectionContext.Provider value="body">
      <tbody data-slot="table-body" {...props} {...sx(sxProp, className, style)} />
    </TableSectionContext.Provider>
  )
}

function TableFooter({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"tfoot">>) {
  return (
    <TableSectionContext.Provider value="foot">
      <tfoot data-slot="table-footer" {...props} {...sx([styles.footer, sxProp], className, style)} />
    </TableSectionContext.Provider>
  )
}

function TableRow({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"tr">>) {
  const section = React.useContext(TableSectionContext)
  return (
    <tr
      data-slot="table-row"
      {...props}
      {...sx([styles.row, section === "body" && styles.rowLast, sxProp], className, style)}
    />
  )
}

function TableHead({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"th">>) {
  return <th data-slot="table-head" {...props} {...sx([styles.head, sxProp], className, style)} />
}

function TableCell({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"td">>) {
  return <td data-slot="table-cell" {...props} {...sx([styles.cell, sxProp], className, style)} />
}

function TableCaption({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"caption">>) {
  return <caption data-slot="table-caption" {...props} {...sx([styles.caption, sxProp], className, style)} />
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
