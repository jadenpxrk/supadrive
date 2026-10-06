import * as React from "react";
import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";
import * as stylex from "@stylexjs/stylex";

import { sx, sxState, type WithSx } from "../../lib/stylex";
import { icons } from "../../styles/common.stylex";
import { avatarGroup as avatarGroupMarker } from "../../styles/markers.stylex";
import { colors, radii, text, weights } from "../../styles/tokens.stylex";

const styles = stylex.create({
  root: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
    userSelect: "none",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    backgroundColor: colors.primary,
    color: colors.textAlwaysWhite,
    verticalAlign: "middle",
    fontWeight: weights.medium,
  },
  image: { width: "100%", height: "100%", objectFit: "cover" },
  fallback: {
    display: "flex",
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primary,
    color: colors.textAlwaysWhite,
  },
  badge: {
    position: "absolute",
    insetInlineEnd: 0,
    bottom: 0,
    zIndex: 10,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.full,
    backgroundColor: colors.primary,
    color: colors.textAlwaysWhite,
    outlineWidth: 1,
    outlineStyle: "solid",
    outlineColor: colors.background,
    userSelect: "none",
  },
  group: { display: "flex", alignItems: "center" },
  /**
   * Only properties the base styles do not set live here — StyleX merges by
   * property, so a `null` default would erase the base value rather than fall
   * back to it.
   */
  inGroup: {
    boxShadow: {
      default: null,
      [stylex.when.ancestor('[data-slot="avatar-group"]', avatarGroupMarker)]: `0 0 0 1px ${colors.background}`,
    },
    marginInlineStart: {
      default: null,
      [stylex.when.ancestor('[data-slot="avatar-group"]', avatarGroupMarker)]: {
        default: "-0.5rem",
        ":first-child": 0,
      },
    },
  },
  groupCount: {
    position: "relative",
    display: "flex",
    width: "2rem",
    height: "2rem",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.full,
    backgroundColor: {
      default: colors.muted,
      [stylex.when.ancestor('[data-slot="avatar-group"]', avatarGroupMarker)]: colors.background,
    },
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    color: colors.mutedForeground,
    outlineWidth: 1,
    outlineStyle: "solid",
    outlineColor: colors.background,
  },
});

const radiusStyles = stylex.create({
  none: { borderRadius: radii.none },
  sm: { borderRadius: radii.sm },
  md: { borderRadius: radii.md },
  lg: { borderRadius: radii.lg },
  full: { borderRadius: radii.full },
});

const sizeStyles = stylex.create({
  xs: { width: "1.25rem", height: "1.25rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  sm: { width: "1.5rem", height: "1.5rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  md: { width: "1.75rem", height: "1.75rem", fontSize: text.caption, lineHeight: text.captionLineHeight },
  default: { width: "2rem", height: "2rem", fontSize: text.xs, lineHeight: text.xsLineHeight },
  lg: { width: "2.25rem", height: "2.25rem", fontSize: text.sm, lineHeight: text.smLineHeight },
});

function Avatar({
  className,
  radius = "full",
  size = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<AvatarPrimitive.Root.Props> & {
  radius?: "none" | "sm" | "md" | "lg" | "full";
  size?: "xs" | "sm" | "md" | "default" | "lg";
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      {...props}
      {...sxState(
        () => [styles.root, styles.inGroup, radiusStyles[radius], sizeStyles[size], sxProp],
        className,
        style,
      )}
    />
  );
}

function AvatarImage({ className, sx: sxProp, style, ...props }: WithSx<AvatarPrimitive.Image.Props>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      {...props}
      {...sxState(() => [styles.image, sxProp], className, style)}
    />
  );
}

function AvatarFallback({ className, sx: sxProp, style, ...props }: WithSx<AvatarPrimitive.Fallback.Props>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      {...props}
      {...sxState(() => [styles.fallback, sxProp], className, style)}
    />
  );
}

function AvatarBadge({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"span">>) {
  return <span data-slot="avatar-badge" {...props} {...sx([styles.badge, sxProp], className, style)} />;
}

function AvatarGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="avatar-group"
      {...props}
      {...sx([styles.group, avatarGroupMarker, sxProp], className, style)}
    />
  );
}

function AvatarGroupCount({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return (
    <div
      data-slot="avatar-group-count"
      data-sds-icons=""
      {...props}
      {...sx([styles.groupCount, styles.inGroup, icons.md, sxProp], className, style)}
    />
  );
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
  AvatarPrimitive,
};
