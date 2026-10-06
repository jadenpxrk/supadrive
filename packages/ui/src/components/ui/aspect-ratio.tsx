import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"

const styles = stylex.create({
  root: (ratio: number) => ({
    position: "relative",
    width: "100%",
    aspectRatio: ratio,
  }),
})

function AspectRatio({
  ratio,
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & { ratio: number }) {
  return <div data-slot="aspect-ratio" {...props} {...sx([styles.root(ratio), sxProp], className, style)} />
}

export { AspectRatio }
