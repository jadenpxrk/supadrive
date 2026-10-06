# @supadrive/ui

Shared React components for Supadrive, built on Base UI and styled with StyleX 0.19.

The package ships TypeScript source, so the consuming app must compile it with the StyleX
plugin. Without it, the components have no styles.

```ts
import { stylexVite } from "@supadrive/ui/vite";
import react from "@vitejs/plugin-react";

plugins: [stylexVite(rootDir), react()] // stylexVite must come first
```

Pin `@stylexjs/stylex` and `@stylexjs/unplugin` to `0.19.0`. Declare the layer order in
`index.html` before any stylesheet, then import `@supadrive/ui/styles.css` once:

```html
<style>@layer sds.reset, sds.compat, sds.stylex, sds.override;</style>
```

Style with `stylex.create` and `sx`. Don't add Tailwind or `className` styling here.
