import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { colors, radii } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    display: "block",
    height: "auto",
    maxWidth: "100%",
    cursor: "inherit",
  },
  widthAuto: { width: "auto" },
  widthFill: { width: "100%" },
  maxNone: {},
  maxFill: { maxHeight: "100%" },
  fitContain: { objectFit: "contain" },
  fitCover: { objectFit: "cover" },
  radiusNone: { borderRadius: radii.none },
  radiusSmall: { borderRadius: radii.sm },
  radiusBase: { borderRadius: radii.lg },
  radiusLarge: { borderRadius: radii.xl },
  border0: { borderWidth: 0 },
  border1: { borderWidth: 1 },
  border2: { borderWidth: 2 },
  colorSubdued: { borderColor: colors.borderSecondary },
  colorBase: { borderColor: colors.borderPrimary },
  styleDashed: { borderStyle: "dashed" },
  styleNone: { borderStyle: "none" },
  ratio: (value: string) => ({ aspectRatio: value }),
});

const inlineSizeStyle = { auto: styles.widthAuto, fill: styles.widthFill } as const;
const maxBlockSizeStyle = { none: styles.maxNone, fill: styles.maxFill } as const;
const objectFitStyle = { contain: styles.fitContain, cover: styles.fitCover } as const;
const radiusStyle = {
  none: styles.radiusNone,
  small: styles.radiusSmall,
  base: styles.radiusBase,
  large: styles.radiusLarge,
} as const;
const borderColorStyle = {
  "": null,
  subdued: styles.colorSubdued,
  base: styles.colorBase,
  strong: styles.colorBase,
} as const;
const borderWidthStyle = {
  "": null,
  none: styles.border0,
  "small-100": styles.border1,
  small: styles.border1,
  base: styles.border1,
  large: styles.border2,
  "large-100": styles.border2,
} as const;

export type ImageProps = {
  accessibilityRole?: "presentation" | "none" | "img";
  inlineSize?: "auto" | "fill";
  maxBlockSize?: "none" | "fill";
  loading?: "eager" | "lazy";
  alt?: string;
  src?: string;
  srcSet?: string;
  sizes?: string;
  aspectRatio?: "auto" | `${number}` | `${number}/${number}` | `${number} / ${number}`;
  objectFit?: "contain" | "cover";
  border?: "none" | "base" | "subdued" | "strong";
  borderColor?: "" | "subdued" | "base" | "strong";
  borderRadius?: "none" | "small" | "base" | "large";
  borderStyle?: "" | "base" | "dashed" | "none";
  borderWidth?: "" | "base" | "small" | "small-100" | "large" | "large-100" | "none";
  onLoad?: React.ReactEventHandler<HTMLImageElement>;
  onError?: React.ReactEventHandler<HTMLImageElement>;
};

export function Image({
  accessibilityRole = "img",
  inlineSize = "fill",
  maxBlockSize = "none",
  loading = "eager",
  alt = "",
  src,
  srcSet,
  sizes,
  aspectRatio = "1/1",
  objectFit = "contain",
  border,
  borderColor = "",
  borderRadius = "none",
  borderStyle = "",
  borderWidth = "",
  onLoad,
  onError,
}: ImageProps) {
  return (
    <img
      alt={accessibilityRole === "presentation" || accessibilityRole === "none" ? "" : alt}
      draggable={false}
      {...sx([
        styles.root,
        inlineSizeStyle[inlineSize],
        maxBlockSizeStyle[maxBlockSize],
        objectFitStyle[objectFit],
        radiusStyle[borderRadius],
        border && border !== "none" ? styles.border1 : null,
        border && border !== "none" ? borderColorStyle[border] : null,
        borderColorStyle[borderColor],
        borderWidthStyle[borderWidth],
        borderStyle === "dashed" && styles.styleDashed,
        borderStyle === "none" && styles.styleNone,
        aspectRatio === "auto" ? null : styles.ratio(aspectRatio.replace(/\s+/g, " ")),
      ])}
      loading={loading}
      onError={onError}
      onLoad={onLoad}
      role={accessibilityRole === "img" ? undefined : accessibilityRole}
      sizes={sizes}
      src={src}
      srcSet={srcSet}
    />
  );
}
