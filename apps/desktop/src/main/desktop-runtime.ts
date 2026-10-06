import type { BrowserWindow, Tray } from "electron";
import { app } from "electron";
import { join, resolve } from "node:path";

import type { AccountService } from "./account-service";
import type { FolderService } from "./folder-service";
import type { GlobalShortcutService } from "./global-shortcuts";
import type { GoogleAuthService } from "./google-auth-service";
import type { PreferencesStore } from "./preferences-store";
import type { SessionStore } from "./session-store";
import type { SupadriveFolderStatus } from "../shared/product-types";
import { isPackagedDesktopApp } from "./is-packaged-app";

/** Keep in sync with renderer header chrome (`app.mainHeader` is 3rem). */
export const MACOS_HEADER_HEIGHT_PX = 48;
/** Traffic-light cluster height used to vertically center in the header strip. */
export const MACOS_TRAFFIC_LIGHT_HEIGHT_PX = 14;
/** Keep in sync with SpotlightPanel width (42rem). */
export const COMMAND_PANEL_WIDTH_PX = 42 * 16;
/** Match Command / Dialog top placement (15vh). */
export const COMMAND_PANEL_TOP_RATIO = 0.15;
/** Fallback before first measure: 24rem list + 12rem input/footer chrome. */
export const COMMAND_PANEL_FALLBACK_HEIGHT_PX = 24 * 16 + 12 * 16;

export const repoRoot = resolve(__dirname, "..", "..", "..", "..");
export const appResourcePath = app.isPackaged
  ? join(process.resourcesPath, "app", "resources")
  : join(__dirname, "../../resources");
export const appIconPath = join(appResourcePath, "icon.png");
export const trayIconPath = join(appResourcePath, "tray-template.png");
export const packagedApiBaseURL = process.env.SUPADRIVE_PACKAGED_API_BASE_URL ?? "https://api.supadrive.app";

export const folderServices = new Map<string, FolderService>();
export const folderReconnectNeedsManualRepair = new Set<string>();

export const runtime = {
  deviceID: "",
  mainWindow: null as BrowserWindow | null,
  spotlightWindow: null as BrowserWindow | null,
  spotlightBlurHideTimer: null as ReturnType<typeof setTimeout> | null,
  spotlightActivationGuard: false,
  spotlightPresented: false,
  spotlightContentHeightPx: COMMAND_PANEL_FALLBACK_HEIGHT_PX,
  accountService: undefined as unknown as AccountService,
  legacyFolderService: undefined as unknown as FolderService,
  folderDataRoot: "",
  googleAuthService: undefined as unknown as GoogleAuthService,
  sessionStore: undefined as unknown as SessionStore,
  preferencesStore: undefined as unknown as PreferencesStore,
  globalShortcuts: undefined as unknown as GlobalShortcutService,
  tray: null as Tray | null,
  prepareSupadriveFolderPromise: null as Promise<SupadriveFolderStatus> | null,
  folderReconnectTimer: null as ReturnType<typeof setInterval> | null,
  folderReconnectStopped: false,
  folderQuitStarted: false,
};

// Dev overrides swap the renderer origin, helper binary, API host, or data
// location. A shipped app must not honor them from the launch environment.
const developmentOnlyEnv = [
  "ELECTRON_RENDERER_URL",
  "SUPADRIVE_API_BASE_URL",
  "SUPADRIVE_DESKTOP_USER_DATA",
  "SUPADRIVE_FOLDER_PATH",
  "SUPADRIVE_WINDOWS_FOLDER_DATA_ROOT",
  "SUPADRIVE_WINDOWS_FOLDER_PATH",
  "SUPADRIVE_WINDOWS_MOUNT_PATH",
];
if (isPackagedDesktopApp({ isPackaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath })) {
  for (const name of developmentOnlyEnv) {
    delete process.env[name];
  }
  process.env.SUPADRIVE_API_BASE_URL = packagedApiBaseURL;
}

if (process.env.SUPADRIVE_DESKTOP_USER_DATA) {
  app.setPath("userData", process.env.SUPADRIVE_DESKTOP_USER_DATA);
} else if (app.isPackaged) {
  app.setPath("userData", join(app.getPath("appData"), "supadrive-desktop"));
}

export function macOSTrafficLightPosition(): { x: number; y: number } {
  return {
    x: 18,
    y: Math.round((MACOS_HEADER_HEIGHT_PX - MACOS_TRAFFIC_LIGHT_HEIGHT_PX) / 2),
  };
}
