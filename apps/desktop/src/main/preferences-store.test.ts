import { describe, expect, it } from "vitest";

import {
  acceleratorFromKeyboardEvent,
  formatAcceleratorForDisplay,
  formatAcceleratorParts,
  isValidGlobalAccelerator,
  normalizeCacheLocation,
  normalizeAccelerator,
  preferencesFromUnknown,
} from "../shared/preferences";
import { PreferencesStore } from "./preferences-store";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("accelerator helpers", () => {
  it("normalizes and validates global accelerators", () => {
    expect(normalizeAccelerator("cmd+k")).toBe("CommandOrControl+K");
    expect(isValidGlobalAccelerator("CommandOrControl+K")).toBe(true);
    expect(isValidGlobalAccelerator("K")).toBe(false);
    expect(isValidGlobalAccelerator("CommandOrControl")).toBe(false);
  });

  it("formats accelerators for display", () => {
    expect(formatAcceleratorForDisplay("CommandOrControl+Shift+K", "darwin")).toBe("⌘⇧K");
    expect(formatAcceleratorForDisplay("CommandOrControl+K", "win32")).toBe("Ctrl+K");
    expect(formatAcceleratorParts("CommandOrControl+Shift+K", "darwin")).toEqual(["⌘", "⇧", "K"]);
    expect(formatAcceleratorParts("CommandOrControl+K", "win32")).toEqual(["Ctrl", "K"]);
  });

  it("builds accelerators from keyboard events", () => {
    expect(
      acceleratorFromKeyboardEvent({
        key: "k",
        code: "KeyK",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe("CommandOrControl+K");
    expect(
      acceleratorFromKeyboardEvent({
        key: "Meta",
        code: "MetaLeft",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();
  });

  it("fills missing preference fields from defaults", () => {
    expect(preferencesFromUnknown({ shortcuts: { spotlight: "Alt+Space" } })).toEqual({
      theme: "system",
      shortcuts: {
        spotlight: "Alt+Space",
        settings: "CommandOrControl+,",
      },
      shortcutEnabled: {
        spotlight: true,
        settings: true,
      },
      cacheSizeGiB: 25,
      cacheLocation: "",
      downloadLimitMbps: 0,
      uploadLimitMbps: 0,
    });
  });

  it("accepts and clamps bandwidth limits", () => {
    expect(preferencesFromUnknown({ downloadLimitMbps: 25, uploadLimitMbps: 5 })).toMatchObject({
      downloadLimitMbps: 25,
      uploadLimitMbps: 5,
    });
    expect(preferencesFromUnknown({ downloadLimitMbps: -1 }).downloadLimitMbps).toBe(0);
    expect(preferencesFromUnknown({ uploadLimitMbps: 9000 }).uploadLimitMbps).toBe(1000);
    expect(preferencesFromUnknown({ downloadLimitMbps: 10.4 }).downloadLimitMbps).toBe(10);
    expect(preferencesFromUnknown({ downloadLimitMbps: "fast" }).downloadLimitMbps).toBe(0);
    expect(preferencesFromUnknown({}).uploadLimitMbps).toBe(0);
  });

  it("accepts and clamps cacheSizeGiB", () => {
    expect(preferencesFromUnknown({ cacheSizeGiB: 100 }).cacheSizeGiB).toBe(100);
    expect(preferencesFromUnknown({ cacheSizeGiB: 0 }).cacheSizeGiB).toBe(1);
    expect(preferencesFromUnknown({ cacheSizeGiB: 9000 }).cacheSizeGiB).toBe(1024);
    expect(preferencesFromUnknown({ cacheSizeGiB: 12.6 }).cacheSizeGiB).toBe(13);
    expect(preferencesFromUnknown({ cacheSizeGiB: "big" }).cacheSizeGiB).toBe(25);
    expect(preferencesFromUnknown({}).cacheSizeGiB).toBe(25);
  });

  it("keeps only absolute cache locations", () => {
    expect(preferencesFromUnknown({}).cacheLocation).toBe("");
    expect(preferencesFromUnknown({ cacheLocation: "/Users/ava/Cache" }, "darwin").cacheLocation).toBe("/Users/ava/Cache");
    expect(preferencesFromUnknown({ cacheLocation: "  /Users/ava/Cache  " }, "darwin").cacheLocation).toBe("/Users/ava/Cache");
    expect(normalizeCacheLocation("C:\\Cache", "win32")).toBe("C:\\Cache");
    expect(normalizeCacheLocation("C:/Cache", "win32")).toBe("C:/Cache");
    expect(normalizeCacheLocation("\\\\server\\share\\Cache", "win32")).toBe("\\\\server\\share\\Cache");
    expect(normalizeCacheLocation("//server/share/Cache", "win32")).toBe("//server/share/Cache");
    expect(preferencesFromUnknown({ cacheLocation: "  C:\\Cache  " }, "win32").cacheLocation).toBe("C:\\Cache");
    expect(preferencesFromUnknown({ cacheLocation: "C:relative" }, "win32").cacheLocation).toBe("");
    expect(normalizeCacheLocation("\\Cache", "win32")).toBe("");
    expect(normalizeCacheLocation("/Cache", "win32")).toBe("");
    expect(normalizeCacheLocation("\\\\server", "win32")).toBe("");
    expect(preferencesFromUnknown({ cacheLocation: "relative/cache" }).cacheLocation).toBe("");
    expect(preferencesFromUnknown({ cacheLocation: 7 }).cacheLocation).toBe("");
  });
});

describe("PreferencesStore", () => {
  it("persists shortcut changes and rejects collisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-prefs-"));
    const store = new PreferencesStore(root);
    await store.load();

    await expect(store.setShortcut("spotlight", "CommandOrControl+P")).resolves.toMatchObject({
      shortcuts: { spotlight: "CommandOrControl+P" },
    });
    await expect(store.setShortcut("settings", "CommandOrControl+P")).rejects.toThrow(/already used/);

    const disk = JSON.parse(await readFile(join(root, "DesktopPreferences.json"), "utf8")) as {
      shortcuts: { spotlight: string };
    };
    expect(disk.shortcuts.spotlight).toBe("CommandOrControl+P");
  });

  it("can turn a shortcut off without dropping the binding", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-prefs-off-"));
    const store = new PreferencesStore(root);
    await store.load();
    await expect(store.setShortcutEnabled("spotlight", false)).resolves.toMatchObject({
      shortcuts: { spotlight: "CommandOrControl+K" },
      shortcutEnabled: { spotlight: false, settings: true },
    });
  });

  it("persists cache size and rejects out-of-range values", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-cache-size-"));
    const store = new PreferencesStore(root);
    await store.load();
    await expect(store.setCacheSizeGiB(100)).resolves.toMatchObject({ cacheSizeGiB: 100 });
    await expect(store.setCacheSizeGiB(0)).rejects.toThrow(/between 1 and 1024/);
    await expect(store.setCacheSizeGiB(2.5)).rejects.toThrow(/between 1 and 1024/);
    const disk = JSON.parse(await readFile(join(root, "DesktopPreferences.json"), "utf8")) as {
      cacheSizeGiB: number;
    };
    expect(disk.cacheSizeGiB).toBe(100);
  });

  it.skipIf(process.platform === "win32")("persists an existing writable cache location and clears it with an empty path", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-cache-location-"));
    const store = new PreferencesStore(root);
    await store.load();
    await expect(store.setCacheLocation(root)).resolves.toMatchObject({ cacheLocation: root });
    const disk = JSON.parse(await readFile(join(root, "DesktopPreferences.json"), "utf8")) as {
      cacheLocation: string;
    };
    expect(disk.cacheLocation).toBe(root);
    await expect(store.setCacheLocation("relative/cache")).rejects.toThrow(/full folder path/);
    await expect(store.setCacheLocation(join(root, "missing"))).rejects.toThrow(/existing folder/);
    await expect(store.setCacheLocation("")).resolves.toMatchObject({ cacheLocation: "" });
  });

  it("restores a Windows cache location from disk", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-cache-location-win32-"));
    await writeFile(
      join(root, "DesktopPreferences.json"),
      JSON.stringify({ cacheLocation: "C:\\Cache" }),
    );
    const store = new PreferencesStore(root, "win32");

    await expect(store.load()).resolves.toMatchObject({ cacheLocation: "C:\\Cache" });
    await expect(readFile(join(root, "DesktopPreferences.json"), "utf8"))
      .resolves.toContain('"cacheLocation": "C:\\\\Cache"');
  });

  it("rejects custom Windows cache locations while allowing the default", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-cache-location-win32-reject-"));
    const store = new PreferencesStore(root, "win32");
    await store.load();

    await expect(store.setCacheLocation("C:\\Cache")).rejects.toThrow("Custom cache locations are not supported on Windows.");
    await expect(store.setCacheLocation("")).resolves.toMatchObject({ cacheLocation: "" });
  });

  it("persists bandwidth limits and rejects out-of-range values", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-bandwidth-"));
    const store = new PreferencesStore(root);
    await store.load();
    await expect(store.setBandwidthLimitMbps("download", 25)).resolves.toMatchObject({ downloadLimitMbps: 25 });
    await expect(store.setBandwidthLimitMbps("upload", 5)).resolves.toMatchObject({ uploadLimitMbps: 5 });
    await expect(store.setBandwidthLimitMbps("download", -1)).rejects.toThrow(/between 0/);
    await expect(store.setBandwidthLimitMbps("upload", 1001)).rejects.toThrow(/between 0/);
    await expect(store.setBandwidthLimitMbps("download", 0)).resolves.toMatchObject({ downloadLimitMbps: 0 });
    const disk = JSON.parse(await readFile(join(root, "DesktopPreferences.json"), "utf8")) as {
      downloadLimitMbps: number;
      uploadLimitMbps: number;
    };
    expect(disk).toMatchObject({ downloadLimitMbps: 0, uploadLimitMbps: 5 });
  });

  it("persists appearance preference", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-theme-"));
    const store = new PreferencesStore(root);
    await store.load();
    await expect(store.setTheme("dark")).resolves.toMatchObject({ theme: "dark" });
    const disk = JSON.parse(await readFile(join(root, "DesktopPreferences.json"), "utf8")) as {
      theme: string;
    };
    expect(disk.theme).toBe("dark");
  });
});
