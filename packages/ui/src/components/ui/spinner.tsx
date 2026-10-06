import type * as React from "react"
import * as stylex from "@stylexjs/stylex"

import { sx, type SxProp } from "../../lib/stylex"
import { animations } from "../../styles/common.stylex"

const styles = stylex.create({
  root: { width: "1rem", height: "1rem", flexShrink: 0 },
})

type SpinnerProps = React.ComponentProps<"svg"> & { sx?: SxProp }

function Spinner({ className, sx: sxProp, style, ...props }: SpinnerProps) {
  return (
    <svg
      role="status"
      aria-label="Loading"
      viewBox="0 0 16 16"
      fill="none"
      {...props}
      {...sx([styles.root, animations.spin, sxProp], className, style)}
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray="22 16"
      />
    </svg>
  )
}

export { Spinner, type SpinnerProps }
