import * as stylex from "@stylexjs/stylex";

/**
 * Themed values wrap rgb triples from `tokens.css` so `.dark` /
 * `.theme-inverse` switching keeps working. JS names (`colors.background`)
 * stay; CSS names are the product tokens (`--bg-page`). Static scales are
 * inlined as literals so StyleX can constant-fold them.
 */

export const colors = stylex.defineVars({
  transparent: "transparent",
  current: "currentColor",

  background: "rgb(var(--bg-page))",
  foreground: "rgb(var(--text-primary))",
  card: "rgb(var(--bg-elevated))",
  cardForeground: "rgb(var(--text-primary))",
  popover: "rgb(var(--bg-elevated))",
  popoverForeground: "rgb(var(--text-primary))",
  primary: "rgb(var(--bg-accent-primary))",
  primaryForeground: "rgb(var(--text-primary-inverse))",
  secondary: "rgb(var(--tint-tertiary))",
  secondaryForeground: "rgb(var(--text-primary))",
  muted: "rgb(var(--tint-tertiary))",
  mutedForeground: "rgb(var(--text-secondary))",
  accent: "rgb(var(--tint-secondary))",
  accentForeground: "rgb(var(--text-primary))",
  primaryAccent: "rgb(var(--tint-accent-secondary))",
  primaryAccentForeground: "rgb(var(--text-accent-primary))",
  primaryMuted: "rgb(var(--bg-accent-secondary))",
  primaryMutedHover: "rgb(var(--tint-accent-secondary))",
  destructive: "rgb(var(--bg-destructive))",
  destructiveForeground: "rgb(var(--text-destructive))",
  info: "rgb(var(--bg-accent-primary))",
  infoForeground: "rgb(var(--text-accent-primary))",
  success: "rgb(var(--bg-green))",
  successForeground: "rgb(var(--text-green))",
  warning: "rgb(var(--bg-orange))",
  warningForeground: "rgb(var(--text-orange))",
  highlight: "rgb(var(--bg-blue))",
  highlightActive: "rgb(var(--tint-accent-secondary))",
  border: "rgb(var(--border-secondary))",
  input: "rgb(var(--border-secondary))",
  ring: "rgb(var(--border-accent-primary))",
  field: "rgb(var(--bg-elevated))",
  floating: "rgb(var(--bg-elevated))",
  floatingForeground: "rgb(var(--text-primary))",
  code: "rgb(var(--bg-elevated))",
  codeForeground: "rgb(var(--text-primary))",
  codeHighlight: "rgb(var(--tint-tertiary))",

  bgAccentNeutral: "rgb(var(--bg-accent-neutral))",
  bgAccentPrimary: "rgb(var(--bg-accent-primary))",
  bgAccentSecondary: "rgb(var(--bg-accent-secondary))",
  bgElevated: "rgb(var(--bg-elevated))",
  bgElevatedTransparent: "rgb(var(--bg-elevated-transparent))",
  bgElevatedWax: "rgb(var(--bg-elevated-wax))",
  bgPage: "rgb(var(--bg-page))",
  bgWash: "rgb(var(--bg-wash))",
  bgScrim: "rgb(var(--bg-scrim))",
  bgPurple: "rgb(var(--bg-purple))",
  bgGreen: "rgb(var(--bg-green))",
  bgOrange: "rgb(var(--bg-orange))",
  bgRed: "rgb(var(--bg-red))",
  bgBlue: "rgb(var(--bg-blue))",
  bgLink: "rgb(var(--bg-link))",

  textPrimary: "rgb(var(--text-primary))",
  textPrimaryStrong: "rgb(var(--text-primary-strong))",
  textPrimaryInverse: "rgb(var(--text-primary-inverse))",
  textSecondary: "rgb(var(--text-secondary))",
  textDisabled: "rgb(var(--text-disabled))",
  textAccentPrimary: "rgb(var(--text-accent-primary))",
  textAlwaysWhite: "rgb(var(--text-always-white))",
  textAlwaysBlack: "rgb(var(--text-always-black))",
  textDestructive: "rgb(var(--text-destructive))",
  textGreen: "rgb(var(--text-green))",
  textOrange: "rgb(var(--text-orange))",
  textRed: "rgb(var(--text-red))",
  textBlue: "rgb(var(--text-blue))",
  textPurple: "rgb(var(--text-purple))",
  textLink: "rgb(var(--text-link))",
  textLinkStrong: "rgb(var(--text-link-strong))",
  textFolderConnected: "rgb(var(--text-folder-connected))",
  /** No tertiary text token exists; this is `--text-secondary`. */
  textTertiary: "rgb(var(--text-secondary))",

  tintPrimary: "rgb(var(--tint-primary))",
  tintSecondary: "rgb(var(--tint-secondary))",
  tintTertiary: "rgb(var(--tint-tertiary))",
  tintAccentSecondary: "rgb(var(--tint-accent-secondary))",
  tintPurple: "rgb(var(--tint-purple))",
  tintGreen: "rgb(var(--tint-green))",
  tintOrange: "rgb(var(--tint-orange))",
  tintRed: "rgb(var(--tint-red))",
  tintBlue: "rgb(var(--tint-blue))",

  borderPrimary: "rgb(var(--border-primary))",
  borderPrimaryStrong: "rgb(var(--border-primary-strong))",
  borderPrimaryAlwaysBlack: "rgb(var(--border-primary-always-black))",
  borderSecondary: "rgb(var(--border-secondary))",
  borderAccentPrimary: "rgb(var(--border-accent-primary))",

  sidebar: "rgb(var(--bg-wash))",
  sidebarForeground: "rgb(var(--text-secondary))",
  sidebarPrimary: "rgb(var(--bg-accent-primary))",
  sidebarPrimaryForeground: "rgb(var(--text-primary-inverse))",
  sidebarAccent: "rgb(var(--tint-secondary))",
  sidebarAccentForeground: "rgb(var(--text-primary))",
  sidebarBorder: "rgb(var(--border-secondary))",
  sidebarRing: "rgb(var(--border-accent-primary))",

  borderSubtle: "rgb(var(--border-secondary))",
  controlSurface: "var(--control-surface)",
  controlSurfaceMuted: "var(--control-surface-muted)",
  controlTrack: "var(--control-track)",
  controlTrackStrong: "var(--control-track-strong)",

  chart1: "rgb(var(--bg-accent-primary))",
  chart2: "rgb(var(--text-blue))",
  chart3: "rgb(var(--text-green))",
  chart4: "rgb(var(--text-orange))",
  chart5: "rgb(var(--text-purple))",
});

export const fonts = stylex.defineVars({
  sans: "var(--font-sans)",
  display: "var(--font-display)",
  mono: "var(--font-mono)",
});

export const text = stylex.defineVars({
  caption: "0.6875rem",
  captionLineHeight: "1rem",
  xs: "0.75rem",
  xsLineHeight: "1rem",
  nav: "0.8125rem",
  navLineHeight: "1.125rem",
  sm: "0.875rem",
  smLineHeight: "1.25rem",
  md: "1rem",
  mdLineHeight: "1.5rem",
  lg: "1.125rem",
  lgLineHeight: "1.75rem",
  xl: "1.25rem",
  xlLineHeight: "1.75rem",
  xl2: "1.5rem",
  xl2LineHeight: "2rem",
  xl3: "1.875rem",
  xl3LineHeight: "2.25rem",
});

export const weights = stylex.defineVars({
  normal: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
});

export const radii = stylex.defineVars({
  none: "0px",
  sm: "0.25rem",
  md: "0.375rem",
  lg: "0.5rem",
  xl: "0.75rem",
  xl2: "1rem",
  full: "9999px",
});

export const shadows = stylex.defineVars({
  none: "none",
  inner: "var(--shadow-inner)",
  l1: "var(--shadow-1)",
  l2: "var(--shadow-2)",
  l3: "var(--shadow-3)",
  l4: "var(--shadow-4)",
  l4Wax: "var(--shadow-4-wax)",
  innerHighlight: "var(--control-inner-highlight)",
  innerHighlightStrong: "var(--control-inner-highlight-strong)",
});

export const motion = stylex.defineVars({
  fastest: "50ms",
  faster: "100ms",
  fast: "150ms",
  normal: "200ms",
  slow: "300ms",
  easeDefault: "cubic-bezier(0.4, 0, 0.2, 1)",
  easeEnter: "cubic-bezier(0.16, 1, 0.3, 1)",
});

export const layers = stylex.defineVars({
  base: "0",
  raised: "10",
  sticky: "20",
  floating: "50",
  modal: "50",
  toast: "60",
});

/** `defineConsts` so StyleX inlines these at build time as at-rule keys. */
export const breakpoints = stylex.defineConsts({
  sm: "@media (min-width: 640px)",
  md: "@media (min-width: 768px)",
  lg: "@media (min-width: 1024px)",
  xl: "@media (min-width: 1280px)",
  maxSm: "@media (max-width: 639.98px)",
  maxMd: "@media (max-width: 767.98px)",
  maxLg: "@media (max-width: 1023.98px)",
  reducedMotion: "@media (prefers-reduced-motion: reduce)",
});
