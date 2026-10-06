"use client"
import { Toggle as TogglePrimitive } from "@base-ui/react/toggle"

import { sxState, type WithSx } from "../../lib/stylex"
import { iconHost } from "../../styles/common.stylex"
import { toggleVariants, type ToggleVariantProps } from "./toggle-variants"

function Toggle({
  className,
  variant = "default",
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<TogglePrimitive.Props> & ToggleVariantProps) {
  return (
    <TogglePrimitive
      data-slot="toggle"
      {...iconHost}
      {...props}
      {...sxState<TogglePrimitive.State>((state) => [toggleVariants({ variant, size, pressed: state.pressed }), sxProp], className, style)}
    />
  )
}

export { Toggle }
