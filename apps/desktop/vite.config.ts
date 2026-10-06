import { stylexVite } from "@supadrive/ui/vite";
import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDir = dirname(fileURLToPath(import.meta.url));

// Shadcn CLI looks for vite.config.ts at the project root.
// Electron-vite uses electron.vite.config.ts for the real build; keep this in sync with the renderer section there.
export default defineConfig({
  root: resolve(rootDir, "src/renderer"),
  resolve: {
    alias: {
      "@": resolve(rootDir, "src/renderer/src"),
      "@/": resolve(rootDir, "src/renderer/src/"),
    },
  },
  plugins: [stylexVite(rootDir), react()],
});
