import { access, open, rm, stat } from "node:fs/promises";
import { basename, extname, posix } from "node:path";

type CopyError = Error & { code?: string };

export type SupadriveFileCopyDeps = {
  exists: (path: string) => Promise<boolean>;
  copyExclusive: (source: string, destination: string) => Promise<void>;
};

export async function copyFilesToSupadriveFolder(
  sources: string[],
  destinationRoot = "/Volumes",
  deps: SupadriveFileCopyDeps = nodeFileCopyDeps,
): Promise<string[]> {
  const copied: string[] = [];
  for (const source of sources) {
    const destination = await copyFileToUniqueDestination(source, destinationRoot, deps);
    copied.push(basename(destination));
  }
  return copied;
}

export async function copyFileToUniqueDestination(
  source: string,
  destinationRoot: string,
  deps: SupadriveFileCopyDeps,
): Promise<string> {
  for (let index = 1; index <= 10_000; index += 1) {
    const destination = destinationPathFor(source, destinationRoot, index);
    if (await deps.exists(destination)) {
      continue;
    }
    try {
      await deps.copyExclusive(source, destination);
      return destination;
    } catch (error) {
      if ((error as CopyError).code === "EEXIST") {
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Could not choose a unique Supadrive destination for ${basename(source)}.`);
}

export function destinationPathFor(source: string, destinationRoot: string, index: number): string {
  const filename = basename(source);
  if (index <= 1) {
    return posix.join(destinationRoot, filename);
  }
  const extension = extname(filename);
  const stem = extension ? filename.slice(0, -extension.length) : filename;
  return posix.join(destinationRoot, `${stem} ${index}${extension}`);
}

export const nodeFileCopyDeps: SupadriveFileCopyDeps = {
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async copyExclusive(source, destination) {
    const sourceStat = await stat(source);
    const sourceFile = await open(source, "r");
    let destinationFile;
    let created = false;
    try {
      destinationFile = await open(destination, "wx");
      created = true;
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let copiedBytes = 0;
      while (true) {
        const { bytesRead } = await sourceFile.read(buffer, 0, buffer.length, copiedBytes);
        if (bytesRead === 0) break;
        let writtenBytes = 0;
        while (writtenBytes < bytesRead) {
          const result = await destinationFile.write(buffer, writtenBytes, bytesRead - writtenBytes, copiedBytes + writtenBytes);
          writtenBytes += result.bytesWritten;
        }
        copiedBytes += bytesRead;
      }
      await destinationFile.sync();
      const destinationStat = await destinationFile.stat();
      if (copiedBytes !== sourceStat.size || destinationStat.size !== sourceStat.size) {
        throw new Error(`Supadrive copied ${destinationStat.size} of ${sourceStat.size} bytes from ${basename(source)}.`);
      }
    } catch (error) {
      await destinationFile?.close().catch(() => undefined);
      destinationFile = undefined;
      // EEXIST means another writer owns this path; never delete a file this call did not create.
      if (created) await rm(destination, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      await destinationFile?.close();
      await sourceFile.close();
    }
  },
};
