import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stylexVite } from "./src/vite";

const dirname = typeof __dirname !== "undefined" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    stylexVite(dirname),
    react()
  ],
  resolve: {
    alias: {
      "@": path.resolve(dirname, "./src")
    }
  }
});
