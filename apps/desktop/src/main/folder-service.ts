import { dialog, nativeImage, shell } from "electron";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import type { BackendAppConfig } from "../shared/backend-types";
import type {
  SupadriveFolderStatus,
  SpaceDirectory,
  SpaceEntry,
  SpaceFiles,
  UploadStatus,
} from "../shared/product-types";
import { mapFolderStatus } from "../shared/product-mappers";
import {
  createSupadriveFolderBackend,
  type SupadriveFolderBackend,
  type FolderBackendFactoryOptions,
  type FolderBackendPrepareOptions,
} from "./folder-backend";
import { copyFilesToSupadriveFolder } from "./file-copy";
import {
  assertRealPathInsideRoot,
  isPathInsideRoot,
  joinSpacePath,
  normalizeSpacePath,
  parentSpacePath,
  resolveMountedSpacePath,
  shouldHideSpaceEntry,
} from "./space-path";

export type FolderServicePrepareOptions = FolderBackendPrepareOptions;

export function resolveMountedSpaceFilePath(mountRoot: string, spacePath: string): string {
  return resolveMountedSpacePath(mountRoot, spacePath);
}

export type FolderServiceOptions = FolderBackendFactoryOptions & {
  backend?: SupadriveFolderBackend;
  thumbnailCacheDirectory?: string;
};

export class FolderService {
  private readonly backend: SupadriveFolderBackend;
  private readonly thumbnailCacheDirectory: string;

  constructor(repoRoot: string, dataRoot: string, options: FolderServiceOptions = {}) {
    this.backend = options.backend ?? createSupadriveFolderBackend(repoRoot, dataRoot, options);
    this.thumbnailCacheDirectory = options.thumbnailCacheDirectory ?? join(tmpdir(), thumbnailCacheDirectoryName);
  }

  async prepare(config: BackendAppConfig, options: FolderServicePrepareOptions = {}): Promise<SupadriveFolderStatus> {
    if (!this.hasRequiredConfig(config)) {
      return mapFolderStatus({ path: this.backend.folderRoot, mounted: false, error: "Supadrive Folder is not ready." });
    }
    return this.backend.prepare(config, options);
  }

  async status(): Promise<SupadriveFolderStatus> {
    return this.backend.status();
  }

  async disconnect(): Promise<SupadriveFolderStatus> {
    if (!this.backend.disconnect) {
      throw new Error("Disconnecting this Space is not available on this device.");
    }
    return this.backend.disconnect();
  }

  async chooseFiles(destinationPath = "/"): Promise<string[]> {
    const result = await dialog.showOpenDialog({
      title: "Add files",
      buttonLabel: "Add files",
      properties: ["openFile", "multiSelections"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    return this.importFiles(result.filePaths, destinationPath);
  }

  async importFiles(paths: string[], destinationPath = "/"): Promise<string[]> {
    const status = await this.requireReady("Connect this Space before adding files.");
    const mountRoot = status.path || this.backend.folderRoot;
    const sources: string[] = [];
    for (const candidate of paths) {
      if (typeof candidate !== "string") {
        continue;
      }
      const path = candidate.trim();
      if (!path || !isAbsolute(path) || isPathInsideRoot(path, mountRoot)) {
        continue;
      }
      try {
        const info = await lstat(path);
        if (info.isFile()) {
          sources.push(path);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[folder-import-stat-failed] path=${path}`, error);
        }
      }
    }
    if (sources.length === 0) {
      return [];
    }
    const destinationRoot = await assertRealPathInsideRoot(
      resolveMountedSpacePath(mountRoot, destinationPath),
      mountRoot,
    );
    return copyFilesToSupadriveFolder(sources, destinationRoot);
  }

  async openFolder(spacePath = "/"): Promise<void> {
    const status = await this.backend.status();
    const mountRoot = status.path || this.backend.folderRoot;
    const absolute = await assertRealPathInsideRoot(resolveMountedSpacePath(mountRoot, spacePath), mountRoot);
    if (await isLaunchable(absolute)) {
      shell.showItemInFolder(absolute);
      return;
    }
    const error = await shell.openPath(absolute);
    if (error) {
      throw new Error(`Supadrive Folder could not be opened: ${error}`);
    }
  }

  async openSpaceFile(spacePath: string): Promise<void> {
    const status = await this.requireReady("Connect this Space before opening files.");
    const mountRoot = status.path || this.backend.folderRoot;
    const absolute = await assertRealPathInsideRoot(resolveMountedSpacePath(mountRoot, spacePath), mountRoot);
    // Space files come from other members and the mount sets no quarantine
    // flag, so Gatekeeper never checks them. Reveal apps and scripts instead of running them.
    if (await isLaunchable(absolute)) {
      shell.showItemInFolder(absolute);
      return;
    }
    const error = await shell.openPath(absolute);
    if (error) {
      throw new Error(`Could not open file: ${error}`);
    }
  }

  async openFileSystemExtensions(): Promise<void> {
    await shell.openExternal("x-apple.systempreferences:com.apple.LoginItems-Settings.extension");
  }

  async uploadStatus(): Promise<UploadStatus> {
    return this.backend.uploadStatus();
  }

  async pinnedPaths(): Promise<string[]> {
    if (!this.backend.pinnedPaths) {
      return [];
    }
    return this.backend.pinnedPaths();
  }

  async unpinAll(): Promise<void> {
    if (!this.backend.unpinAll) {
      throw new Error("Unpinning is not available on this device.");
    }
    await this.backend.unpinAll();
  }

  async dropCache(): Promise<void> {
    if (!this.backend.dropCache) {
      throw new Error("Dropping the cache is not available on this device.");
    }
    await this.backend.dropCache();
  }

  async listSpaceFiles(): Promise<SpaceFiles> {
    return this.backend.listSpaceFiles();
  }

  async listSpaceDirectory(spacePath = "/"): Promise<SpaceDirectory> {
    const status = await this.requireReady("Connect this Space before browsing files.");
    const path = normalizeSpacePath(spacePath);
    const mountRoot = status.path || this.backend.folderRoot;
    const absolute = resolveMountedSpacePath(mountRoot, path);
    let mountEntries: SpaceEntry[] = [];
    let mountReadError: unknown;
    try {
      const realAbsolute = await assertRealPathInsideRoot(absolute, mountRoot);
      const mounted = await readMountDirectory(realAbsolute, path, mountRoot);
      mountEntries = mounted.entries;
      mountReadError = mounted.error;
    } catch (error) {
      mountReadError = error;
    }
    let snapshotEntries: SpaceEntry[] = [];
    try {
      const snapshot = await this.backend.listSpaceFiles();
      snapshotEntries = spaceEntriesFromFiles(path, snapshot?.files ?? []);
    } catch {
      // Keep the mount listing when the namespace snapshot is unavailable.
    }
    const entries = sortSpaceDirectoryEntries(unionSpaceEntries(snapshotEntries, mountEntries));
    if (entries.length === 0 && mountReadError) {
      throw mountReadError;
    }
    return { path, entries };
  }

  async getSpaceThumbnail(spacePath: string): Promise<string | null> {
    const status = await this.backend.status();
    if (status.state !== "ready") {
      return null;
    }
    const mountRoot = status.path || this.backend.folderRoot;
    try {
      const absolute = await assertRealPathInsideRoot(resolveMountedSpacePath(mountRoot, spacePath), mountRoot);
      const info = await stat(absolute);
      if (!info.isFile()) {
        return null;
      }
      if (/\.(mov|mp4|m4v|avi|mkv|webm)$/i.test(absolute) && process.platform === "darwin") {
        return await enqueueThumbnailOperation(async () => {
          // execFile cannot spawn from inside app.asar; the packager unpacks this helper.
          const { stdout } = await promisify(execFile)(join(__dirname.replace(/app\.asar(?=[\\/])/, "app.asar.unpacked"), "supadrive-video-thumbnail"), [absolute], {
            timeout: 15_000,
            maxBuffer: 1024 * 1024,
          });
          const image = stdout.trim();
          return image.startsWith("data:image/jpeg;base64,") ? image : null;
        });
      }
      // Remote FSKit files report allocSize 0. QuickLook treats that as empty,
      // so thumbnail a real local copy instead of the mount path.
      const cachePath = info.size > 0 && info.size <= thumbnailByteLimit
        ? thumbnailCachePath(this.thumbnailCacheDirectory, absolute, info.size, info.mtimeMs)
        : null;
      const renderThumbnail = async (): Promise<string | null> => {
        const releaseThumbnailPath = cachePath ? retainThumbnailPath(cachePath) : null;
        try {
          const localPath = await copySpaceFileForThumbnail(this.thumbnailCacheDirectory, absolute, info.size, info.mtimeMs);
          const thumbnail = await nativeImage.createThumbnailFromPath(localPath, { width: 256, height: 256 });
          return thumbnail.isEmpty() ? null : `data:image/png;base64,${thumbnail.toPNG().toString("base64")}`;
        } finally {
          releaseThumbnailPath?.();
        }
      };
      return cachePath ? await enqueueThumbnailOperation(renderThumbnail) : await renderThumbnail();
    } catch {
      return null;
    }
  }

  async createSpaceFolder(spacePath: string): Promise<SpaceDirectory> {
    const status = await this.requireReady("Connect this Space before creating folders.");
    const path = normalizeSpacePath(spacePath);
    if (path === "/") {
      throw new Error("Choose a folder name.");
    }
    const segments = path.split("/").filter(Boolean);
    const leaf = segments.at(-1) ?? "";
    if (!leaf || leaf.includes("/") || leaf.includes("\\")) {
      throw new Error("Invalid folder name.");
    }
    const parent = parentSpacePath(path);
    const mountRoot = status.path || this.backend.folderRoot;
    const parentAbsolute = resolveMountedSpacePath(mountRoot, parent);
    let parentInfo;
    let realParentAbsolute: string;
    try {
      realParentAbsolute = await assertRealPathInsideRoot(parentAbsolute, mountRoot);
      parentInfo = await stat(realParentAbsolute);
    } catch {
      throw new Error("Parent folder is missing.");
    }
    if (!parentInfo.isDirectory()) {
      throw new Error("Parent folder is missing.");
    }
    try {
      await mkdir(join(realParentAbsolute, leaf), { recursive: false });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") {
        throw new Error("A folder with that name already exists.");
      }
      if (code === "EPERM" || code === "EACCES" || code === "EROFS") {
        throw new Error("This Space could not create a folder here.");
      }
      throw error;
    }
    return this.listSpaceDirectory(parent);
  }

  async deleteSpaceItem(spacePath: string): Promise<SpaceDirectory> {
    const status = await this.requireReady("Connect this Space before deleting items.");
    const path = normalizeSpacePath(spacePath);
    if (path === "/") {
      throw new Error("Choose an item to delete.");
    }
    const parent = parentSpacePath(path);
    const mountRoot = status.path || this.backend.folderRoot;
    const absolute = resolveMountedSpacePath(mountRoot, path);
    let realParentAbsolute: string;
    try {
      realParentAbsolute = await assertRealPathInsideRoot(
        resolveMountedSpacePath(mountRoot, parent),
        mountRoot,
      );
      // Removing a final symlink unlinks the link itself. Resolve only the
      // parent so an intermediate symlink cannot redirect recursive removal.
      await rm(join(realParentAbsolute, basename(absolute)), { recursive: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new Error("That item is no longer in this Space.");
      }
      if (code === "EPERM" || code === "EACCES" || code === "EROFS") {
        throw new Error("This Space could not delete that item.");
      }
      throw error;
    }
    const directory = await this.listSpaceDirectory(parent);
    return {
      path: directory.path,
      entries: excludePathAndDescendants(directory.entries, path),
    };
  }

  private async requireReady(fallback: string): Promise<SupadriveFolderStatus> {
    const status = await this.backend.status();
    if (status.state !== "ready") {
      throw new Error(status.message || fallback);
    }
    return status;
  }

  private hasRequiredConfig(config: BackendAppConfig): boolean {
    return Boolean(config.bucket && config.region && config.controlKey && config.priorityKey);
  }
}

const launchableExtensions = new Set([
  ".action", ".app", ".applescript", ".bat", ".cmd", ".com", ".command", ".cpl", ".exe", ".fileloc",
  ".hta", ".inetloc", ".jar", ".js", ".jse", ".lnk", ".mpkg", ".msi", ".pkg", ".prefpane", ".ps1",
  ".reg", ".scpt", ".scr", ".sh", ".terminal", ".tool", ".url", ".vbs", ".webloc", ".workflow", ".wsf",
]);

export async function isLaunchable(path: string): Promise<boolean> {
  if (launchableExtensions.has(extname(path).toLowerCase())) {
    return true;
  }
  try {
    const info = await stat(path);
    // Opening an executable file without an extension runs it in Terminal.
    return info.isFile() && (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function spaceEntriesFromFiles(
  currentPath: string,
  files: SpaceFiles["files"],
): SpaceEntry[] {
  const prefix = currentPath === "/" ? "/" : `${currentPath}/`;
  const entries = new Map<string, SpaceEntry>();
  for (const file of files) {
    const filePath = normalizeSpacePath(file.path);
    if (!filePath.startsWith(prefix)) {
      continue;
    }
    const remainder = filePath.slice(prefix.length);
    const [name, ...descendants] = remainder.split("/");
    if (!name) {
      continue;
    }
    const entryPath = joinSpacePath(currentPath, name);
    entries.set(entryPath, {
      id: entryPath,
      name,
      path: entryPath,
      kind: descendants.length > 0 ? "directory" : "file",
      sizeBytes: descendants.length > 0 ? 0 : Math.max(0, file.sizeBytes),
    });
  }
  return [...entries.values()];
}

async function readMountDirectory(
  absolute: string,
  spacePath: string,
  mountRoot: string,
): Promise<{ entries: SpaceEntry[]; error?: unknown }> {
  const entries: SpaceEntry[] = [];
  try {
    const names = await readdir(absolute);
    for (const name of names) {
      if (shouldHideSpaceEntry(name)) {
        continue;
      }
      try {
        const realEntry = await assertRealPathInsideRoot(join(absolute, name), mountRoot);
        const info = await stat(realEntry);
        const entryPath = joinSpacePath(spacePath, name);
        entries.push({
          id: entryPath,
          name,
          path: entryPath,
          kind: info.isDirectory() ? "directory" : "file",
          sizeBytes: info.isDirectory() ? 0 : Math.max(0, info.size),
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[folder-entry-stat-failed] path=${joinSpacePath(spacePath, name)}`, error);
        }
      }
    }
    return { entries };
  } catch (error) {
    return { entries, error };
  }
}

const thumbnailByteLimit = 50 * 1024 * 1024;
const thumbnailCacheDirectoryName = "supadrive-thumbnails";
const thumbnailCacheFileLimit = 64;
const thumbnailCacheByteLimit = 256 * 1024 * 1024;
const thumbnailCacheMaxAgeMs = 24 * 60 * 60 * 1000;
let thumbnailOperationQueue: Promise<void> = Promise.resolve();
const thumbnailInFlightPaths = new Map<string, number>();

type ThumbnailCacheFile = {
  path: string;
  size: number;
  mtimeMs: number;
};

export async function cleanupThumbnailCache(
  directory: string,
  preservePath?: string,
  additionalBytes = 0,
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }

  const now = Date.now();
  const files: ThumbnailCacheFile[] = [];
  for (const name of names) {
    const path = join(directory, name);
    let info;
    try {
      info = await lstat(path);
    } catch {
      continue;
    }
    if (!info.isFile()) {
      continue;
    }
    if (path !== preservePath && !thumbnailInFlightPaths.has(path) && now - info.mtimeMs > thumbnailCacheMaxAgeMs) {
      try {
        await rm(path, { force: true });
        continue;
      } catch {
        // Keep failed removals in the budget calculation below.
      }
    }
    files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
  }

  files.sort((left, right) => left.mtimeMs - right.mtimeMs);
  let totalBytes = files.reduce((total, file) => total + file.size, 0);
  while (files.length > thumbnailCacheFileLimit || totalBytes + additionalBytes > thumbnailCacheByteLimit) {
    const oldestIndex = files.findIndex(
      (file) => file.path !== preservePath && !thumbnailInFlightPaths.has(file.path),
    );
    if (oldestIndex < 0) {
      break;
    }
    const [oldest] = files.splice(oldestIndex, 1);
    try {
      await rm(oldest.path, { force: true });
      totalBytes -= oldest.size;
    } catch (error) {
      throw new Error("Thumbnail cache cleanup failed.", { cause: error });
    }
  }
  if (files.length > thumbnailCacheFileLimit || totalBytes + additionalBytes > thumbnailCacheByteLimit) {
    throw new Error("Thumbnail cache capacity is busy.");
  }
}

async function copySpaceFileForThumbnail(directory: string, absolute: string, size: number, mtimeMs: number): Promise<string> {
  if (size <= 0 || size > thumbnailByteLimit) {
    return absolute;
  }
  await mkdir(directory, { recursive: true });
  const localPath = thumbnailCachePath(directory, absolute, size, mtimeMs);
  let existingSize = 0;
  try {
    const existing = await stat(localPath);
    if (existing.isFile() && existing.size === size) {
      await utimes(localPath, new Date(), new Date());
      await cleanupThumbnailCache(directory, localPath);
      return localPath;
    }
    if (existing.isFile()) {
      existingSize = existing.size;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[thumbnail-cache-stat-failed] path=${localPath}`, error);
    }
  }
  await cleanupThumbnailCache(directory, localPath, Math.max(0, size - existingSize));
  try {
    await copyFile(absolute, localPath);
  } catch {
    await writeFile(localPath, await readFile(absolute));
  }
  await cleanupThumbnailCache(directory, localPath).catch(() => undefined);
  return localPath;
}

function thumbnailCachePath(directory: string, absolute: string, size: number, mtimeMs: number): string {
  const digest = createHash("sha1").update(`${absolute}:${size}:${mtimeMs}`).digest("hex").slice(0, 16);
  return join(directory, `${digest}${extname(absolute) || ".bin"}`);
}

function retainThumbnailPath(path: string): () => void {
  thumbnailInFlightPaths.set(path, (thumbnailInFlightPaths.get(path) ?? 0) + 1);
  return () => {
    const count = thumbnailInFlightPaths.get(path) ?? 0;
    if (count <= 1) {
      thumbnailInFlightPaths.delete(path);
    } else {
      thumbnailInFlightPaths.set(path, count - 1);
    }
  };
}

function enqueueThumbnailOperation<T>(operation: () => Promise<T>): Promise<T> {
  const next = thumbnailOperationQueue.then(operation, operation);
  thumbnailOperationQueue = next.then(() => undefined, () => undefined);
  return next;
}

function unionSpaceEntries(snapshot: SpaceEntry[], mount: SpaceEntry[]): SpaceEntry[] {
  const byPath = new Map(snapshot.map((entry) => [entry.path, entry]));
  for (const entry of mount) {
    byPath.set(entry.path, entry);
  }
  return [...byPath.values()];
}

function excludePathAndDescendants(entries: SpaceEntry[], path: string): SpaceEntry[] {
  const prefix = `${path}/`;
  return entries.filter((entry) => entry.path !== path && !entry.path.startsWith(prefix));
}

function sortSpaceDirectoryEntries(entries: SpaceEntry[]): SpaceEntry[] {
  return [...entries].sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === "directory" ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
}
