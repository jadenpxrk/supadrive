import type { SupadrivePreloadAPI } from "../../preload";

declare global {
  interface Window {
    supadrive: SupadrivePreloadAPI;
  }
}

export {};
