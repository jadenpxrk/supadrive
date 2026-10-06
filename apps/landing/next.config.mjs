import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import stylex from "@stylexjs/unplugin/webpack";

const root = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(root, "../..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: {
    root: workspaceRoot,
  },
  webpack(config, { dev }) {
    // StyleX collects CSS while modules transform; cached modules skip that and ship without styles.
    if (!dev) config.cache = false;
    config.plugins.push(stylex({ dev, useCSSLayers: true }));
    return config;
  },
};

export default nextConfig;
