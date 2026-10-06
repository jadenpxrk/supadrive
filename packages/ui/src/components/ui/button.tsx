import { Button as ButtonPrimitive } from "@base-ui/react/button"
import type * as React from "react"

import { sxState, type SxProp } from "../../lib/stylex"
import { iconHost } from "../../styles/common.stylex"
import { buttonExtraStyles, buttonVariants, type ButtonVariantProps } from "./button-variants"
import { useGroupSeam } from "./group-seam"

type ButtonProps = ButtonPrimitive.Props &
  ButtonVariantProps & {
    loading?: boolean
    /**
     * Base UI's own `Button` state has no pressed flag; as a trigger it is
     * inferred from the host attributes (see below), so this is only needed to
     * drive the styling from something else.
     */
    pressed?: boolean
    sx?: SxProp
  }

/**
 * Base UI triggers (Menu, Popover, Select, ...) mark their host element with
 * `data-popup-open` / `data-pressed`. When a Button *is* that host — the
 * `render={<Button />}` pattern — those land here as props, which is the only
 * place the state is observable: StyleX has no self-attribute selector, and
 * `ButtonState` does not carry it.
 */
function isAttributeOn(value: unknown): boolean {
  // Base UI renders the attribute bare (`data-popup-open=""`) when on and omits
  // it when off. Anything falsy — including an explicit `false` or `"false"` —
  // counts as off, so a future Base UI that always passes the prop cannot leave
  // the button stuck in its pressed state.
  return value === true || value === "" || value === "true"
}

function isHostPressed(props: Record<string, unknown>): boolean {
  return isAttributeOn(props["data-popup-open"]) || isAttributeOn(props["data-pressed"])
}

function Button({
  className,
  style,
  variant = "default",
  size = "default",
  radius = "default",
  layout = "default",
  children,
  disabled,
  loading = false,
  pressed,
  type,
  sx: sxProp,
  ...props
}: ButtonProps) {
  const resolvedSize = variant === "inline" && size === "default" ? "inline" : size
  const isDisabled = Boolean(disabled || loading)
  const isPressed = pressed ?? isHostPressed(props as Record<string, unknown>)
  const seam = useGroupSeam()

  return (
    <ButtonPrimitive
      data-slot="button"
      data-loading={loading ? "" : undefined}
      data-sds-start-icon={layout === "full-center-with-start-icon" ? "" : undefined}
      aria-disabled={loading || undefined}
      disabled={isDisabled}
      type={type ?? ("button" as React.ButtonHTMLAttributes<HTMLButtonElement>["type"])}
      {...iconHost}
      {...props}
      {...sxState<ButtonPrimitive.State>(
        () => [
          buttonVariants({ variant, size: resolvedSize, radius, layout, pressed: isPressed }),
          loading && buttonExtraStyles.loading,
          seam,
          sxProp,
        ],
        className,
        style,
      )}
    >
      {children}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants, type ButtonProps }
