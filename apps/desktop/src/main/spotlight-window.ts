import { BrowserWindow, screen } from "electron";
import { join } from "node:path";

import type { SpotlightAction } from "../shared/spotlight";
import {
  configureSpotlightPanel,
  disableSpotlightWindowAnimation,
  presentSpotlightPanel,
} from "./spotlight-window-native";
import {
  COMMAND_PANEL_TOP_RATIO,
  COMMAND_PANEL_WIDTH_PX,
  runtime,
} from "./desktop-runtime";
import { applyThemeToWindow, isTrustedRendererURL, navigateRenderer, resolvedThemeMode } from "./main-window";
import { selectedFolderService } from "./folder-session";

export function centerSpotlightOnCursorScreen(
  win: BrowserWindow,
  contentHeight = runtime.spotlightContentHeightPx,
): void {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const { x, y, width, height } = display.workArea;
  const windowHeight = Math.min(height, Math.max(1, Math.ceil(contentHeight)));
  const nextBounds = {
    x: Math.round(x + (width - COMMAND_PANEL_WIDTH_PX) / 2),
    y: Math.round(y + height * COMMAND_PANEL_TOP_RATIO),
    width: COMMAND_PANEL_WIDTH_PX,
    height: windowHeight,
  };
  const currentBounds = win.getBounds();
  if (
    currentBounds.x === nextBounds.x
    && currentBounds.y === nextBounds.y
    && currentBounds.width === nextBounds.width
    && currentBounds.height === nextBounds.height
  ) {
    return;
  }
  win.setBounds(nextBounds, false);
}

export function resizeSpotlightToContent(contentHeight: number): void {
  if (!runtime.spotlightWindow || runtime.spotlightWindow.isDestroyed()) {
    return;
  }
  runtime.spotlightContentHeightPx = Math.max(1, Math.ceil(contentHeight));
  centerSpotlightOnCursorScreen(runtime.spotlightWindow);
}

export function cancelSpotlightBlurHide(): void {
  if (runtime.spotlightBlurHideTimer) {
    clearTimeout(runtime.spotlightBlurHideTimer);
    runtime.spotlightBlurHideTimer = null;
  }
}

export function dismissSpotlight(): void {
  cancelSpotlightBlurHide();
  runtime.spotlightActivationGuard = false;
  runtime.spotlightPresented = false;
  if (!runtime.spotlightWindow || runtime.spotlightWindow.isDestroyed()) {
    return;
  }
  // Keep the native panel warm and pre-sized. Only its renderer content changes.
  runtime.spotlightWindow.webContents.send("supadrive:spotlight-close");
  runtime.spotlightWindow.setIgnoreMouseEvents(true, { forward: true });
}

export function hideSpotlight(): void {
  dismissSpotlight();
}

export async function ensureSpotlightWindow(): Promise<BrowserWindow> {
  if (runtime.spotlightWindow && !runtime.spotlightWindow.isDestroyed()) {
    return runtime.spotlightWindow;
  }

  runtime.spotlightWindow = new BrowserWindow({
    width: COMMAND_PANEL_WIDTH_PX,
    height: runtime.spotlightContentHeightPx,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    focusable: true,
    opacity: 1,
    backgroundColor: "#00000000",
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  disableSpotlightWindowAnimation(runtime.spotlightWindow);
  configureSpotlightPanel(runtime.spotlightWindow);

  if (process.platform === "darwin") {
    runtime.spotlightWindow.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    runtime.spotlightWindow.setAlwaysOnTop(true, "floating");
    runtime.spotlightWindow.setHiddenInMissionControl(true);
  }

  runtime.spotlightWindow.on("blur", () => {
    if (!runtime.spotlightPresented) {
      return;
    }
    cancelSpotlightBlurHide();
    // Focus handoff can emit a transient blur before the window holds key focus.
    runtime.spotlightBlurHideTimer = setTimeout(() => {
      runtime.spotlightBlurHideTimer = null;
      if (!runtime.spotlightPresented || !runtime.spotlightWindow || runtime.spotlightWindow.isDestroyed() || runtime.spotlightWindow.isFocused()) {
        return;
      }
      dismissSpotlight();
    }, 150);
  });
  runtime.spotlightWindow.on("focus", () => {
    cancelSpotlightBlurHide();
  });
  runtime.spotlightWindow.on("closed", () => {
    cancelSpotlightBlurHide();
    runtime.spotlightPresented = false;
    runtime.spotlightWindow = null;
  });
  runtime.spotlightWindow.webContents.on("did-fail-load", (_event, _code, description) => {
    console.error(`[spotlight-load-failed] ${description}`);
  });
  runtime.spotlightWindow.webContents.on("did-finish-load", () => {
    applyThemeToWindow(runtime.spotlightWindow, resolvedThemeMode());
  });
  runtime.spotlightWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererURL(url)) {
      event.preventDefault();
    }
  });
  runtime.spotlightWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  if (process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL.replace(/\/$/, "");
    await runtime.spotlightWindow.loadURL(`${base}/spotlight.html`);
  } else {
    await runtime.spotlightWindow.loadFile(join(__dirname, "../renderer/spotlight.html"));
  }

  // Show the fully laid-out panel once with transparent renderer content. Cmd+K only
  // reveals prepared pixels and never presents a native window.
  runtime.spotlightWindow.setIgnoreMouseEvents(true, { forward: true });
  runtime.spotlightWindow.setOpacity(1);
  centerSpotlightOnCursorScreen(runtime.spotlightWindow);
  runtime.spotlightWindow.showInactive();

  return runtime.spotlightWindow;
}

export async function showSpotlight(): Promise<void> {
  runtime.spotlightActivationGuard = true;
  try {
    const win = await ensureSpotlightWindow();
    cancelSpotlightBlurHide();
    centerSpotlightOnCursorScreen(win);
    win.setIgnoreMouseEvents(false);
    runtime.spotlightPresented = true;
    // Key the panel without activating Supadrive, so the current tab stays focused.
    presentSpotlightPanel(win);
    win.webContents.send("supadrive:spotlight-open");
  } catch (error) {
    runtime.spotlightPresented = false;
    throw error;
  } finally {
    setTimeout(() => {
      runtime.spotlightActivationGuard = false;
    }, 250);
  }
}

export async function toggleSpotlight(): Promise<void> {
  if (runtime.spotlightPresented) {
    dismissSpotlight();
    return;
  }
  await showSpotlight();
}

export async function handleSpotlightAction(action: SpotlightAction): Promise<void> {
  switch (action.type) {
    case "close":
      hideSpotlight();
      return;
    case "open-finder":
      hideSpotlight();
      await selectedFolderService().openFolder();
      return;
    case "open-spaces":
      hideSpotlight();
      navigateRenderer("spaces");
      return;
    case "open-settings":
      hideSpotlight();
      navigateRenderer(action.section ? `settings:${action.section}` : "settings");
      return;
    case "new-space":
      hideSpotlight();
      navigateRenderer("new-space");
      return;
    case "select-space":
      hideSpotlight();
      navigateRenderer(`select-space:${action.filespaceID}`);
      return;
    default: {
      const _exhaustive: never = action;
      throw new Error(`Unhandled spotlight action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}
