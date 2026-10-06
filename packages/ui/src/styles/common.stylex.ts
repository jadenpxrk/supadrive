import * as stylex from "@stylexjs/stylex";

import { colors, motion } from "./tokens.stylex";

/**
 * Replaces `ring-1 ring-ring ring-offset-2 ring-offset-background`. The outline
 * draws the 1px ring; the box-shadow fills the 2px offset with the page
 * background the way `ring-offset-*` did. The fill replaces a component's own
 * elevation shadow while focused, which is what the ring utilities did too.
 */
export const focus = stylex.create({
  ring: {
    outline: {
      default: "none",
      ":focus-visible": `1px solid ${colors.ring}`,
    },
    outlineOffset: 2,
    boxShadow: {
      default: null,
      ":focus-visible": `0 0 0 2px ${colors.background}`,
    },
  },
  ringAlways: {
    outline: `1px solid ${colors.ring}`,
    outlineOffset: 2,
    boxShadow: `0 0 0 2px ${colors.background}`,
  },
  ringInset: {
    outline: {
      default: "none",
      ":focus-visible": `1px solid ${colors.ring}`,
    },
    outlineOffset: -1,
  },
  none: {
    outline: "none",
  },
});

export const a11y = stylex.create({
  srOnly: {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
});

/**
 * Enter/exit animation shared by every floating surface. Direction and scale
 * come from custom properties the component sets from Base UI's `side` state,
 * so one pair of keyframes covers all placements.
 */
const enter = stylex.keyframes({
  from: {
    opacity: "var(--sds-enter-opacity, 0)",
    transform:
      "translate3d(var(--sds-enter-x, 0), var(--sds-enter-y, 0), 0) scale(var(--sds-enter-scale, 1))",
  },
});

const exit = stylex.keyframes({
  to: {
    opacity: "var(--sds-exit-opacity, 0)",
    transform:
      "translate3d(var(--sds-exit-x, 0), var(--sds-exit-y, 0), 0) scale(var(--sds-exit-scale, 1))",
  },
});

export const transitions = stylex.create({
  enter: {
    animationName: enter,
    animationDuration: motion.fast,
    animationTimingFunction: motion.easeEnter,
  },
  exit: {
    animationName: exit,
    animationDuration: motion.fast,
    animationTimingFunction: motion.easeEnter,
  },
  scaleIn: {
    "--sds-enter-scale": "0.95",
  },
  scaleOut: {
    "--sds-exit-scale": "0.95",
  },
});

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 1 },
  "50%": { opacity: 0.5 },
});

export const animations = stylex.create({
  spin: {
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  pulse: {
    animationName: pulse,
    animationDuration: "2s",
    animationTimingFunction: motion.easeDefault,
    animationIterationCount: "infinite",
  },
});

export const sideOffset = stylex.create({
  top: { "--sds-enter-y": "0.5rem" },
  bottom: { "--sds-enter-y": "-0.5rem" },
  left: { "--sds-enter-x": "0.5rem" },
  right: { "--sds-enter-x": "-0.5rem" },
  none: {},
});

export const popupSurface = stylex.create({
  base: {
    transformOrigin: "var(--transform-origin)",
    "--sds-enter-scale": "0.95",
    "--sds-exit-scale": "0.95",
  },
  originTop: { transformOrigin: "top" },
  originBottom: { transformOrigin: "bottom" },
  originLeft: { transformOrigin: "left" },
  originRight: { transformOrigin: "right" },
});

export type TransitionStatus = "starting" | "ending" | "idle" | undefined;

export function popupAnimation(state: {
  side?: string;
  transitionStatus?: TransitionStatus;
}) {
  return [
    popupSurface.base,
    sideStyle(state.side),
    state.transitionStatus === "starting" && transitions.enter,
    state.transitionStatus === "ending" && transitions.exit,
  ];
}

export function popupOrigin(side: string | undefined) {
  switch (side) {
    case "top":
      return popupSurface.originBottom;
    case "bottom":
      return popupSurface.originTop;
    case "left":
    case "inline-start":
      return popupSurface.originRight;
    case "right":
    case "inline-end":
      return popupSurface.originLeft;
    default:
      return popupSurface.base;
  }
}

export type Side =
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "inline-start"
  | "inline-end"
  | (string & {});

export function sideStyle(side: Side | undefined) {
  switch (side) {
    case "top":
      return sideOffset.top;
    case "bottom":
      return sideOffset.bottom;
    case "left":
    case "inline-start":
      return sideOffset.left;
    case "right":
    case "inline-end":
      return sideOffset.right;
    default:
      return sideOffset.none;
  }
}

/**
 * Sizes consumer-supplied icons. StyleX cannot target descendants, so the
 * `sds.compat` layer reads `--icon-size` from this style and `data-sds-icons`
 * marks the subtree it applies to.
 */
export const icons = stylex.create({
  xs: { "--icon-size": "0.75rem" },
  sm: { "--icon-size": "0.875rem" },
  md: { "--icon-size": "1rem" },
  lg: { "--icon-size": "1.125rem" },
  xl: { "--icon-size": "1.25rem" },
  /** Menu rows show a slightly larger icon on touch-sized viewports. */
  menu: { "--icon-size": { default: "1.125rem", "@media (min-width: 640px)": "1rem" } },
});

export const iconHost = { "data-sds-icons": "" } as const;
