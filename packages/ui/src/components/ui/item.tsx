import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";

import { sx, type SxProp, type WithSx } from "../../lib/stylex";
import { focus, icons } from "../../styles/common.stylex";
import { colors, radii, text, weights } from "../../styles/tokens.stylex";
import { Separator } from "./separator";

type ItemSize = "default" | "sm" | "xs";

type ItemVariantProps = {
  variant?: "default" | "outline" | "muted";
  size?: ItemSize;
};

type ItemMediaVariantProps = {
  variant?: "default" | "icon" | "image";
};

const ItemSizeContext = React.createContext<ItemSize>("default");

const styles = stylex.create({
  group: { display: "flex", width: "100%", flexDirection: "column", gap: "1rem" },
  separator: { marginBlock: "0.5rem" },
  root: {
    display: "flex",
    width: "100%",
    flexWrap: "wrap",
    alignItems: "center",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    outline: "none",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  media: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: "0.5rem",
  },
  content: { display: "flex", flex: 1, flexDirection: "column", gap: "0.25rem" },
  contentXs: { gap: 0 },
  title: {
    display: "flex",
    width: "fit-content",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: text.sm,
    lineHeight: 1.375,
    fontWeight: weights.medium,
    textUnderlineOffset: 4,
  },
  description: {
    textAlign: "left",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.normal,
    color: colors.mutedForeground,
  },
  descriptionXs: { fontSize: text.xs, lineHeight: text.xsLineHeight },
  actions: { display: "flex", alignItems: "center", gap: "0.5rem" },
  header: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" },
  footer: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" },
});

const rootVariants = stylex.create({
  default: { borderColor: "transparent" },
  outline: { borderColor: colors.border },
  muted: {
    borderColor: "transparent",
    backgroundColor: `color-mix(in srgb, ${colors.muted} 50%, transparent)`,
  },
});

const rootSizes = stylex.create({
  default: { gap: "0.625rem", paddingInline: "0.75rem", paddingBlock: "0.625rem" },
  sm: { gap: "0.625rem", paddingInline: "0.75rem", paddingBlock: "0.625rem" },
  xs: { gap: "0.5rem", paddingInline: "0.625rem", paddingBlock: "0.5rem" },
});

const mediaVariants = stylex.create({
  default: { backgroundColor: "transparent" },
  icon: {},
  image: { overflow: "hidden", borderRadius: radii.sm },
});

const mediaImageSizes = stylex.create({
  default: { width: "2.5rem", height: "2.5rem" },
  sm: { width: "2rem", height: "2rem" },
  xs: { width: "1.5rem", height: "1.5rem" },
});

function ItemGroup({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="item-group" {...props} {...sx([styles.group, sxProp], className, style)} />;
}

function ItemSeparator({ sx: sxProp, ...props }: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="item-separator"
      orientation="horizontal"
      {...props}
      sx={[styles.separator, sxProp] as SxProp}
    />
  );
}

function Item({
  className,
  variant = "default",
  size = "default",
  render,
  children,
  sx: sxProp,
  ...props
}: useRender.ComponentProps<"div"> & ItemVariantProps & { sx?: SxProp }) {
  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        "data-slot": "item",
        "data-variant": variant,
        "data-size": size,
        ...sx([styles.root, focus.ring, rootVariants[variant], rootSizes[size], sxProp], className),
        children,
      } as unknown as React.ComponentProps<"div">,
      props,
    ),
    render,
    state: {
      slot: "item",
      variant,
      size,
    },
  });

  return <ItemSizeContext.Provider value={size}>{element}</ItemSizeContext.Provider>;
}

function ItemMedia({
  className,
  variant = "default",
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"div">> & ItemMediaVariantProps) {
  const size = React.useContext(ItemSizeContext);
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      data-sds-icons=""
      {...props}
      {...sx([
          styles.media,
          mediaVariants[variant],
          variant === "icon" && icons.md,
          variant === "image" && mediaImageSizes[size],
          sxProp,
        ], className, style)}
    />
  );
}

function ItemContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const size = React.useContext(ItemSizeContext);
  return (
    <div
      data-slot="item-content"
      {...props}
      {...sx([styles.content, size === "xs" && styles.contentXs, sxProp], className, style)}
    />
  );
}

function ItemTitle({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="item-title" {...props} {...sx([styles.title, sxProp], className, style)} />;
}

function ItemDescription({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"p">>) {
  const size = React.useContext(ItemSizeContext);
  return (
    <p
      data-slot="item-description"
      {...props}
      {...sx([styles.description, size === "xs" && styles.descriptionXs, sxProp], className, style)}
    />
  );
}

function ItemActions({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="item-actions" {...props} {...sx([styles.actions, sxProp], className, style)} />;
}

function ItemHeader({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="item-header" {...props} {...sx([styles.header, sxProp], className, style)} />;
}

function ItemFooter({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  return <div data-slot="item-footer" {...props} {...sx([styles.footer, sxProp], className, style)} />;
}

export {
  Item,
  ItemMedia,
  ItemContent,
  ItemActions,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
  ItemDescription,
  ItemHeader,
  ItemFooter,
};
