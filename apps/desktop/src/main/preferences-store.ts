import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";

import {
  clampBandwidthLimitMbps,
  clampCacheSizeGiB,
  defaultDesktopPreferences,
  isAbsoluteCacheLocation,
  maxBandwidthLimitMbps,
  maxCacheSizeGiB,
  minCacheSizeGiB,
  preferencesFromUnknown,
  type DesktopPreferences,
  type DesktopShortcuts,
  type ShortcutActionId,
  isValidGlobalAccelerator,
  normalizeAccelerator,
} from "../shared/preferences";
import { isThemePreference, type ThemePreference } from "../shared/theme";

export class PreferencesStore {
  private preferences: DesktopPreferences = structuredClone(defaultDesktopPreferences);

  constructor(
    private readonly userDataPath: string,
    private readonly platform: NodeJS.Platform | string = process.platform,
  ) {}

  async load(): Promise<DesktopPreferences> {
    try {
      const raw = await readFile(this.path(), "utf8");
      this.preferences = preferencesFromUnknown(JSON.parse(raw) as unknown, this.platform);
    } catch {
      this.preferences = structuredClone(defaultDesktopPreferences);
    }
    await this.writeDisk(this.preferences);
    return this.get();
  }

  get(): DesktopPreferences {
    return structuredClone(this.preferences);
  }

  getShortcut(action: ShortcutActionId): string {
    return this.preferences.shortcuts[action];
  }

  async setShortcut(action: ShortcutActionId, accelerator: string): Promise<DesktopPreferences> {
    const normalized = normalizeAccelerator(accelerator);
    if (!isValidGlobalAccelerator(normalized)) {
      throw new Error("Choose a shortcut that includes a modifier key, like ⌘K.");
    }
    for (const [otherAction, otherAccelerator] of Object.entries(this.preferences.shortcuts) as Array<
      [ShortcutActionId, string]
    >) {
      if (otherAction !== action && normalizeAccelerator(otherAccelerator) === normalized) {
        throw new Error("That shortcut is already used by another Supadrive action.");
      }
    }
    this.preferences = {
      ...this.preferences,
      shortcuts: {
        ...this.preferences.shortcuts,
        [action]: normalized,
      },
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  async setShortcutEnabled(action: ShortcutActionId, enabled: boolean): Promise<DesktopPreferences> {
    this.preferences = {
      ...this.preferences,
      shortcutEnabled: {
        ...this.preferences.shortcutEnabled,
        [action]: enabled,
      },
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  async resetShortcut(action: ShortcutActionId): Promise<DesktopPreferences> {
    const defaults = structuredClone(defaultDesktopPreferences.shortcuts) as DesktopShortcuts;
    return this.setShortcut(action, defaults[action]);
  }

  async setCacheSizeGiB(value: number): Promise<DesktopPreferences> {
    if (!Number.isInteger(value) || value < minCacheSizeGiB || value > maxCacheSizeGiB) {
      throw new Error(`Choose a cache size between ${minCacheSizeGiB} and ${maxCacheSizeGiB} GiB.`);
    }
    this.preferences = {
      ...this.preferences,
      cacheSizeGiB: clampCacheSizeGiB(value),
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  async setBandwidthLimitMbps(direction: "download" | "upload", value: number): Promise<DesktopPreferences> {
    if (!Number.isInteger(value) || value < 0 || value > maxBandwidthLimitMbps) {
      throw new Error(`Choose a bandwidth limit between 0 (unlimited) and ${maxBandwidthLimitMbps} Mbps.`);
    }
    this.preferences = {
      ...this.preferences,
      [direction === "download" ? "downloadLimitMbps" : "uploadLimitMbps"]: clampBandwidthLimitMbps(value),
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  async setCacheLocation(path: string): Promise<DesktopPreferences> {
    const trimmed = path.trim();
    if (trimmed !== "") {
      if (this.platform === "win32") {
        throw new Error("Custom cache locations are not supported on Windows.");
      }
      if (!isAbsoluteCacheLocation(trimmed, this.platform)) {
        throw new Error("Choose a full folder path for the cache location.");
      }
      let isDirectory = false;
      try {
        isDirectory = (await stat(trimmed)).isDirectory();
      } catch {
        isDirectory = false;
      }
      if (!isDirectory) {
        throw new Error("Choose an existing folder for the cache location.");
      }
      try {
        await access(trimmed, constants.W_OK);
      } catch {
        throw new Error("Supadrive cannot write to that folder. Choose another cache location.");
      }
    }
    this.preferences = {
      ...this.preferences,
      cacheLocation: trimmed,
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  async setTheme(theme: ThemePreference): Promise<DesktopPreferences> {
    if (!isThemePreference(theme)) {
      throw new Error("Unknown appearance setting.");
    }
    this.preferences = {
      ...this.preferences,
      theme,
    };
    await this.writeDisk(this.preferences);
    return this.get();
  }

  private path(): string {
    return join(this.userDataPath, "DesktopPreferences.json");
  }

  private async writeDisk(preferences: DesktopPreferences): Promise<void> {
    const path = this.path();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(preferences, null, 2)}\n`, { mode: 0o600 });
  }
}
