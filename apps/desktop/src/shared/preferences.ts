import {
  defaultThemePreference,
  isThemePreference,
  type ThemePreference,
} from "./theme";

export const shortcutActionIds = ["spotlight", "settings"] as const;

export type ShortcutActionId = (typeof shortcutActionIds)[number];

export type DesktopShortcuts = {
  spotlight: string;
  settings: string;
};

export type DesktopShortcutEnabled = Record<ShortcutActionId, boolean>;

export type DesktopPreferences = {
  theme: ThemePreference;
  shortcuts: DesktopShortcuts;
  shortcutEnabled: DesktopShortcutEnabled;
  cacheSizeGiB: number;
  // Empty string = the default cache root inside the FSKit container.
  cacheLocation: string;
  // 0 = unlimited.
  downloadLimitMbps: number;
  uploadLimitMbps: number;
};

export function isAbsoluteCacheLocation(
  value: string,
  platform: NodeJS.Platform | string = detectDisplayPlatform(),
): boolean {
  if (platform === "win32") {
    return /^[A-Za-z]:[\\/]/.test(value) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value);
  }
  return value.startsWith("/");
}

export function normalizeCacheLocation(
  value: unknown,
  platform: NodeJS.Platform | string = detectDisplayPlatform(),
): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  return isAbsoluteCacheLocation(trimmed, platform) ? trimmed : "";
}

export const defaultCacheSizeGiB = 25;
export const minCacheSizeGiB = 1;
export const maxCacheSizeGiB = 1024;

export function clampCacheSizeGiB(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return defaultCacheSizeGiB;
  }
  const rounded = Math.round(value);
  return Math.min(maxCacheSizeGiB, Math.max(minCacheSizeGiB, rounded));
}

export const maxBandwidthLimitMbps = 1000;

export function clampBandwidthLimitMbps(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value);
  return Math.min(maxBandwidthLimitMbps, Math.max(0, rounded));
}

export function bandwidthLimitBytesPerSecond(limitMbps: number): number {
  return clampBandwidthLimitMbps(limitMbps) * 125_000;
}

export const defaultDesktopShortcuts: DesktopShortcuts = {
  spotlight: "CommandOrControl+K",
  settings: "CommandOrControl+,",
};

export const defaultDesktopShortcutEnabled: DesktopShortcutEnabled = {
  spotlight: true,
  settings: true,
};

export const defaultDesktopPreferences: DesktopPreferences = {
  theme: defaultThemePreference,
  shortcuts: { ...defaultDesktopShortcuts },
  shortcutEnabled: { ...defaultDesktopShortcutEnabled },
  cacheSizeGiB: defaultCacheSizeGiB,
  cacheLocation: "",
  downloadLimitMbps: 0,
  uploadLimitMbps: 0,
};

export const shortcutActionLabels: Record<ShortcutActionId, string> = {
  spotlight: "Supadrive Spotlight",
  settings: "Open Settings",
};

export const shortcutActionDescriptions: Record<ShortcutActionId, string> = {
  spotlight: "Search files in your connected Space from anywhere on this Mac.",
  settings: "Open Supadrive Settings from anywhere on this Mac.",
};

const MODIFIERS = new Set([
  "CommandOrControl",
  "Command",
  "Cmd",
  "Control",
  "Ctrl",
  "Alt",
  "Option",
  "AltGr",
  "Shift",
  "Super",
]);

export function normalizeAccelerator(raw: string): string {
  return raw
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      switch (part.toLowerCase()) {
        case "cmd":
        case "command":
        case "meta":
        case "commandorcontrol":
        case "cmdorctrl":
          return "CommandOrControl";
        case "ctrl":
        case "control":
          return "Control";
        case "opt":
        case "option":
        case "alt":
          return "Alt";
        case "shift":
          return "Shift";
        case "super":
          return "Super";
        case "return":
        case "enter":
          return "Enter";
        case "esc":
        case "escape":
          return "Escape";
        case " ":
        case "space":
        case "spacebar":
          return "Space";
        case "arrowup":
        case "up":
          return "Up";
        case "arrowdown":
        case "down":
          return "Down";
        case "arrowleft":
        case "left":
          return "Left";
        case "arrowright":
        case "right":
          return "Right";
        default:
          return part.length === 1 ? part.toUpperCase() : part;
      }
    })
    .join("+");
}

export function isValidGlobalAccelerator(accelerator: string): boolean {
  const normalized = normalizeAccelerator(accelerator);
  if (!normalized) {
    return false;
  }
  const parts = normalized.split("+");
  if (parts.length < 2) {
    return false;
  }
  const hasModifier = parts.some((part) => MODIFIERS.has(part));
  const key = parts[parts.length - 1];
  if (!hasModifier || !key || MODIFIERS.has(key)) {
    return false;
  }
  return true;
}

export function formatAcceleratorParts(
  accelerator: string,
  platform: NodeJS.Platform | string = detectDisplayPlatform(),
): string[] {
  const normalized = normalizeAccelerator(accelerator);
  const isMac = platform === "darwin";
  return normalized.split("+").map((part) => {
    switch (part) {
      case "CommandOrControl":
        return isMac ? "⌘" : "Ctrl";
      case "Command":
      case "Cmd":
        return isMac ? "⌘" : "Cmd";
      case "Control":
      case "Ctrl":
        return isMac ? "⌃" : "Ctrl";
      case "Alt":
      case "Option":
        return isMac ? "⌥" : "Alt";
      case "Shift":
        return isMac ? "⇧" : "Shift";
      case "Super":
        return isMac ? "⌘" : "Win";
      case "Enter":
        return "↵";
      case "Escape":
        return "esc";
      case "Space":
        return "Space";
      case "Up":
        return "↑";
      case "Down":
        return "↓";
      case "Left":
        return "←";
      case "Right":
        return "→";
      default:
        return part;
    }
  });
}

export function formatAcceleratorForDisplay(
  accelerator: string,
  platform: NodeJS.Platform | string = detectDisplayPlatform(),
): string {
  const parts = formatAcceleratorParts(accelerator, platform);
  return parts.join(platform === "darwin" ? "" : "+");
}

function detectDisplayPlatform(): NodeJS.Platform {
  if (typeof process !== "undefined" && typeof process.platform === "string") {
    return process.platform;
  }
  if (typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
    return "darwin";
  }
  return "win32";
}

export function acceleratorFromKeyboardEvent(event: {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string | null {
  if (["Control", "Meta", "Alt", "Shift", "OS"].includes(event.key)) {
    return null;
  }

  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) {
    parts.push("CommandOrControl");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }

  const key = keyTokenFromEvent(event);
  if (!key) {
    return null;
  }
  parts.push(key);

  const accelerator = parts.join("+");
  return isValidGlobalAccelerator(accelerator) ? normalizeAccelerator(accelerator) : null;
}

function keyTokenFromEvent(event: { key: string; code: string }): string | null {
  if (event.key === " ") {
    return "Space";
  }
  if (event.key === "Escape") {
    return "Escape";
  }
  if (event.key === "Enter") {
    return "Enter";
  }
  if (event.key === "Tab") {
    return "Tab";
  }
  if (event.key === "Backspace") {
    return "Backspace";
  }
  if (event.key === "Delete") {
    return "Delete";
  }
  if (event.key.startsWith("Arrow")) {
    return event.key.slice("Arrow".length);
  }
  if (/^F\d{1,2}$/i.test(event.key)) {
    return event.key.toUpperCase();
  }
  if (event.key.length === 1) {
    return event.key.toUpperCase();
  }
  if (event.code.startsWith("Digit")) {
    return event.code.slice("Digit".length);
  }
  if (event.code.startsWith("Key") && event.code.length === 4) {
    return event.code.slice("Key".length);
  }
  return null;
}

export function preferencesFromUnknown(
  input: unknown,
  platform: NodeJS.Platform | string = detectDisplayPlatform(),
): DesktopPreferences {
  const raw = input && typeof input === "object"
    ? (input as {
        theme?: unknown;
        shortcuts?: Partial<DesktopShortcuts>;
        shortcutEnabled?: Partial<DesktopShortcutEnabled>;
        cacheSizeGiB?: unknown;
        cacheLocation?: unknown;
        downloadLimitMbps?: unknown;
        uploadLimitMbps?: unknown;
      })
    : {};
  const shortcuts = raw.shortcuts ?? {};
  const enabled = raw.shortcutEnabled ?? {};
  return {
    theme: isThemePreference(raw.theme) ? raw.theme : defaultThemePreference,
    shortcuts: {
      spotlight: normalizeStoredShortcut(shortcuts.spotlight, defaultDesktopShortcuts.spotlight),
      settings: normalizeStoredShortcut(shortcuts.settings, defaultDesktopShortcuts.settings),
    },
    shortcutEnabled: {
      spotlight: enabled.spotlight !== false,
      settings: enabled.settings !== false,
    },
    cacheSizeGiB: clampCacheSizeGiB(raw.cacheSizeGiB),
    cacheLocation: normalizeCacheLocation(raw.cacheLocation, platform),
    downloadLimitMbps: clampBandwidthLimitMbps(raw.downloadLimitMbps),
    uploadLimitMbps: clampBandwidthLimitMbps(raw.uploadLimitMbps),
  };
}

function normalizeStoredShortcut(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const normalized = normalizeAccelerator(value);
  return isValidGlobalAccelerator(normalized) ? normalized : fallback;
}
