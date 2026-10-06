import { dialog } from "electron";

import { shortcutActionIds, type ShortcutActionId } from "../shared/preferences";
import type { SpotlightAction } from "../shared/spotlight";
import type { ThemeMode, ThemePreference } from "../shared/theme";
import { applyGlobalShortcuts, setProductMenu } from "./app-menu";
import { runtime } from "./desktop-runtime";
import { registerHandle } from "./ipc-helpers";
import { applyThemePreference, resolvedThemeMode } from "./main-window";
import { handleSpotlightAction, hideSpotlight, resizeSpotlightToContent, showSpotlight } from "./spotlight-window";

export function registerPrefsIpc(): void {
  registerHandle("supadrive:getPreferences", () => runtime.preferencesStore.get());
  registerHandle("supadrive:getTheme", (): ThemeMode => resolvedThemeMode());
  registerHandle("supadrive:setTheme", async (_event, theme: ThemePreference) => {
    const preferences = await runtime.preferencesStore.setTheme(theme);
    applyThemePreference();
    return preferences;
  });
  registerHandle("supadrive:setCacheSizeGiB", (_event, value: number) => runtime.preferencesStore.setCacheSizeGiB(value));
  registerHandle("supadrive:setBandwidthLimitMbps", (_event, direction: "download" | "upload", value: number) => {
    if (direction !== "download" && direction !== "upload") {
      throw new Error("Unknown bandwidth limit direction.");
    }
    return runtime.preferencesStore.setBandwidthLimitMbps(direction, value);
  });
  registerHandle("supadrive:setCacheLocation", (_event, path: string) =>
    runtime.preferencesStore.setCacheLocation(typeof path === "string" ? path : ""),
  );
  registerHandle("supadrive:chooseCacheLocation", async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose cache location",
      buttonLabel: "Choose",
      properties: ["openDirectory", "createDirectory"],
    });
    const chosen = result.canceled ? undefined : result.filePaths[0];
    if (!chosen) {
      return null;
    }
    return runtime.preferencesStore.setCacheLocation(chosen);
  });
  registerHandle("supadrive:setShortcut", async (_event, action: ShortcutActionId, accelerator: string) => {
    if (!shortcutActionIds.includes(action)) {
      throw new Error("Unknown shortcut action.");
    }
    const preferences = await runtime.preferencesStore.setShortcut(action, accelerator);
    const registration = runtime.globalShortcuts.endCapture(preferences);
    setProductMenu();
    return { preferences, registration };
  });
  registerHandle("supadrive:setShortcutEnabled", async (_event, action: ShortcutActionId, enabled: boolean) => {
    if (!shortcutActionIds.includes(action)) {
      throw new Error("Unknown shortcut action.");
    }
    const preferences = await runtime.preferencesStore.setShortcutEnabled(action, enabled);
    const registration = runtime.globalShortcuts.apply(preferences);
    setProductMenu();
    return { preferences, registration };
  });
  registerHandle("supadrive:resetShortcut", async (_event, action: ShortcutActionId) => {
    if (!shortcutActionIds.includes(action)) {
      throw new Error("Unknown shortcut action.");
    }
    const preferences = await runtime.preferencesStore.resetShortcut(action);
    const registration = runtime.globalShortcuts.endCapture(preferences);
    setProductMenu();
    return { preferences, registration };
  });
  registerHandle("supadrive:beginShortcutCapture", () => {
    runtime.globalShortcuts.beginCapture();
  });
  registerHandle("supadrive:endShortcutCapture", () => {
    return applyGlobalShortcuts();
  });
  registerHandle("supadrive:showSpotlight", async () => {
    await showSpotlight();
  });
  registerHandle("supadrive:hideSpotlight", () => {
    hideSpotlight();
  });
  registerHandle("supadrive:resizeSpotlight", (_event, height: number) => {
    if (typeof height !== "number" || !Number.isFinite(height)) {
      return;
    }
    resizeSpotlightToContent(height);
  });
  registerHandle("supadrive:spotlightAction", async (_event, action: SpotlightAction) => {
    await handleSpotlightAction(action);
  });
}
