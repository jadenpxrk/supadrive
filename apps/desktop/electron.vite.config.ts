import { stylexVite } from "@supadrive/ui/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = dirname(fileURLToPath(import.meta.url));
const packagedApiBaseURL = process.env.SUPADRIVE_PACKAGED_API_BASE_URL ?? "https://api.supadrive.app";

export default defineConfig({
  main: {
    define: {
      "process.env.SUPADRIVE_PACKAGED_API_BASE_URL": JSON.stringify(packagedApiBaseURL),
      // Packaged apps have no launch env, so bake the public OAuth client ID in when the build sets it.
      ...(process.env.SUPADRIVE_GOOGLE_CLIENT_ID
        ? { "process.env.SUPADRIVE_GOOGLE_CLIENT_ID": JSON.stringify(process.env.SUPADRIVE_GOOGLE_CLIENT_ID) }
        : {}),
    },
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    build: {
      lib: {
        entry: resolve(rootDir, "src/preload/index.ts"),
        formats: ["cjs"],
      },
    },
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    root: resolve(rootDir, "src/renderer"),
    build: {
      rollupOptions: {
        input: {
          index: resolve(rootDir, "src/renderer/index.html"),
          spotlight: resolve(rootDir, "src/renderer/spotlight.html"),
        },
      },
    },
    resolve: {
      alias: {
        "@": resolve(rootDir, "src/renderer/src"),
        "@/": resolve(rootDir, "src/renderer/src/"),
      },
    },
    plugins: [stylexVite(rootDir), react()],
  },
});
