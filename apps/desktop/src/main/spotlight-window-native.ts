import type { BrowserWindow } from "electron";
import { createRequire } from "node:module";
import { join } from "node:path";

type SpotlightWindowNative = {
  disableWindowAnimation: (nativeWindowHandle: Buffer) => boolean;
  configureNonactivatingPanel: (nativeWindowHandle: Buffer) => boolean;
  presentWithoutActivating: (nativeWindowHandle: Buffer) => boolean;
};

const requireNative = createRequire(__filename);

function loadSpotlightNative(): SpotlightWindowNative {
  return requireNative(join(__dirname, "supadrive-spotlight-window.node")) as SpotlightWindowNative;
}

export function disableSpotlightWindowAnimation(window: BrowserWindow): void {
  if (process.platform !== "darwin") {
    return;
  }

  const native = loadSpotlightNative();
  if (!native.disableWindowAnimation(window.getNativeWindowHandle())) {
    throw new Error("Could not disable Spotlight's native window animation.");
  }
}

export function configureSpotlightPanel(window: BrowserWindow): void {
  if (process.platform !== "darwin") {
    return;
  }

  const native = loadSpotlightNative();
  if (!native.configureNonactivatingPanel(window.getNativeWindowHandle())) {
    throw new Error("Could not configure Spotlight as a nonactivating panel.");
  }
}

export function presentSpotlightPanel(window: BrowserWindow): void {
  if (process.platform !== "darwin") {
    window.focus();
    window.webContents.focus();
    return;
  }

  const native = loadSpotlightNative();
  if (!native.presentWithoutActivating(window.getNativeWindowHandle())) {
    throw new Error("Could not present Spotlight without activating Supadrive.");
  }
}
