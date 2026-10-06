import * as stylex from "@stylexjs/stylex";

import { focus } from "./common.stylex";
import { breakpoints, colors, layers, motion, radii, shadows, text, weights } from "./tokens.stylex";

export const dialogSurface = stylex.create({
  trigger: { cursor: "pointer" },

  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: layers.modal,
    backgroundColor: colors.bgScrim,
    backdropFilter: "blur(4px)",
    opacity: 1,
    transitionProperty: "opacity, backdrop-filter",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
  },
  backdropHidden: { opacity: 0 },

  viewport: {
    position: "fixed",
    inset: 0,
    zIndex: layers.modal,
    display: "grid",
    overflowY: "auto",
    padding: "1rem",
    scrollbarWidth: "none",
    "::-webkit-scrollbar": { display: "none", width: 0, height: 0 },
  },
  viewportCenter: { placeItems: "center" },
  viewportTop: { alignItems: "start", justifyItems: "center", paddingTop: "15vh" },
  viewportBottomStick: {
    alignItems: { default: null, [breakpoints.maxSm]: "end" },
    padding: { default: "1rem", [breakpoints.maxSm]: 0 },
  },

  content: {
    position: "relative",
    zIndex: layers.modal,
    display: "flex",
    maxHeight: "100%",
    width: "100%",
    maxWidth: "480px",
    transformOrigin: "center",
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: radii.xl,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
    backgroundClip: "padding-box",
    color: colors.textPrimary,
    boxShadow: shadows.l4Wax,
    outline: "none",
    "--dialog-padding-x": "20px",
    "--dialog-padding-y": "20px",
    transitionProperty: "scale, opacity, translate",
    transitionDuration: motion.normal,
    transitionTimingFunction: motion.easeDefault,
    willChange: "transform",
  },
  contentHidden: {
    opacity: 0,
    scale: { default: null, [breakpoints.sm]: 0.98 },
  },
  contentBottomStick: {
    maxWidth: { default: "480px", [breakpoints.maxSm]: "none" },
    transformOrigin: { default: "center", [breakpoints.maxSm]: "bottom" },
    borderEndStartRadius: { default: radii.xl, [breakpoints.maxSm]: 0 },
    borderEndEndRadius: { default: radii.xl, [breakpoints.maxSm]: 0 },
  },
  contentBottomStickHidden: {
    translate: { default: null, [breakpoints.maxSm]: "0 1rem" },
  },
  contentDimmed: {
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      backgroundColor: "rgb(0 0 0 / 0.05)",
    },
  },

  close: {
    position: "absolute",
    insetInlineEnd: "0.625rem",
    top: "0.625rem",
    display: "inline-flex",
    width: "1.375rem",
    height: "1.375rem",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover": colors.tintSecondary },
    color: { default: colors.textSecondary, ":hover": colors.textPrimary },
  },

  header: {
    display: "flex",
    flexDirection: "column",
    gap: "0.25rem",
    paddingInline: "var(--dialog-padding-x)",
    paddingBlock: "var(--dialog-padding-y)",
    textAlign: "left",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "0.375rem",
    paddingInline: "var(--dialog-padding-x)",
    paddingBlock: "var(--dialog-padding-y)",
  },
  title: {
    margin: 0,
    fontSize: text.md,
    lineHeight: text.mdLineHeight,
    fontWeight: weights.medium,
    color: colors.textPrimary,
  },
  description: {
    margin: 0,
    fontSize: text.nav,
    lineHeight: text.navLineHeight,
    color: colors.textSecondary,
  },
  panel: {
    minHeight: 0,
    overflowY: "auto",
    paddingInline: "var(--dialog-padding-x)",
    paddingBlock: "var(--dialog-padding-y)",
  },
});

export const dialogCloseFocus = focus.ring;
