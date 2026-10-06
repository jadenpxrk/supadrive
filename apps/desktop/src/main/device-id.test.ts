import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { loadOrCreateDeviceID } from "./device-id";

describe("loadOrCreateDeviceID", () => {
  it("creates a platform-specific installation ID", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-device-"));

    const deviceID = await loadOrCreateDeviceID(userData, "win32", () => "generated-id");

    expect(deviceID).toBe("win32-generated-id");
    expect(await readFile(join(userData, "DeviceID"), "utf8")).toBe("win32-generated-id\n");
  });

  it("reuses the persisted installation ID", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-device-"));
    const generateID = vi.fn(() => "generated-id");

    const first = await loadOrCreateDeviceID(userData, "darwin", generateID);
    const second = await loadOrCreateDeviceID(userData, "darwin", generateID);

    expect(first).toBe("darwin-generated-id");
    expect(second).toBe(first);
    expect(generateID).toHaveBeenCalledOnce();
  });
});
