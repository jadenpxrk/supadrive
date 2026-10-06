import stylex from "@stylexjs/unplugin";

/**
 * Cascade contract for this package. The Vite helper, the HTML first-load
 * statement, and `src/styles/layers.css` must all agree on these two strings.
 */
export const STYLEX_LAYER_PREFIX = "sds.stylex";

export const STYLE_LAYER_ORDER =
  "@layer sds.reset, sds.compat, sds.stylex, sds.override;";

/**
 * Layer prefix, runtime injection, and module resolution are not overridable:
 * those are the bits that silently split the hash universe or let `sds.reset`
 * beat StyleX.
 */
export type StylexViteOptions = {
  externalPackages?: string[];
};

/** Put it *before* `react()`. */
export function stylexVite(rootDir: string, options: StylexViteOptions = {}) {
  return stylex.vite({
    ...options,
    useCSSLayers: { prefix: STYLEX_LAYER_PREFIX },
    runtimeInjection: false,
    unstable_moduleResolution: { type: "commonJS", rootDir },
  });
}
