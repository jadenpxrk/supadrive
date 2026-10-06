import { app, dialog, globalShortcut, nativeTheme, safeStorage } from "electron";
import { join } from "node:path";

import { AccountService } from "./account-service";
import { loadOrCreateDeviceID } from "./device-id";
import { FolderService } from "./folder-service";
import { GlobalShortcutService } from "./global-shortcuts";
import { GoogleAuthService } from "./google-auth-service";
import { PreferencesStore } from "./preferences-store";
import { createKeychainStore } from "./safe-storage-keychain-store";
import { SessionStore } from "./session-store";
import { applyGlobalShortcuts, setTray } from "./app-menu";
import { folderServices, repoRoot, runtime } from "./desktop-runtime";
import {
  startFolderConnectionMonitor,
  stopConnectedFoldersForQuit,
} from "./folder-session";
import {
  applyThemePreference,
  createWindow,
  navigateRenderer,
  showMainWindow,
} from "./main-window";
import { registerIpc } from "./register-ipc";
import { ensureSpotlightWindow, toggleSpotlight } from "./spotlight-window";

const ownsSingleInstanceLock = app.requestSingleInstanceLock();

if (!ownsSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (app.isReady()) {
      showMainWindow();
    }
  });

  app.whenReady().then(async () => {
    runtime.deviceID = await loadOrCreateDeviceID(app.getPath("userData"));
    runtime.accountService = new AccountService();
    runtime.folderDataRoot = join(app.getPath("userData"), "SupadriveFolder");
    runtime.legacyFolderService = new FolderService(
      repoRoot,
      runtime.folderDataRoot,
    );
    runtime.googleAuthService = new GoogleAuthService();
    runtime.sessionStore = new SessionStore(
      app.getPath("userData"),
      runtime.deviceID,
      createKeychainStore(app.getPath("userData"), safeStorage),
    );
    runtime.preferencesStore = new PreferencesStore(app.getPath("userData"));
    await runtime.sessionStore.load();
    void runtime.legacyFolderService.status();
    await runtime.preferencesStore.load();
    applyThemePreference();
    nativeTheme.on("updated", () => {
      if (runtime.preferencesStore.get().theme === "system") {
        applyThemePreference();
      }
    });
    runtime.globalShortcuts = new GlobalShortcutService({
      spotlight: () => {
        void toggleSpotlight();
      },
      settings: () => navigateRenderer("settings"),
    });
    applyGlobalShortcuts();
    registerIpc();
    await createWindow();
    startFolderConnectionMonitor();
    void ensureSpotlightWindow();
    setTray();
  });

  app.on("before-quit", (event) => {
    if (runtime.folderQuitStarted) {
      return;
    }
    event.preventDefault();
    runtime.folderQuitStarted = true;
    void (async () => {
      // Quitting stops the helpers and ends session-only mounts, so unsent
      // files wait until the Space is connected again. Let the user choose.
      if (await pendingUploadCount() > 0) {
        const { response } = await dialog.showMessageBox({
          type: "warning",
          message: "Files are still uploading",
          detail: "If you quit now, they finish uploading the next time you connect this Space.",
          buttons: ["Keep Uploading", "Quit Anyway"],
          defaultId: 0,
          cancelId: 0,
        });
        if (response === 0) {
          runtime.folderQuitStarted = false;
          return;
        }
      }
      await stopConnectedFoldersForQuit().catch(() => undefined);
      app.quit();
    })();
  });

  async function pendingUploadCount(): Promise<number> {
    const counts = await Promise.all([...folderServices.values()].map((service) =>
      service.uploadStatus().then((status) => status.pendingCount, () => 0)));
    return counts.reduce((total, count) => total + count, 0);
  }

  app.on("will-quit", () => {
    if (runtime.folderReconnectTimer) {
      clearInterval(runtime.folderReconnectTimer);
      runtime.folderReconnectTimer = null;
    }
    globalShortcut.unregisterAll();
    if (runtime.spotlightWindow && !runtime.spotlightWindow.isDestroyed()) {
      runtime.spotlightWindow.destroy();
    }
  });

  app.on("activate", () => {
    if (runtime.spotlightActivationGuard || runtime.spotlightPresented) {
      return;
    }
    if (!runtime.mainWindow || runtime.mainWindow.isDestroyed()) {
      void createWindow();
      return;
    }
    showMainWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
