import { BrowserWindow, nativeTheme } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveThemeMode, windowTheme, type ThemeMode } from "../shared/theme";
import {
  MACOS_HEADER_HEIGHT_PX,
  appIconPath,
  macOSTrafficLightPosition,
  runtime,
} from "./desktop-runtime";

export function navigateRenderer(target: string): void {
  showMainWindow();
  const send = () => {
    if (!runtime.mainWindow || runtime.mainWindow.isDestroyed()) {
      return;
    }
    runtime.mainWindow.webContents.send("supadrive:navigate", target);
  };
  if (!runtime.mainWindow || runtime.mainWindow.isDestroyed()) {
    void createWindow().then(send);
    return;
  }
  if (runtime.mainWindow.webContents.isLoading()) {
    runtime.mainWindow.webContents.once("did-finish-load", send);
    return;
  }
  send();
}

export function showMainWindow(): void {
  if (!runtime.mainWindow || runtime.mainWindow.isDestroyed()) {
    void createWindow();
    return;
  }
  if (runtime.mainWindow.isMinimized()) {
    runtime.mainWindow.restore();
  }
  runtime.mainWindow.show();
  runtime.mainWindow.focus();
}

export function resolvedThemeMode(): ThemeMode {
  return resolveThemeMode(runtime.preferencesStore.get().theme, nativeTheme.shouldUseDarkColors);
}

export function applyThemeToWindow(win: BrowserWindow | null, mode: ThemeMode): void {
  if (!win || win.isDestroyed()) {
    return;
  }
  if (win !== runtime.spotlightWindow) {
    const backgroundColor = windowTheme[mode].backgroundColor;
    win.setBackgroundColor(backgroundColor);
    if (process.platform === "darwin") {
      win.setTitleBarOverlay?.({
        color: backgroundColor,
        height: MACOS_HEADER_HEIGHT_PX,
      });
    }
  }
  win.webContents.send("supadrive:theme", mode);
}

export function applyThemePreference(): ThemeMode {
  const preference = runtime.preferencesStore.get().theme;
  nativeTheme.themeSource = preference;
  const mode = resolvedThemeMode();
  applyThemeToWindow(runtime.mainWindow, mode);
  applyThemeToWindow(runtime.spotlightWindow, mode);
  return mode;
}

export function isTrustedRendererURL(url: string): boolean {
  const developmentURL = process.env.ELECTRON_RENDERER_URL;
  if (developmentURL) {
    try {
      return new URL(url).origin === new URL(developmentURL).origin;
    } catch {
      return false;
    }
  }
  try {
    const path = fileURLToPath(url);
    return (
      path === join(__dirname, "../renderer/index.html")
      || path === join(__dirname, "../renderer/spotlight.html")
    );
  } catch {
    return false;
  }
}

export async function createWindow(): Promise<void> {
  const mode = resolvedThemeMode();
  const backgroundColor = windowTheme[mode].backgroundColor;
  runtime.mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 900,
    minHeight: 620,
    title: "Supadrive",
    ...(process.platform === "darwin" ? {} : { icon: appIconPath }),
    backgroundColor,
    ...(process.platform === "darwin" ? {
      titleBarStyle: "hiddenInset" as const,
      titleBarOverlay: {
        color: backgroundColor,
        height: MACOS_HEADER_HEIGHT_PX,
      },
      trafficLightPosition: macOSTrafficLightPosition(),
    } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  runtime.mainWindow.webContents.on("did-fail-load", (_event, _code, description) => {
    console.error(`[renderer-load-failed] ${description}`);
  });
  runtime.mainWindow.webContents.on("did-finish-load", () => {
    applyThemeToWindow(runtime.mainWindow, resolvedThemeMode());
  });
  runtime.mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererURL(url)) {
      event.preventDefault();
    }
  });
  runtime.mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  if (process.env.ELECTRON_RENDERER_URL) {
    await runtime.mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await runtime.mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}
