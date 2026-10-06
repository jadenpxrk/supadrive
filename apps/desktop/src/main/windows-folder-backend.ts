import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { mkdir as nodeMkdir, readFile, rmdir as nodeRmdir, stat as nodeStat, unlink, writeFile } from "node:fs/promises";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";

import type { BackendAppConfig } from "../shared/backend-types";
import type { SupadriveFolderStatus, SpaceFiles, UploadStatus } from "../shared/product-types";
import { mapFolderStatus } from "../shared/product-mappers";
import type { SupadriveFolderBackend, FolderBackendPrepareOptions } from "./folder-backend";
import { hasHostedStorageGrantConfig, hostedStorageGrantArgs } from "./hosted-storage-grants";
import { claimMountPath, mountPathOwnedByOther, releaseMountPath } from "./mount-path-owners";

export const WINDOWS_LOCAL_FOLDER_SIMULATOR_NOTE =
  "Windows folder backend simulator is fallback-only when the Supadrive Windows helper is unavailable.";

export const WINDOWS_HELPER_LOG_FILE_NAME = "SupadriveWinFsp.log";
export const WINDOWS_HELPER_PID_FILE_NAME = "SupadriveWinFsp.pid";
export const WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR = "Custom cache locations are not supported on Windows.";
export const WINDOWS_HELPER_CLEANUP_ERROR = "Supadrive for Windows could not stop its folder component.";
const windowsHelperIdentityError = "Supadrive for Windows could not verify its folder component identity.";

const processIdentityRetryDelaysMs = [0, 50, 100, 200, 400];

export type WindowsHelperProcessIdentity = {
  executablePath: string;
  startTime: string;
};

type WindowsHelperPidRecord = WindowsHelperProcessIdentity & {
  pid: number;
  mountPath?: string;
};

type WindowsLegacyPidRecord = {
  pid: number;
  legacy: true;
};

type WindowsPidRecord = WindowsHelperPidRecord | WindowsLegacyPidRecord;

type WindowsPidReadResult =
  | { state: "absent" }
  | { state: "unknown" }
  | { state: "record"; record: WindowsPidRecord };

type ProcessIdentityReader = (
  pid: number,
) => WindowsHelperProcessIdentity | null | Promise<WindowsHelperProcessIdentity | null>;

type HelperSpawner = (
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
) => Promise<ChildProcess>;

export type WindowsLocalFolderSimulatorBackendOptions = {
  env?: NodeJS.ProcessEnv;
  folderRoot?: string;
  mkdir?: typeof nodeMkdir;
  stat?: typeof nodeStat;
};

export class WindowsLocalFolderSimulatorBackend implements SupadriveFolderBackend {
  readonly kind = "windows-local-simulator";
  readonly folderRoot: string;
  private readonly mkdir: typeof nodeMkdir;
  private readonly stat: typeof nodeStat;

  constructor(options: WindowsLocalFolderSimulatorBackendOptions = {}) {
    this.folderRoot = options.folderRoot ?? windowsSimulatorFolderRoot(options.env);
    this.mkdir = options.mkdir ?? nodeMkdir;
    this.stat = options.stat ?? nodeStat;
  }

  async prepare(config: BackendAppConfig, options: FolderBackendPrepareOptions = {}): Promise<SupadriveFolderStatus> {
    if (!hasHostedStorageGrantConfig(config, options.apiBaseURL)) {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: "Supadrive Folder is not ready." });
    }
    await this.mkdir(this.folderRoot, { recursive: true });
    return mapFolderStatus({ path: this.folderRoot, mounted: true });
  }

  async status(): Promise<SupadriveFolderStatus> {
    try {
      const folder = await this.stat(this.folderRoot);
      return mapFolderStatus({ path: this.folderRoot, mounted: folder.isDirectory() });
    } catch {
      return mapFolderStatus({ path: this.folderRoot, mounted: false });
    }
  }

  async uploadStatus(): Promise<UploadStatus> {
    return { pendingCount: 0, files: [] };
  }

  async listSpaceFiles(): Promise<SpaceFiles> {
    return { files: [] };
  }
}

export type WindowsSupadriveFolderBackendOptions = {
  env?: NodeJS.ProcessEnv;
  folderRoot?: string;
  dataRoot?: string;
  helperPath?: () => string | null;
  mkdir?: typeof nodeMkdir;
  rmdir?: typeof nodeRmdir;
  spawner?: HelperSpawner;
  stat?: typeof nodeStat;
  processAlive?: (pid: number) => boolean;
  processIdentity?: ProcessIdentityReader;
  killProcess?: (pid: number) => void;
};

export class WindowsSupadriveFolderBackend implements SupadriveFolderBackend {
  readonly kind = "windows-helper";
  readonly dataRoot: string;
  private readonly spacesRoot: string;
  private activeMountPath: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly helperPath: () => string | null;
  private readonly mkdir: typeof nodeMkdir;
  private readonly rmdir: typeof nodeRmdir;
  private readonly spawner: HelperSpawner;
  private readonly stat: typeof nodeStat;
  private readonly processAlive: (pid: number) => boolean;
  private readonly processIdentity: ProcessIdentityReader;
  private readonly killProcess: (pid: number) => void;
  private verifiedProcess: WindowsHelperPidRecord | null = null;
  private pendingSpawnedHelper: ChildProcess | null = null;

  constructor(
    private readonly repoRoot: string,
    options: WindowsSupadriveFolderBackendOptions = {},
  ) {
    this.env = options.env ?? process.env;
    this.spacesRoot = options.folderRoot ?? windowsSupadriveFolderRoot(this.env);
    this.activeMountPath = this.spacesRoot;
    this.dataRoot = options.dataRoot ?? windowsSupadriveFolderDataRoot(this.env);
    this.helperPath = options.helperPath ?? bundledWindowsFolderHelperPath;
    this.mkdir = options.mkdir ?? nodeMkdir;
    this.rmdir = options.rmdir ?? nodeRmdir;
    this.spawner = options.spawner ?? ((command, args, env) => spawnDetached(command, args, env, this.logFile()));
    this.stat = options.stat ?? nodeStat;
    this.processAlive = options.processAlive ?? processExists;
    this.processIdentity = options.processIdentity ?? ((pid) => inspectWindowsProcess(pid, this.env));
    this.killProcess = options.killProcess ?? terminateProcess;
  }

  get folderRoot(): string {
    return this.activeMountPath;
  }

  async prepare(config: BackendAppConfig, options: FolderBackendPrepareOptions = {}): Promise<SupadriveFolderStatus> {
    this.activeMountPath = windowsSpaceMountPath(this.spacesRoot, config);
    if (!hasHostedStorageGrantConfig(config, options.apiBaseURL)) {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: "Supadrive Folder is not ready." });
    }
    if (options.cacheRootOverride?.trim()) {
      return mapFolderStatus({
        path: this.folderRoot,
        mounted: false,
        error: WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR,
      });
    }
    const executable = this.folderExecutable();
    if (!executable) {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: "Supadrive for Windows is not included in this build." });
    }
    if (!this.stopPendingSpawnedHelper()) {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: WINDOWS_HELPER_CLEANUP_ERROR });
    }
    if (mountPathOwnedByOther(this.folderRoot, this.dataRoot)) {
      return mapFolderStatus({
        path: this.folderRoot,
        mounted: false,
        error: "Another connected Space has the same name. Disconnect or rename it first.",
      });
    }
    claimMountPath(this.folderRoot, this.dataRoot);

    // WinFsp creates the mount directory itself and refuses one that already exists.
    await this.mkdir(win32.dirname(this.folderRoot), { recursive: true });
    try {
      await this.rmdir(this.folderRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        releaseMountPath(this.folderRoot, this.dataRoot);
        return mapFolderStatus({
          path: this.folderRoot,
          mounted: false,
          error: "A folder with this Space's name already exists. Move it, then connect again.",
        });
      }
    }
    await this.mkdir(this.logDirectory(), { recursive: true });
    const args = [
      "mount",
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
      "--object-prefix",
      config.objectPrefix ?? "",
      "--device-id",
      config.deviceID ?? "",
      "--mount",
      this.folderRoot,
      "--poll-interval",
      "2s",
      ...hostedStorageGrantArgs(config, options.apiBaseURL),
    ];
    let spawned: ChildProcess | undefined;
    try {
      spawned = await this.spawner(executable, args, options.sessionToken ? { SUPADRIVE_SYNC_SESSION_TOKEN: options.sessionToken } : undefined);
      const pid = spawned.pid;
      if (typeof pid !== "number" || pid <= 0) {
        this.verifiedProcess = null;
        this.pendingSpawnedHelper = spawned;
        const stopped = this.stopPendingSpawnedHelper();
        return mapFolderStatus({
          path: this.folderRoot,
          mounted: false,
          error: stopped ? "Supadrive for Windows could not start its folder component." : WINDOWS_HELPER_CLEANUP_ERROR,
        });
      }
      const identity = await this.waitForProcessIdentity(pid);
      if (identity && sameWindowsPath(identity.executablePath, executable)) {
        const record = { pid, ...identity, mountPath: this.folderRoot };
        this.verifiedProcess = record;
        await this.writePid(record);
      } else {
        this.verifiedProcess = null;
        this.pendingSpawnedHelper = spawned;
        const stopped = this.stopPendingSpawnedHelper();
        return mapFolderStatus({
          path: this.folderRoot,
          mounted: false,
          error: stopped ? windowsHelperIdentityError : WINDOWS_HELPER_CLEANUP_ERROR,
        });
      }
      this.pendingSpawnedHelper = null;
    } catch {
      this.verifiedProcess = null;
      if (spawned) {
        this.pendingSpawnedHelper = spawned;
      }
      const stopped = spawned ? this.stopPendingSpawnedHelper() : true;
      if (!stopped) {
        return mapFolderStatus({ path: this.folderRoot, mounted: false, error: WINDOWS_HELPER_CLEANUP_ERROR });
      }
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: "Supadrive for Windows could not start its folder component." });
    }
    return mapFolderStatus({ path: this.folderRoot, mounted: false, connecting: true });
  }

  async disconnect(): Promise<SupadriveFolderStatus> {
    if (!this.stopPendingSpawnedHelper()) {
      throw new Error(WINDOWS_HELPER_CLEANUP_ERROR);
    }
    const pidFile = await this.readPid();
    if (pidFile.state === "absent") {
      this.verifiedProcess = null;
      return mapFolderStatus({ path: this.folderRoot, mounted: false });
    }
    if (pidFile.state === "unknown") {
      throw new Error(windowsHelperIdentityError);
    }
    const record = pidFile.record;
    const inspection = await this.inspectProcess(record, this.folderExecutable());
    if (inspection.state === "unknown") {
      throw new Error(windowsHelperIdentityError);
    }
    if (inspection.state === "match") {
      this.killProcess(record.pid);
    }
    this.verifiedProcess = null;
    await this.clearPid();
    releaseMountPath(this.folderRoot, this.dataRoot);
    return mapFolderStatus({ path: this.folderRoot, mounted: false });
  }

  async status(): Promise<SupadriveFolderStatus> {
    if (!this.stopPendingSpawnedHelper()) {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: WINDOWS_HELPER_CLEANUP_ERROR });
    }
    const pidFile = await this.readPid();
    if (pidFile.state === "absent") {
      this.verifiedProcess = null;
      return mapFolderStatus({ path: this.folderRoot, mounted: false });
    }
    if (pidFile.state === "unknown") {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, error: windowsHelperIdentityError });
    }
    const record = pidFile.record;
    if ("mountPath" in record && record.mountPath) {
      this.activeMountPath = record.mountPath;
    }
    const executable = this.folderExecutable();
    const cached = executable ? this.cachedProcess(record, executable) : null;
    const inspection = cached
      ? { state: "match" as const, record: cached }
      : await this.inspectProcess(record, executable);
    if (inspection.state === "unknown") {
      return mapFolderStatus({
        path: this.folderRoot,
        mounted: false,
        error: windowsHelperIdentityError,
      });
    }
    if (inspection.state !== "match") {
      this.verifiedProcess = null;
      await this.clearPid().catch(() => undefined);
      return mapFolderStatus({ path: this.folderRoot, mounted: false });
    }
    this.verifiedProcess = inspection.record;
    claimMountPath(this.folderRoot, this.dataRoot);
    if ("legacy" in record) {
      await this.writePid(inspection.record).catch(() => undefined);
    }
    try {
      const folder = await this.stat(this.folderRoot);
      return mapFolderStatus({ path: this.folderRoot, mounted: folder.isDirectory() });
    } catch {
      return mapFolderStatus({ path: this.folderRoot, mounted: false, connecting: true });
    }
  }

  async uploadStatus(): Promise<UploadStatus> {
    return { pendingCount: 0, files: [] };
  }

  async listSpaceFiles(): Promise<SpaceFiles> {
    return { files: [] };
  }

  logFile(): string {
    return join(this.logDirectory(), WINDOWS_HELPER_LOG_FILE_NAME);
  }

  pidFile(): string {
    return join(this.dataRoot, WINDOWS_HELPER_PID_FILE_NAME);
  }

  private logDirectory(): string {
    return join(this.dataRoot, "Logs");
  }

  private async writePid(record: WindowsHelperPidRecord): Promise<void> {
    await this.mkdir(dirname(this.pidFile()), { recursive: true });
    await writeFile(this.pidFile(), `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  private async readPid(): Promise<WindowsPidReadResult> {
    try {
      const raw = (await readFile(this.pidFile(), "utf8")).trim();
      if (/^\d+$/.test(raw)) {
        const pid = Number(raw);
        return Number.isSafeInteger(pid) && pid > 0
          ? { state: "record", record: { pid, legacy: true } }
          : { state: "unknown" };
      }
      const parsed = JSON.parse(raw) as Partial<WindowsHelperPidRecord>;
      if (
        typeof parsed.pid !== "number"
        || !Number.isInteger(parsed.pid)
        || parsed.pid <= 0
        || typeof parsed.executablePath !== "string"
        || !parsed.executablePath.trim()
        || typeof parsed.startTime !== "string"
        || !parsed.startTime.trim()
      ) {
        return { state: "unknown" };
      }
      return {
        state: "record",
        record: {
          pid: parsed.pid,
          executablePath: parsed.executablePath,
          startTime: parsed.startTime,
          ...(typeof parsed.mountPath === "string" && parsed.mountPath.trim() ? { mountPath: parsed.mountPath } : {}),
        },
      };
    } catch (error) {
      return isNotFound(error) ? { state: "absent" } : { state: "unknown" };
    }
  }

  private async inspectProcess(
    record: WindowsPidRecord,
    executable: string | null,
  ): Promise<
    | { state: "absent" }
    | { state: "mismatch" }
    | { state: "unknown" }
    | { state: "match"; record: WindowsHelperPidRecord }
  > {
    if (!executable) {
      return { state: "mismatch" };
    }
    let alive = false;
    try {
      alive = this.processAlive(record.pid);
    } catch (error) {
      return isProcessAbsent(error) ? { state: "absent" } : { state: "unknown" };
    }
    if (!alive) {
      return { state: "absent" };
    }
    let identity: WindowsHelperProcessIdentity | null;
    try {
      identity = await this.processIdentity(record.pid);
    } catch {
      return { state: "unknown" };
    }
    if (!identity) {
      return { state: "unknown" };
    }
    if (!sameWindowsPath(identity.executablePath, executable)) {
      return { state: "mismatch" };
    }
    if (!("legacy" in record) && (
      !sameWindowsPath(identity.executablePath, record.executablePath)
      || identity.startTime !== record.startTime
    )) {
      return { state: "mismatch" };
    }
    return {
      state: "match",
      record: { pid: record.pid, ...identity, ...("mountPath" in record && record.mountPath ? { mountPath: record.mountPath } : {}) },
    };
  }

  private cachedProcess(record: WindowsPidRecord, executable: string): WindowsHelperPidRecord | null {
    const cached = this.verifiedProcess;
    if (!cached || cached.pid !== record.pid || !sameWindowsPath(cached.executablePath, executable)) {
      return null;
    }
    if (!("legacy" in record) && (
      !sameWindowsPath(cached.executablePath, record.executablePath)
      || cached.startTime !== record.startTime
    )) {
      return null;
    }
    try {
      return this.processAlive(record.pid) ? cached : null;
    } catch {
      return null;
    }
  }

  private async waitForProcessIdentity(pid: number): Promise<WindowsHelperProcessIdentity | null> {
    for (const delayMs of processIdentityRetryDelaysMs) {
      if (delayMs > 0) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
      }
      try {
        const identity = await this.processIdentity(pid);
        if (identity) {
          return identity;
        }
      } catch {
        // Process inspection can race helper startup.
      }
    }
    return null;
  }

  private async clearPid(): Promise<void> {
    try {
      await unlink(this.pidFile());
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }

  private folderExecutable(): string | null {
    if (this.env.SUPADRIVE_WINDOWS_FOLDER_PATH) {
      return this.env.SUPADRIVE_WINDOWS_FOLDER_PATH;
    }
    const bundledPath = this.helperPath();
    if (bundledPath) {
      return bundledPath;
    }
    const devPath = resolve(this.repoRoot, ".build", "supadrive-runtime", "SupadriveWinFsp.exe");
    return existsSync(devPath) ? devPath : null;
  }

  private stopPendingSpawnedHelper(): boolean {
    const spawned = this.pendingSpawnedHelper;
    if (!spawned) {
      return true;
    }
    const stopped = this.stopSpawnedHelper(spawned);
    if (stopped) {
      this.pendingSpawnedHelper = null;
    }
    return stopped;
  }

  private stopSpawnedHelper(spawned: ChildProcess): boolean {
    if (childHasExited(spawned)) {
      return true;
    }
    try {
      const killed = spawned.kill();
      if (!killed && !childHasExited(spawned)) {
        return false;
      }
      return childHasExited(spawned);
    } catch {
      return false;
    }
  }
}

export function windowsSimulatorFolderRoot(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(env.USERPROFILE ?? homedir(), "Supadrive");
}

export function windowsSupadriveFolderRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.SUPADRIVE_WINDOWS_MOUNT_PATH ?? win32.join(env.USERPROFILE ?? homedir(), "Supadrive");
}

const windowsReservedNames = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function windowsSpaceMountPath(
  spacesRoot: string,
  config: Partial<Pick<BackendAppConfig, "fileSpace" | "workspace">>,
): string {
  const raw = config.fileSpace?.trim() || config.workspace?.trim() || "Supadrive";
  let name = raw.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/, "");
  if (!name) name = "Supadrive";
  if (windowsReservedNames.test(name)) name = `_${name}`;
  return win32.join(spacesRoot, name);
}

export function windowsSupadriveFolderDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SUPADRIVE_WINDOWS_FOLDER_DATA_ROOT) {
    return env.SUPADRIVE_WINDOWS_FOLDER_DATA_ROOT;
  }
  return win32.join(env.APPDATA ?? join(env.USERPROFILE ?? homedir(), "AppData", "Roaming"), "supadrive-desktop", "SupadriveFolder");
}

export function bundledWindowsFolderHelperPath(resourcesPath = process.resourcesPath): string | null {
  if (!resourcesPath) {
    return null;
  }
  const candidates = [
    join(resourcesPath, "Helpers", "SupadriveWinFsp.exe"),
    join(resourcesPath, "..", "Helpers", "SupadriveWinFsp.exe"),
    join(resourcesPath, "SupadriveWinFsp.exe"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function spawnDetached(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  logPath?: string,
): Promise<ChildProcess> {
  return new Promise((resolveSpawn, reject) => {
    let logFd: number | undefined;
    if (logPath) {
      mkdirSync(dirname(logPath), { recursive: true });
      logFd = openSync(logPath, "a");
    }
    const child = spawn(command, args, {
      detached: true,
      env: env ? { ...process.env, ...env } : undefined,
      stdio: logFd === undefined ? "pipe" : ["ignore", logFd, logFd],
      windowsHide: true,
    });
    if (logFd !== undefined) {
      closeSync(logFd);
    }
    let settled = false;
    const startupTimer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.unref();
      resolveSpawn(child);
    }, 1_500);
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(startupTimer);
      reject(error);
    });
    child.on("exit", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(startupTimer);
      reject(new Error(`Supadrive Windows folder component exited during startup with code ${code ?? "unknown"}.`));
    });
  });
}

function inspectWindowsProcess(pid: number, env: NodeJS.ProcessEnv): Promise<WindowsHelperProcessIdentity | null> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve(null);
  }
  return new Promise((resolveIdentity) => {
    execFile(
      windowsPowerShellPath(env),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$ErrorActionPreference = 'Stop'",
          `$process = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}'`,
          "if ($null -eq $process) { exit 1 }",
          "[pscustomobject]@{ ExecutablePath = [string]$process.ExecutablePath; StartTime = ([datetime]$process.CreationDate).ToFileTimeUtc().ToString() } | ConvertTo-Json -Compress",
        ].join("; "),
      ],
      { encoding: "utf8", timeout: 2_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolveIdentity(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as { ExecutablePath?: unknown; StartTime?: unknown };
          if (
            typeof parsed.ExecutablePath !== "string"
            || !parsed.ExecutablePath.trim()
            || typeof parsed.StartTime !== "string"
            || !/^\d+$/.test(parsed.StartTime)
          ) {
            resolveIdentity(null);
            return;
          }
          resolveIdentity({ executablePath: parsed.ExecutablePath, startTime: parsed.StartTime });
        } catch {
          resolveIdentity(null);
        }
      },
    );
  });
}

function windowsPowerShellPath(env: NodeJS.ProcessEnv): string {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function sameWindowsPath(left: string, right: string): boolean {
  return normalizeWindowsPath(left) === normalizeWindowsPath(right);
}

function normalizeWindowsPath(path: string): string {
  const trimmed = path.trim().replace(/^\\\\\?\\/, "");
  return win32.normalize(win32.resolve(trimmed)).toLowerCase();
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isProcessAbsent(error)) {
      return false;
    }
    throw error;
  }
}

function terminateProcess(pid: number): void {
  try {
    process.kill(pid);
  } catch (error) {
    if (!isProcessAbsent(error)) {
      throw error;
    }
  }
}

function childHasExited(child: ChildProcess): boolean {
  return typeof child.exitCode === "number" || typeof child.signalCode === "string";
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isProcessAbsent(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && (error.code === "ENOENT" || error.code === "ESRCH");
}
