import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { colors, radii, shadows } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "flex",
    width: "100%",
    touchAction: "none",
    userSelect: "none",
    alignItems: "center",
  },
  control: { position: "relative", display: "flex", width: "100%", alignItems: "center" },
  track: {
    position: "relative",
    height: "0.375rem",
    width: "100%",
    flexGrow: 1,
    overflow: "hidden",
    borderRadius: radii.full,
    backgroundColor: colors.muted,
  },
  indicator: { position: "absolute", height: "100%", backgroundColor: colors.primary },
  thumb: {
    display: "block",
    width: "1rem",
    height: "1rem",
    borderRadius: radii.full,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.primary,
    backgroundColor: colors.background,
    boxShadow: shadows.l1,
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.5 },
  },
});

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  sx: sxProp,
  style,
  ...props
}: WithSx<SliderPrimitive.Root.Props>) {
  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min];
  const thumbSlots =
    _values.length === 1
      ? ["thumb"]
      : _values.length === 2
        ? ["start", "end"]
        : Array.from(
            { length: _values.length },
            (_, thumbIndex) => `thumb-${thumbIndex}`,
          );

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
      {...sxState(() => [styles.root, sxProp], className, style)}
    >
      <SliderPrimitive.Control {...sx(styles.control)}>
        <SliderPrimitive.Track data-slot="slider-track" {...sx(styles.track)}>
          <SliderPrimitive.Indicator data-slot="slider-range" {...sx(styles.indicator)} />
        </SliderPrimitive.Track>
        {thumbSlots.map((thumbSlot) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={thumbSlot}
            {...sx([styles.thumb, focus.ring])}
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
