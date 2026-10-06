import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const deviceIDFileName = "DeviceID";

export async function loadOrCreateDeviceID(
  userDataPath: string,
  platform = process.platform,
  generateID: () => string = randomUUID,
): Promise<string> {
  const path = join(userDataPath, deviceIDFileName);
  try {
    const stored = (await readFile(path, "utf8")).trim();
    if (stored) {
      return stored;
    }
  } catch (error) {
    if (!isMissingFile(error)) {
      throw error;
    }
  }

  const deviceID = `${platform}-${generateID()}`;
  await mkdir(userDataPath, { recursive: true });
  await writeFile(path, `${deviceID}\n`, { mode: 0o600 });
  return deviceID;
}

function isMissingFile(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
