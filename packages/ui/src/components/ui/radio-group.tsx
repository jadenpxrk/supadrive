import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, radii } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: { display: "grid", width: "100%", gap: "0.5rem" },
  item: {
    position: "relative",
    display: "flex",
    width: "1rem",
    height: "1rem",
    flexShrink: 0,
    cursor: "pointer",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.full,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
  },
  itemChecked: { borderColor: colors.primary },
  itemDisabled: { cursor: "not-allowed", opacity: 0.5 },
  indicator: { position: "relative", display: "flex", alignItems: "center", justifyContent: "center" },
  dot: { position: "absolute", width: "0.5rem", height: "0.5rem", borderRadius: radii.full, backgroundColor: colors.primary },
});

function RadioGroup({ className, sx: sxProp, style, ...props }: WithSx<RadioGroupPrimitive.Props>) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    />
  );
}

function RadioGroupItem({ className, sx: sxProp, style, ...props }: WithSx<RadioPrimitive.Root.Props>) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      {...props}
      {...sxState<RadioPrimitive.Root.State>((state) => [
          styles.item,
          focus.ring,
          state.checked && styles.itemChecked,
          state.disabled && styles.itemDisabled,
          sxProp,
        ], className, style)}
    >
      <RadioPrimitive.Indicator data-slot="radio-group-indicator" {...sx(styles.indicator)}>
        <span {...sx(styles.dot)} />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
