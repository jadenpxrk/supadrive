import { constants, existsSync } from "node:fs";
import { access as nodeAccess, mkdir as nodeMkdir, stat as nodeStat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, posix, resolve } from "node:path";

import type { BackendAppConfig } from "../shared/backend-types";
import type { SupadriveFolderStatus, SpaceFiles, UploadStatus } from "../shared/product-types";
import { mapFolderStatus, mapSpaceFiles, mapUploadStatus } from "../shared/product-mappers";
import type { SupadriveFolderBackend, FolderBackendPrepareOptions } from "./folder-backend";
import { hostedStorageGrantArgs } from "./hosted-storage-grants";
import { claimMountPath, mountPathOwnedByOther, releaseMountPath } from "./mount-path-owners";

export const MACOS_SUPADRIVE_MOUNT_ROOT = "/Volumes";
const macOSSupadriveMountContainer = posix.join(MACOS_SUPADRIVE_MOUNT_ROOT, "Supadrive");
const supadriveFolderStartTimeoutMs = 3 * 60_000;
const supadriveFolderCommandTimeoutMs = 30_000;
const mountPathRepairTimeoutMs = 3_000;
const mountPathRepairPollMs = 100;

type CommandRunner = (command: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;
type MountPathPreparer = (mountPath: string) => Promise<void>;
type PathAccess = (path: string, mode?: number) => Promise<void>;

const clearMountpointShellScript = `
mount_path="$1"
/usr/sbin/diskutil unmount force "$mount_path" >/dev/null 2>&1 || true
/sbin/umount -f "$mount_path" >/dev/null 2>&1 || true
`;

export const volumeDisplayName = (config: Partial<Pick<BackendAppConfig, "fileSpace" | "workspace">>): string => {
  const filespaceName = config.fileSpace?.trim();
  if (filespaceName) {
    return filespaceName;
  }
  const workspaceName = config.workspace?.trim();
  if (workspaceName) {
    return workspaceName;
  }
  return "Supadrive";
};

export const productMountPath = (config: Partial<Pick<BackendAppConfig, "fileSpace" | "fileSpaceID" | "workspace">>): string => {
  const mountName = volumeDisplayName(config).replace(/[/:\0]/g, "-").trim() || "Supadrive";
  return posix.join(MACOS_SUPADRIVE_MOUNT_ROOT, "Supadrive", mountName);
};

export const clearMacOSMountPath = async (mountPath: string, runner: CommandRunner): Promise<void> => {
  const isContainer = mountPath === macOSSupadriveMountContainer;
  const isSpaceMount = posix.dirname(mountPath) === macOSSupadriveMountContainer;
  if (!isContainer && !isSpaceMount) {
    throw new Error("Supadrive refused to prepare a folder outside /Volumes.");
  }
  // Dead FSKit mounts stay in the mount table and return EIO on mkdir/chown.
  // Clear them without admin first; user mounts can usually be force-unmounted.
  await runner("/bin/sh", ["-c", clearMountpointShellScript, "supadrive-clear-mount", mountPath]);
};

export const prepareMacOSMountPath = async (
  mountPath: string,
  runner: CommandRunner,
  access: PathAccess = nodeAccess,
  mkdir: typeof nodeMkdir = nodeMkdir,
): Promise<void> => {
  const isLegacyMount = mountPath === macOSSupadriveMountContainer;
  if (!isLegacyMount && posix.dirname(mountPath) !== macOSSupadriveMountContainer) {
    throw new Error("Supadrive refused to use an unexpected mount location.");
  }
  await clearMacOSMountPath(mountPath, runner);
  const deadline = Date.now() + mountPathRepairTimeoutMs;
  while (true) {
    try {
      await access(isLegacyMount ? mountPath : macOSSupadriveMountContainer, constants.W_OK);
      if (!isLegacyMount) {
        await mkdir(mountPath, { recursive: true });
        await access(mountPath, constants.W_OK);
      }
      return;
    } catch {
      if (Date.now() >= deadline) {
        throw new Error("Supadrive's Finder mount service is unavailable. Reinstall Supadrive to repair it.");
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, mountPathRepairPollMs));
    }
  }
};

export type MacOSSupadriveFolderBackendOptions = {
  env?: NodeJS.ProcessEnv;
  helperPath?: () => string | null;
  mkdir?: typeof nodeMkdir;
  prepareMountPath?: MountPathPreparer;
  runner?: CommandRunner;
  stat?: typeof nodeStat;
};

export class MacOSSupadriveFolderBackend implements SupadriveFolderBackend {
  readonly kind = "macos-helper";
  private activeMountPath = posix.join(MACOS_SUPADRIVE_MOUNT_ROOT, "Supadrive");
  private readonly env: NodeJS.ProcessEnv;
  private readonly helperPath: () => string | null;
  private readonly mkdir: typeof nodeMkdir;
  private readonly prepareMountPath: MountPathPreparer;
  private readonly runner: CommandRunner;
  private readonly stat: typeof nodeStat;

  constructor(
    private readonly repoRoot: string,
    private readonly dataRoot: string,
    options: MacOSSupadriveFolderBackendOptions = {},
  ) {
    this.env = options.env ?? process.env;
    this.helperPath = options.helperPath ?? bundledFolderHelperPath;
    this.mkdir = options.mkdir ?? nodeMkdir;
    this.runner = options.runner ?? ((command, args, env) => spawnCommand(command, args, this.repoRoot, env));
    this.prepareMountPath = options.prepareMountPath ?? ((mountPath) => prepareMacOSMountPath(mountPath, this.runner));
    this.stat = options.stat ?? nodeStat;
  }

  get folderRoot(): string {
    return this.activeMountPath;
  }

  async prepare(config: BackendAppConfig, options: FolderBackendPrepareOptions = {}): Promise<SupadriveFolderStatus> {
    const grantArgs = hostedStorageGrantArgs(config, options.apiBaseURL);
    const mountPath = productMountPath(config);
    this.activeMountPath = mountPath;
    if (options.apiBaseURL && grantArgs.length === 0) {
      return mapFolderStatus({ path: mountPath, mounted: false, error: "Supadrive Folder is not ready." });
    }
    const current = await this.status();
    if (current.state === "ready" && current.path === mountPath) {
      return current;
    }
    if (mountPathOwnedByOther(mountPath, this.dataRoot)) {
      return mapFolderStatus({
        path: mountPath,
        mounted: false,
        error: `Another connected Space is already named "${volumeDisplayName(config)}". Disconnect or rename it first.`,
      });
    }
    claimMountPath(mountPath, this.dataRoot);
    const executable = this.folderExecutable();
    const args = [
      "start",
      "--device-id",
      config.deviceID ?? "mac-supadrive",
      "--mount",
      mountPath,
      "--data-root",
      this.dataRoot,
      "--workspace",
      volumeDisplayName(config),
      "--bucket",
      config.bucket ?? "",
      "--region",
      config.region ?? "",
      "--endpoint-url",
      config.endpointURL ?? "",
      "--control-key",
      config.controlKey ?? "",
      "--priority-key",
      config.priorityKey ?? "",
      "--write-object-prefix",
      config.objectPrefix ?? "",
      ...(options.cacheSizeBytes && Number.isFinite(options.cacheSizeBytes)
        ? ["--cache-size-bytes", String(Math.floor(options.cacheSizeBytes))]
        : []),
      ...(options.cacheRootOverride?.trim()
        ? ["--cache-root", options.cacheRootOverride.trim()]
        : []),
      ...(options.downloadBytesPerSecond && Number.isFinite(options.downloadBytesPerSecond)
        ? ["--download-bytes-per-second", String(Math.floor(options.downloadBytesPerSecond))]
        : []),
      ...(options.uploadBytesPerSecond && Number.isFinite(options.uploadBytesPerSecond)
        ? ["--upload-bytes-per-second", String(Math.floor(options.uploadBytesPerSecond))]
        : []),
      ...grantArgs,
    ];
    try {
      await this.mkdir(this.dataRoot, { recursive: true });
      await this.prepareMountPath(mountPath);
      await this.runner(executable, args, options.sessionToken ? { SUPADRIVE_SYNC_SESSION_TOKEN: options.sessionToken } : undefined);
      return this.status();
    } catch (error) {
      releaseMountPath(mountPath, this.dataRoot);
      const message = error instanceof Error ? error.message : String(error);
      if (isFSKitPermissionError(message)) {
        return mapFolderStatus({ path: mountPath, mounted: false, permissionNeeded: true });
      }
      throw error;
    }
  }

  async status(): Promise<SupadriveFolderStatus> {
    try {
      const output = await this.runner(this.folderExecutable(), ["status", "--data-root", this.dataRoot]);
      const fields = parseKeyValueOutput(output);
      const mountPath = fields.mountPath?.trim() || this.activeMountPath;
      this.activeMountPath = mountPath;
      const fskitEnabled = fields.fskitEnabled !== "false";
      const mounted = fields.mounted === "true";
      const watcherAlive = fields.syncWatcherAlive !== "false";
      const startInProgress = fields.startInProgress === "true";
      if (mounted || startInProgress) {
        claimMountPath(mountPath, this.dataRoot);
      } else {
        releaseMountPath(mountPath, this.dataRoot);
      }
      return mapFolderStatus({
        path: mountPath,
        mounted: mounted && (!fskitEnabled || watcherAlive),
        permissionNeeded: !mounted && !fskitEnabled,
        connecting: !mounted && startInProgress && fskitEnabled,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Supadrive Folder status failed.";
      return mapFolderStatus({ path: this.activeMountPath, mounted: false, error: message });
    }
  }

  async disconnect(): Promise<SupadriveFolderStatus> {
    await this.runner(this.folderExecutable(), ["stop", "--data-root", this.dataRoot]);
    releaseMountPath(this.activeMountPath, this.dataRoot);
    return this.status();
  }

  async uploadStatus(): Promise<UploadStatus> {
    try {
      const output = await this.runner(this.folderExecutable(), ["status", "--data-root", this.dataRoot]);
      const fields = parseKeyValueOutput(output);
      if (fields.mountPath?.trim()) {
        this.activeMountPath = fields.mountPath.trim();
      }
      return mapUploadStatus({
        pendingCount: Number(fields.pendingWriteCount ?? 0),
        uploadedBytes: Number(fields.pendingWriteUploadedBytes ?? 0),
        totalBytes: Number(fields.pendingWriteBytes ?? 0),
      });
    } catch {
      try {
        const mounted = await this.stat(this.activeMountPath);
        if (mounted.isDirectory()) {
          return { pendingCount: 0, files: [] };
        }
      } catch {
        return { pendingCount: 0, files: [] };
      }
      return { pendingCount: 0, files: [] };
    }
  }

  async listSpaceFiles(): Promise<SpaceFiles> {
    try {
      const output = await this.runner(this.folderExecutable(), ["list-files", "--data-root", this.dataRoot]);
      const trimmed = output.trim();
      if (!trimmed) {
        return { files: [] };
      }
      const parsed = JSON.parse(trimmed) as { files?: Array<{ path?: string; logicalSizeBytes?: number; type?: string }> };
      return mapSpaceFiles(parsed);
    } catch {
      return { files: [] };
    }
  }

  async pinnedPaths(): Promise<string[]> {
    try {
      const output = await this.runner(this.folderExecutable(), ["status", "--data-root", this.dataRoot]);
      const fields = parseKeyValueOutput(output);
      return (fields.pinnedPaths ?? "")
        .split(",")
        .map((path) => path.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async unpinAll(): Promise<void> {
    await this.runner(this.folderExecutable(), ["unpin-all", "--data-root", this.dataRoot]);
  }

  async dropCache(): Promise<void> {
    await this.runner(this.folderExecutable(), ["drop-cache", "--data-root", this.dataRoot]);
  }

  private folderExecutable(): string {
    const envPath = this.env.SUPADRIVE_FOLDER_PATH;
    if (envPath) {
      return envPath;
    }
    const bundledPath = this.helperPath();
    if (bundledPath) {
      return bundledPath;
    }
    return resolve(this.repoRoot, ".build", "supadrive-runtime", "SupadriveFolder");
  }
}

export function bundledFolderHelperPath(resourcesPath = process.resourcesPath): string | null {
  if (!resourcesPath) {
    return null;
  }
  const candidates = [
    join(resourcesPath, "..", "Helpers", "SupadriveFilesystemHelper.app", "Contents", "MacOS", "SupadriveFolder"),
    join(resourcesPath, "Helpers", "SupadriveFilesystemHelper.app", "Contents", "MacOS", "SupadriveFolder"),
    join(resourcesPath, "..", "Helpers", "SupadriveFolder"),
    join(resourcesPath, "Helpers", "SupadriveFolder"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function parseKeyValueOutput(output: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index <= 0) {
      continue;
    }
    result[line.slice(0, index)] = line.slice(index + 1);
  }
  return result;
}

export function isFSKitPermissionError(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("permission is off in macos") ||
    text.includes("file system extensions") ||
    text.includes("is disabled") ||
    text.includes("module com.jaehyeongpark.supadrive.filesystem is disabled")
  );
}

function spawnCommand(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env: env ? { ...process.env, ...env } : undefined });
    const starting = args[0] === "start";
    // A hung FSKit mount can block stop/status forever and keep the app from quitting.
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(starting
        ? "Supadrive Folder took too long to connect. Try again."
        : "Supadrive Folder did not respond. Try again."));
    }, starting ? supadriveFolderStartTimeoutMs : supadriveFolderCommandTimeoutMs);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) {
        resolveRun(stdout);
      } else {
        reject(new Error(stderr || stdout || "Supadrive Folder request failed."));
      }
    });
  });
}
