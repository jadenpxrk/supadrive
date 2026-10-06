import { Menu, Tray, app, nativeImage } from "electron";

import { formatAcceleratorForDisplay, type ShortcutActionId } from "../shared/preferences";
import { runtime, trayIconPath } from "./desktop-runtime";
import { selectedFolderService } from "./folder-session";
import { navigateRenderer, showMainWindow } from "./main-window";
import { toggleSpotlight } from "./spotlight-window";

export function setProductMenu(): void {
  const preferences = runtime.preferencesStore.get();
  const shortcuts = preferences.shortcuts;
  const enabled = preferences.shortcutEnabled;
  const spotlightLabel = enabled?.spotlight !== false
    ? `Supadrive Spotlight (${formatAcceleratorForDisplay(shortcuts.spotlight)})`
    : "Supadrive Spotlight";
  const settingsLabel = enabled?.settings !== false
    ? `Settings (${formatAcceleratorForDisplay(shortcuts.settings)})`
    : "Settings";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Supadrive",
        submenu: [
          { label: "Open Supadrive", click: () => showMainWindow() },
          { label: "Open Supadrive Folder", click: () => void selectedFolderService().openFolder() },
          // Accelerators are owned by globalShortcut so they work over other apps.
          { label: spotlightLabel, click: () => void toggleSpotlight() },
          { label: settingsLabel, click: () => navigateRenderer("settings") },
          { label: "Help && Support", click: () => navigateRenderer("support") },
          { type: "separator" },
          { label: "Quit Supadrive", click: () => app.quit() },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { type: "separator" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [
          { role: "zoomIn" },
          { role: "zoomOut" },
          { role: "resetZoom" },
        ],
      },
    ]),
  );
}

export function applyGlobalShortcuts(): { ok: boolean; failures: Array<{ action: ShortcutActionId; accelerator: string }> } {
  const result = runtime.globalShortcuts.endCapture(runtime.preferencesStore.get());
  setProductMenu();
  return result;
}

export function setTray(): void {
  const image = nativeImage.createFromPath(trayIconPath);
  image.setTemplateImage(true);
  runtime.tray = new Tray(image);
  runtime.tray.setToolTip("Supadrive");
  runtime.tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Supadrive", click: showMainWindow },
    { label: "Open Supadrive Folder", click: () => void selectedFolderService().openFolder() },
    { type: "separator" },
    { label: "Quit Supadrive", click: () => app.quit() },
  ]));
}
