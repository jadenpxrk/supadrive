import * as stylex from "@stylexjs/stylex";

/**
 * The `safe`/`unsafe` prefixes collapse onto their base keyword, matching the
 * pre-migration behaviour.
 */
export type AlignItemsKeyword =
  | "normal"
  | "stretch"
  | "baseline"
  | "first baseline"
  | "last baseline"
  | "center"
  | "start"
  | "end"
  | "unsafe center"
  | "unsafe start"
  | "unsafe end"
  | "safe center"
  | "safe start"
  | "safe end";

export type AlignContentKeyword =
  | AlignItemsKeyword
  | "space-between"
  | "space-around"
  | "space-evenly";

export type JustifyContentKeyword =
  | "normal"
  | "stretch"
  | "center"
  | "start"
  | "end"
  | "unsafe center"
  | "unsafe start"
  | "unsafe end"
  | "safe center"
  | "safe start"
  | "safe end"
  | "space-between"
  | "space-around"
  | "space-evenly";

const styles = stylex.create({
  itemsNormal: { alignItems: "normal" },
  itemsStretch: { alignItems: "stretch" },
  itemsBaseline: { alignItems: "baseline" },
  itemsCenter: { alignItems: "center" },
  itemsStart: { alignItems: "flex-start" },
  itemsEnd: { alignItems: "flex-end" },

  justifyItemsNormal: { justifyItems: "normal" },
  justifyItemsStretch: { justifyItems: "stretch" },
  justifyItemsBaseline: { justifyItems: "baseline" },
  justifyItemsCenter: { justifyItems: "center" },
  justifyItemsStart: { justifyItems: "start" },
  justifyItemsEnd: { justifyItems: "end" },

  contentNormal: { alignContent: "normal" },
  contentStretch: { alignContent: "stretch" },
  contentBaseline: { alignContent: "baseline" },
  contentCenter: { alignContent: "center" },
  contentStart: { alignContent: "flex-start" },
  contentEnd: { alignContent: "flex-end" },
  contentBetween: { alignContent: "space-between" },
  contentAround: { alignContent: "space-around" },
  contentEvenly: { alignContent: "space-evenly" },

  justifyNormal: { justifyContent: "normal" },
  justifyStretch: { justifyContent: "stretch" },
  justifyCenter: { justifyContent: "center" },
  justifyStart: { justifyContent: "flex-start" },
  justifyEnd: { justifyContent: "flex-end" },
  justifyBetween: { justifyContent: "space-between" },
  justifyAround: { justifyContent: "space-around" },
  justifyEvenly: { justifyContent: "space-evenly" },
});

function baseKeyword(value: string): string {
  return value.replace(/^(safe|unsafe)\s+/, "");
}

export function alignItemsStyle(value: AlignItemsKeyword | undefined) {
  if (!value) return null;
  switch (baseKeyword(value)) {
    case "stretch":
      return styles.itemsStretch;
    case "baseline":
    case "first baseline":
    case "last baseline":
      return styles.itemsBaseline;
    case "center":
      return styles.itemsCenter;
    case "start":
      return styles.itemsStart;
    case "end":
      return styles.itemsEnd;
    default:
      return styles.itemsNormal;
  }
}

export function justifyItemsStyle(value: AlignItemsKeyword | undefined) {
  if (!value) return null;
  switch (baseKeyword(value)) {
    case "stretch":
      return styles.justifyItemsStretch;
    case "baseline":
    case "first baseline":
    case "last baseline":
      return styles.justifyItemsBaseline;
    case "center":
      return styles.justifyItemsCenter;
    case "start":
      return styles.justifyItemsStart;
    case "end":
      return styles.justifyItemsEnd;
    default:
      return styles.justifyItemsNormal;
  }
}

export function alignContentStyle(value: AlignContentKeyword | undefined) {
  if (!value) return null;
  switch (baseKeyword(value)) {
    case "stretch":
      return styles.contentStretch;
    case "baseline":
    case "first baseline":
    case "last baseline":
      return styles.contentBaseline;
    case "center":
      return styles.contentCenter;
    case "start":
      return styles.contentStart;
    case "end":
      return styles.contentEnd;
    case "space-between":
      return styles.contentBetween;
    case "space-around":
      return styles.contentAround;
    case "space-evenly":
      return styles.contentEvenly;
    default:
      return styles.contentNormal;
  }
}

export function justifyContentStyle(value: JustifyContentKeyword | undefined) {
  if (!value) return null;
  switch (baseKeyword(value)) {
    case "stretch":
      return styles.justifyStretch;
    case "center":
      return styles.justifyCenter;
    case "start":
      return styles.justifyStart;
    case "end":
      return styles.justifyEnd;
    case "space-between":
      return styles.justifyBetween;
    case "space-around":
      return styles.justifyAround;
    case "space-evenly":
      return styles.justifyEvenly;
    default:
      return styles.justifyNormal;
  }
}
