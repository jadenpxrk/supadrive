"use client";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import * as stylex from "@stylexjs/stylex";
import { IconCheck } from "@tabler/icons-react";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus, icons } from "../../styles/common.stylex";
import { colors, radii } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    width: "1rem",
    height: "1rem",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.controlSurface,
    cursor: { default: null, ":disabled": "not-allowed" },
    opacity: { default: null, ":disabled": 0.5 },
  },
  checked: {
    borderColor: colors.bgAccentPrimary,
    backgroundColor: colors.bgAccentPrimary,
  },
  indicator: { display: "grid", color: colors.textAlwaysWhite },
});

function Checkbox({ className, sx: sxProp, style, ...props }: WithSx<CheckboxPrimitive.Root.Props>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      {...props}
      {...sxState<CheckboxPrimitive.Root.State>((state) => [styles.root, focus.ring, (state.checked || state.indeterminate) && styles.checked, sxProp], className, style)}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        data-sds-icons=""
        {...sx([styles.indicator, icons.sm])}
      >
        <IconCheck />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
