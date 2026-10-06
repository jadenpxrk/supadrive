import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { IconSelector } from "@tabler/icons-react";

import { sx, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, radii, text } from "../../styles/tokens.stylex";
import { useGroupSeam } from "./group-seam";

type NativeSelectProps = Omit<WithSx<React.ComponentProps<"select">>, "size"> & {
  size?: "sm" | "default";
};

const styles = stylex.create({
  wrapper: { position: "relative", width: "fit-content" },
  select: {
    width: "100%",
    minWidth: 0,
    appearance: "none",
    userSelect: "none",
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.input,
    backgroundColor: colors.field,
    paddingInlineStart: "0.625rem",
    paddingInlineEnd: "2rem",
    color: colors.foreground,
    opacity: { default: null, ":disabled": 0.5 },
  },
  sm: { height: "1.5rem", paddingBlock: 0, fontSize: text.xs, lineHeight: text.xsLineHeight },
  default: { height: "1.75rem", paddingBlock: "0.125rem", fontSize: text.nav, lineHeight: text.navLineHeight },
  wrapperClipped: { overflow: "hidden" },
  icon: {
    pointerEvents: "none",
    position: "absolute",
    insetInlineEnd: "0.625rem",
    top: "50%",
    width: "1rem",
    height: "1rem",
    transform: "translateY(-50%)",
    userSelect: "none",
    color: colors.mutedForeground,
  },
  option: { backgroundColor: "Canvas", color: "CanvasText" },
});

function NativeSelect({ className, size = "default", sx: sxProp, style, ...props }: NativeSelectProps) {
  const seam = useGroupSeam();
  return (
    <div
      data-slot="native-select-wrapper"
      data-size={size}
      {...sx([styles.wrapper, seam && styles.wrapperClipped, seam])}
    >
      {/* `className`, `style` and `sx` target the control, not the wrapper. */}
      <select
        data-slot="native-select"
        data-size={size}
        {...props}
        {...sx([styles.select, styles[size], focus.ring, sxProp], className, style)}
      />
      <IconSelector {...sx(styles.icon)} aria-hidden="true" data-slot="native-select-icon" />
    </div>
  );
}

function NativeSelectOption({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"option">>) {
  return (
    <option data-slot="native-select-option" {...props} {...sx([styles.option, sxProp], className, style)} />
  );
}

function NativeSelectOptGroup({
  className,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"optgroup">>) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      {...props}
      {...sx([styles.option, sxProp], className, style)}
    />
  );
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
