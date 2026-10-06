import type { MenuItemConstructorOptions } from "electron";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  Menu: {
    buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => template),
    setApplicationMenu: vi.fn(),
  },
}));
vi.mock("./desktop-runtime", () => ({
  runtime: {
    preferencesStore: {
      get: () => ({ shortcuts: { spotlight: "CommandOrControl+K", settings: "CommandOrControl+," } }),
    },
  },
}));
vi.mock("./folder-session", () => ({ selectedFolderService: vi.fn() }));
vi.mock("./main-window", () => ({ navigateRenderer: vi.fn(), showMainWindow: vi.fn() }));
vi.mock("./spotlight-window", () => ({ toggleSpotlight: vi.fn() }));

import { Menu } from "electron";
import { setProductMenu } from "./app-menu";

it("installs the native zoom roles in the View menu", () => {
  setProductMenu();

  const template = vi.mocked(Menu.buildFromTemplate).mock.calls[0]![0];
  expect(template.find((item) => item.label === "View")?.submenu).toEqual([
    { role: "zoomIn" },
    { role: "zoomOut" },
    { role: "resetZoom" },
  ]);
  expect(Menu.setApplicationMenu).toHaveBeenCalledWith(template);
});
