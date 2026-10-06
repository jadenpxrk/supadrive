import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type KeychainStore = {
  get: (service: string, account: string) => Promise<string | null>;
  set: (service: string, account: string, value: string) => Promise<void>;
  delete: (service: string, account: string) => Promise<void>;
};

export class SecurityCliKeychainStore implements KeychainStore {
  async get(service: string, account: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync("/usr/bin/security", [
        "find-generic-password",
        "-s",
        service,
        "-a",
        account,
        "-w",
      ]);
      const value = stdout.trimEnd();
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  async set(service: string, account: string, value: string): Promise<void> {
    await execFileAsync("/usr/bin/security", [
      "add-generic-password",
      "-U",
      "-s",
      service,
      "-a",
      account,
      "-w",
      value,
    ]);
  }

  async delete(service: string, account: string): Promise<void> {
    try {
      await execFileAsync("/usr/bin/security", [
        "delete-generic-password",
        "-s",
        service,
        "-a",
        account,
      ]);
    } catch {
      return;
    }
  }
}
