import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SafeStorage } from "electron";
import { describe, expect, it } from "vitest";

import { SafeStorageKeychainStore } from "./safe-storage-keychain-store";

class FakeSafeStorage {
  isEncryptionAvailable(): boolean {
    return true;
  }

  encryptString(value: string): Buffer {
    return Buffer.from(`encrypted:${value}`);
  }

  decryptString(value: Buffer): string {
    return value.toString().replace("encrypted:", "");
  }
}

class UnavailableSafeStorage extends FakeSafeStorage {
  override isEncryptionAvailable(): boolean {
    return false;
  }
}

describe("SafeStorageKeychainStore", () => {
  it("stores encrypted secrets outside the desktop session file", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-safe-storage-"));
    const store = new SafeStorageKeychainStore(userData, new FakeSafeStorage() as SafeStorage);

    await store.set("com.supadrive.account-session", "device.sessionToken", "SESSION_TOKEN");

    const [fileName] = await readdir(join(userData, "Secrets"));
    const files = await readFile(join(userData, "Secrets", fileName));
    expect(files.toString()).not.toBe("SESSION_TOKEN");
    await expect(store.get("com.supadrive.account-session", "device.sessionToken")).resolves.toBe("SESSION_TOKEN");
  });

  it("does not write secrets when operating system encryption is unavailable", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-safe-storage-"));
    const store = new SafeStorageKeychainStore(userData, new UnavailableSafeStorage() as SafeStorage);

    await expect(store.set("service", "account", "secret")).rejects.toThrow("secure storage is unavailable");
  });

  it("deletes stored secrets", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-safe-storage-"));
    const store = new SafeStorageKeychainStore(userData, new FakeSafeStorage() as SafeStorage);

    await store.set("service", "account", "secret");
    await store.delete("service", "account");

    await expect(store.get("service", "account")).resolves.toBeNull();
  });
});
