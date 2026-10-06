import { describe, expect, it } from "vitest";

import { isPackagedDesktopApp } from "./is-packaged-app";

describe("isPackagedDesktopApp", () => {
  it("treats Electron packaged builds as packaged", () => {
    expect(isPackagedDesktopApp({
      isPackaged: true,
      appPath: "/Users/ava/supadrive/apps/desktop",
      execPath: "/Users/ava/supadrive/apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    })).toBe(true);
  });

  it("treats a macOS .app resource path as packaged", () => {
    expect(isPackagedDesktopApp({
      isPackaged: false,
      appPath: "/Applications/Supadrive.app/Contents/Resources/app",
      execPath: "/Applications/Supadrive.app/Contents/MacOS/Supadrive",
    })).toBe(true);
  });

  it("treats the Windows installer executable as packaged", () => {
    expect(isPackagedDesktopApp({
      isPackaged: false,
      appPath: "C:\\Program Files\\Supadrive\\resources\\app",
      execPath: "C:\\Program Files\\Supadrive\\Supadrive.exe",
    })).toBe(true);
  });

  it("does not treat unpackaged Electron as packaged", () => {
    expect(isPackagedDesktopApp({
      isPackaged: false,
      appPath: "/Users/ava/supadrive/apps/desktop",
      execPath: "/Users/ava/supadrive/apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    })).toBe(false);
  });
});
