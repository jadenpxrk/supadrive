import { Separator as SeparatorPrimitive } from "@base-ui/react/separator"
import * as stylex from "@stylexjs/stylex"

import { sx, sxState, type WithSx } from "../../lib/stylex"
import { colors } from "../../styles/tokens.stylex"

const styles = stylex.create({
  root: { flexShrink: 0, backgroundColor: colors.borderSecondary, borderWidth: 0 },
  horizontal: { height: 1, width: "100%" },
  vertical: { width: 1, height: "100%" },
})

function Separator({
  className,
  orientation = "horizontal",
  sx: sxProp,
  style,
  ...props
}: WithSx<SeparatorPrimitive.Props>) {
  return (
    <SeparatorPrimitive
      data-slot="separator"
      orientation={orientation}
      {...props}
      {...sxState(() => [styles.root, orientation === "vertical" ? styles.vertical : styles.horizontal, sxProp], className, style)}
    />
  )
}

export { Separator }
