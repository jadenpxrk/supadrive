import * as React from "react"
import { OTPInput, OTPInputContext } from "input-otp"
import * as stylex from "@stylexjs/stylex"
import { IconMinus } from "@tabler/icons-react"

import { sx, type WithSx } from "../../lib/stylex"
import { icons } from "../../styles/common.stylex"
import { colors, radii, text, weights } from "../../styles/tokens.stylex"

const styles = stylex.create({
  container: { display: "flex", alignItems: "center" },
  input: { cursor: { default: null, ":disabled": "not-allowed" } },
  group: { display: "inline-flex", alignItems: "center", gap: "0.5rem" },
  slot: {
    position: "relative",
    display: "inline-flex",
    width: "2rem",
    height: "2rem",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.field,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.normal,
    outlineWidth: 0,
  },
  slotActive: { borderColor: colors.ring },
  fakeCaret: {
    pointerEvents: "none",
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  caret: { height: "1rem", width: 1, backgroundColor: colors.foreground },
  separator: {
    display: "flex",
    alignItems: "center",
    paddingInline: "0.5rem",
    color: colors.mutedForeground,
  },
})

function InputOTP({
  className,
  containerClassName,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<typeof OTPInput>> & {
  containerClassName?: string
}) {
  const container = sx(styles.container, containerClassName)
  return (
    <OTPInput
      data-slot="input-otp"
      containerClassName={container.className}
      spellCheck={false}
      {...props}
      {...sx([styles.input, sxProp], className, style)}
    />
  )
}

function InputOTPGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="input-otp-group" {...props} {...sx([styles.group, sxProp], className, style)} />
}

function InputOTPSlot({
  index,
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  index: number
}) {
  const inputOTPContext = React.use(OTPInputContext)
  const { char, hasFakeCaret, isActive } = inputOTPContext?.slots[index] ?? {}

  return (
    <div
      data-slot="input-otp-slot"
      data-active={isActive}
      {...props}
      {...sx([styles.slot, isActive && styles.slotActive, sxProp], className, style)}
    >
      {char}
      {hasFakeCaret && (
        <div {...sx(styles.fakeCaret)}>
          <div {...sx(styles.caret)} />
        </div>
      )}
    </div>
  )
}

function InputOTPSeparator({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="input-otp-separator"
      data-sds-icons=""
      aria-hidden="true"
      {...props}
      {...sx([styles.separator, icons.md, sxProp], className, style)}
    >
      <IconMinus />
    </div>
  )
}

export { InputOTP, InputOTPGroup, InputOTPSlot, InputOTPSeparator }
