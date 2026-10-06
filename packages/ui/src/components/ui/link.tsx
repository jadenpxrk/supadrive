import * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { colors, weights } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: {
    color: { default: colors.textLink, ":hover": colors.textLinkStrong },
    cursor: "pointer",
    fontWeight: weights.medium,
    textDecoration: { default: "none", ":hover": "none" },
  },
})

function Link({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"a">>) {
  return <a {...props} {...sx([styles.root, sxProp], className, style)} />
}

export { Link }
