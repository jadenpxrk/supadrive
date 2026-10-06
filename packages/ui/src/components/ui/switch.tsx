import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import * as stylex from "@stylexjs/stylex";

import { sxState, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, motion, radii, shadows } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    boxSizing: "border-box",
    display: "inline-flex",
    flexShrink: 0,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    alignItems: "center",
    justifyContent: "flex-start",
    borderRadius: radii.full,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: { default: colors.tintSecondary, ":hover": colors.tintPrimary },
    padding: "0.125rem",
    opacity: { default: null, ":disabled": 0.33 },
  },
  checked: {
    backgroundColor: { default: colors.bgAccentPrimary, ":hover": colors.bgAccentPrimary, ":active": colors.bgAccentPrimary },
  },
  sizeDefault: { height: "1.25rem", width: "2.25rem" },
  sizeSm: { height: "1rem", width: "1.75rem" },

  thumb: {
    pointerEvents: "none",
    display: "block",
    borderRadius: radii.full,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.borderPrimaryAlwaysBlack,
    backgroundColor: "#fff",
    backgroundClip: "padding-box",
    boxShadow: shadows.l1,
    outline: "none",
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: motion.easeDefault,
  },
  thumbDefault: { width: "1rem", height: "1rem" },
  thumbSm: { width: "0.75rem", height: "0.75rem" },
  thumbCheckedDefault: { transform: "translateX(0.875rem)" },
  thumbCheckedSm: { transform: "translateX(0.75rem)" },
});

function Switch({
  className,
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<SwitchPrimitive.Root.Props> & {
  size?: "sm" | "default";
}) {
  const isSm = size === "sm";

  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      {...props}
      {...sxState<SwitchPrimitive.Root.State>((state) => [
          styles.root,
          focus.ring,
          isSm ? styles.sizeSm : styles.sizeDefault,
          state.checked && styles.checked,
          sxProp,
        ], className, style)}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        {...sxState<SwitchPrimitive.Thumb.State>((state) => [
          styles.thumb,
          isSm ? styles.thumbSm : styles.thumbDefault,
          state.checked && (isSm ? styles.thumbCheckedSm : styles.thumbCheckedDefault),
        ])}
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
