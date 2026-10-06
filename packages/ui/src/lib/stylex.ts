import type * as React from "react";
import * as stylex from "@stylexjs/stylex";
import type { CompiledStyles, InlineStyles, StyleXArray } from "@stylexjs/stylex";

/**
 * Anything `stylex.props` accepts: compiled styles, nested arrays and falsy
 * holes. Authoring-time type safety comes from `stylex.create`; by this point
 * styles are opaque, so the merge helpers stay permissive.
 */
export type SxInput = StyleXArray<
  CompiledStyles | null | undefined | boolean | Readonly<[CompiledStyles, InlineStyles]>
>;

export type SxProp = SxInput;

export type WithSx<P> = P & { sx?: SxProp };

/**
 * Base UI accepts either a value or a function of the component's state for
 * both `className` and `style`. The state parameter is `any` so a caller can
 * forward its own precisely-typed prop straight through — the return types
 * below stay precise.
 */
export type ClassNameProp<State = any> =
  | string
  | ((state: State) => string | undefined)
  | undefined;

export type StyleProp<State = any> =
  | React.CSSProperties
  | ((state: State) => React.CSSProperties | undefined)
  | undefined;

export type SxResult = {
  className: string | undefined;
  style: React.CSSProperties | undefined;
};

/**
 * Precedence, applied identically by `sx` and `sxState`:
 *
 *   className = generated + consumer   (consumer appended, so it wins the
 *                                       cascade, an unlayered escape hatch)
 *   style     = { ...generated, ...consumer }
 *
 * The generated `style` object carries StyleX's dynamic-style and theme custom
 * properties, so it must never be replaced wholesale by a consumer `style`.
 */
function join(a: string | undefined, b: string | undefined | null | false): string | undefined {
  if (!a) return b || undefined;
  if (!b) return a;
  return `${a} ${b}`;
}

function mergeStyle(
  generated: Readonly<Record<string, string | number>> | undefined,
  consumer: React.CSSProperties | undefined,
): React.CSSProperties | undefined {
  if (!generated) return consumer;
  if (!consumer) return generated as React.CSSProperties;
  return { ...generated, ...consumer } as React.CSSProperties;
}

/**
 * JSX hosts: spread the result *after* `{...props}`. A later `style` in JSX
 * replaces the object, and generated custom properties live on that object:
 *
 *   <div {...props} {...sx([styles.root, sxProp], className, style)} />
 *
 * `useRender` hosts: Base UI `mergeProps` merges `style` key-by-key with
 * later winning, so the generated result must come *first* and `props` last:
 *
 *   mergeProps({ type: "button", "data-slot": "x" }, sx([...], className, style), props)
 *
 * Do not invert that to `mergeProps(props, sx())`. That is the JSX order,
 * and under `mergeProps` it lets generated keys overlay the consumer.
 *
 * Wrapping another design-system component: named `sx=` is a prop, not a
 * DOM spread. Put it after `{...props}` or `props.sx` replaces the array.
 *
 *   <Separator orientation={orientation} {...props} sx={[styles.separator, sxProp]} />
 */
export function sx(
  styles: SxInput,
  className?: string | null | false,
  style?: React.CSSProperties,
): SxResult {
  const generated = stylex.props(styles);
  return {
    className: join(generated.className, className),
    style: mergeStyle(generated.style, style),
  };
}

/**
 * Spread the result onto the Base UI part after `{...props}`:
 *
 *   <Popup {...props} {...sxState((state) => [...], className, style)} />
 *
 * `className` and `style` callbacks share one `stylex.props(build(state))`
 * when Base UI passes the same state object to both.
 */
export function sxState<State = any>(
  build: (state: State) => SxInput,
  className?: ClassNameProp,
  style?: StyleProp,
): {
  className: (state: State) => string;
  style: (state: State) => React.CSSProperties | undefined;
} {
  const objectCache = new WeakMap<object, ReturnType<typeof stylex.props>>();
  let primitiveKey: unknown;
  let primitiveGenerated: ReturnType<typeof stylex.props> | undefined;
  let hasPrimitive = false;

  const generated = (state: State) => {
    if (state !== null && typeof state === "object") {
      const hit = objectCache.get(state as object);
      if (hit) return hit;
      const next = stylex.props(build(state));
      objectCache.set(state as object, next);
      return next;
    }
    if (hasPrimitive && Object.is(primitiveKey, state) && primitiveGenerated) {
      return primitiveGenerated;
    }
    primitiveKey = state;
    primitiveGenerated = stylex.props(build(state));
    hasPrimitive = true;
    return primitiveGenerated;
  };

  return {
    className: (state: State) => {
      const extra = typeof className === "function" ? className(state) : className;
      return join(generated(state).className, extra) ?? "";
    },
    style: (state: State) => {
      const extra = typeof style === "function" ? style(state) : style;
      return mergeStyle(generated(state).style, extra);
    },
  };
}

/**
 * Class name only, for third-party APIs whose styling hook is a `className`
 * string (react-day-picker's `classNames`, Sonner's `classNames`).
 *
 * There is nowhere to put a `style` object, so **dynamic styles, themes and
 * any `defineVars` values passed through here are silently dropped**. Only
 * pass static styles to `cls`. Do not write `sx(styles).className`.
 */
export function cls(styles: SxInput, className?: string | null | false): string {
  const generated = stylex.props(styles);
  if (process.env.NODE_ENV !== "production") {
    if (generated.style && Object.keys(generated.style).length > 0) {
      console.error(
        "[design-system] cls() received a style that needs inline custom properties " +
          "(a dynamic or theme style). Those cannot be expressed as a class name and " +
          "were dropped. Use sx() on an element you render instead.",
      );
    }
  }
  return join(generated.className, className) ?? "";
}

export { stylex };
