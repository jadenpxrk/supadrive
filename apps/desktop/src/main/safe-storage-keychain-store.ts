import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SafeStorage } from "electron";

import { SecurityCliKeychainStore, type KeychainStore } from "./keychain-store";

export class SafeStorageKeychainStore implements KeychainStore {
  constructor(
    private readonly userDataPath: string,
    private readonly safeStorage: SafeStorage,
  ) {}

  async get(service: string, account: string): Promise<string | null> {
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.path(service, account));
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
    return this.safeStorage.decryptString(encrypted);
  }

  async set(service: string, account: string, value: string): Promise<void> {
    this.assertEncryptionAvailable();
    const path = this.path(service, account);
    await mkdir(this.directory(), { recursive: true, mode: 0o700 });
    await writeFile(path, this.safeStorage.encryptString(value), { mode: 0o600 });
  }

  async delete(service: string, account: string): Promise<void> {
    try {
      await unlink(this.path(service, account));
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }

  private assertEncryptionAvailable(): void {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error("Supadrive secure storage is unavailable on this device.");
    }
  }

  private directory(): string {
    return join(this.userDataPath, "Secrets");
  }

  private path(service: string, account: string): string {
    const identifier = createHash("sha256").update(`${service}\u0000${account}`).digest("hex");
    return join(this.directory(), identifier);
  }
}

class MigratingKeychainStore implements KeychainStore {
  constructor(
    private readonly primary: KeychainStore,
    private readonly legacy: KeychainStore,
  ) {}

  async get(service: string, account: string): Promise<string | null> {
    const value = await this.primary.get(service, account);
    if (value !== null) {
      return value;
    }
    const legacyValue = await this.legacy.get(service, account);
    if (legacyValue === null) {
      return null;
    }
    await this.primary.set(service, account, legacyValue);
    return legacyValue;
  }

  async set(service: string, account: string, value: string): Promise<void> {
    await this.primary.set(service, account, value);
  }

  async delete(service: string, account: string): Promise<void> {
    await this.primary.delete(service, account);
    await this.legacy.delete(service, account);
  }
}

export function createKeychainStore(
  userDataPath: string,
  safeStorage: SafeStorage,
  platform = process.platform,
): KeychainStore {
  const encryptedStore = new SafeStorageKeychainStore(userDataPath, safeStorage);
  return platform === "darwin"
    ? new MigratingKeychainStore(encryptedStore, new SecurityCliKeychainStore())
    : encryptedStore;
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
