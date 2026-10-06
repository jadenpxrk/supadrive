import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { animations } from "../../styles/common.stylex"
import { colors, radii } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: { borderRadius: radii.md, backgroundColor: colors.muted },
})

function Skeleton({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="skeleton" {...props} {...sx([styles.root, animations.pulse, sxProp], className, style)} />
}

export { Skeleton }
