import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BackendAppConfig } from "../shared/backend-types";
import { createSupadriveFolderBackend } from "./folder-backend";
import { hostedStorageGrantArgs } from "./hosted-storage-grants";
import { clearMountPathOwners } from "./mount-path-owners";
import {
  MACOS_SUPADRIVE_MOUNT_ROOT,
  MacOSSupadriveFolderBackend,
  prepareMacOSMountPath,
  productMountPath,
  volumeDisplayName,
} from "./macos-folder-backend";
import {
  WindowsSupadriveFolderBackend,
  windowsSpaceMountPath,
  type WindowsHelperProcessIdentity,
  WINDOWS_HELPER_CLEANUP_ERROR,
  WINDOWS_HELPER_PID_FILE_NAME,
  WINDOWS_LOCAL_FOLDER_SIMULATOR_NOTE,
  WindowsLocalFolderSimulatorBackend,
  windowsSupadriveFolderRoot,
  windowsSimulatorFolderRoot,
} from "./windows-folder-backend";

const appConfig: BackendAppConfig = {
  accountEmail: "person@example.com",
  tenantID: "team-a",
  workspaceID: "workspace-a",
  workspace: "Acme Workspace",
  fileSpaceID: "filespace-a",
  fileSpace: "Projects",
  deviceID: "device-a",
  bucket: "bucket-a",
  region: "us-east-1",
  endpointURL: "https://storage.supadrive.test",
  controlKey: "_supadrive/control/workspaces/workspace-a/namespace.json",
  priorityKey: "_supadrive/control/workspaces/workspace-a/priority.json",
  objectPrefix: "teams/team-a/workspaces/workspace-a/filespaces/filespace-a/",
};

// Windows paths are plain relative names on macOS; creating them would litter the repo.
const mkdirSkippingWindowsPaths = (async (path: Parameters<typeof mkdir>[0], options?: Parameters<typeof mkdir>[1]) =>
  String(path).startsWith("C:\\") ? undefined : mkdir(path, options)) as typeof mkdir;

describe("folder backends", () => {
  beforeEach(() => clearMountPathOwners());

  it("uses the Space name as the Finder volume path", () => {
    expect(volumeDisplayName(appConfig)).toBe("Projects");
    expect(productMountPath(appConfig)).toBe("/Volumes/Supadrive/Projects");
    expect(volumeDisplayName({ workspace: "Acme Workspace", fileSpace: undefined })).toBe("Acme Workspace");
    expect(productMountPath({ workspace: "Acme Workspace", fileSpace: undefined })).toBe("/Volumes/Supadrive/Acme Workspace");
    expect(volumeDisplayName({ workspace: undefined, fileSpace: undefined })).toBe("Supadrive");
    expect(productMountPath({ workspace: undefined, fileSpace: undefined })).toBe("/Volumes/Supadrive/Supadrive");
  });

  it("selects the backend by platform", () => {
    const macOSBackend = createSupadriveFolderBackend("/repo", "/data", { platform: "darwin" });
    const windowsBackend = createSupadriveFolderBackend("/repo", "/data", {
      platform: "win32",
      windows: { env: { USERPROFILE: "C:\\Users\\Ava" } },
    });

    expect(macOSBackend.kind).toBe("macos-helper");
    expect(macOSBackend.folderRoot).toBe(`${MACOS_SUPADRIVE_MOUNT_ROOT}/Supadrive`);
    expect(windowsBackend.kind).toBe("windows-helper");
    expect(windowsBackend.folderRoot).toBe("C:\\Users\\Ava\\Supadrive");
    expect(windowsBackend).toMatchObject({ dataRoot: "/data" });
  });

  it("starts the macOS helper at the installer-owned mount path and passes hosted grant args", async () => {
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const preparedPaths: string[] = [];
    let statusCalls = 0;
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      mkdir: async () => undefined,
      prepareMountPath: async (path) => {
        preparedPaths.push(path);
      },
      runner: async (command, args, env) => {
        calls.push({ command, args, env });
        if (args[0] === "status") {
          statusCalls += 1;
          if (statusCalls === 1) {
            return "mounted=false\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=false\n";
          }
          return "mounted=true\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=true\n";
        }
        return "";
      },
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test/", sessionToken: "session-token" })).resolves.toMatchObject({
      path: "/Volumes/Supadrive/Projects",
      state: "ready",
    });

    expect(preparedPaths).toEqual(["/Volumes/Supadrive/Projects"]);
    const startCall = calls.find((call) => call.args[0] === "start");
    expect(startCall).toEqual({
      command: "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      args: [
        "start",
        "--device-id",
        "device-a",
        "--mount",
        "/Volumes/Supadrive/Projects",
        "--data-root",
        "/data/SupadriveFolder",
        "--workspace",
        "Projects",
        "--bucket",
        "bucket-a",
        "--region",
        "us-east-1",
        "--endpoint-url",
        "https://storage.supadrive.test",
        "--control-key",
        "_supadrive/control/workspaces/workspace-a/namespace.json",
        "--priority-key",
        "_supadrive/control/workspaces/workspace-a/priority.json",
        "--write-object-prefix",
        "teams/team-a/workspaces/workspace-a/filespaces/filespace-a/",
        "--api-base-url",
        "https://api.supadrive.test",
        "--team-id",
        "team-a",
        "--workspace-id",
        "workspace-a",
        "--file-space-id",
        "filespace-a",
      ],
      env: { SUPADRIVE_SYNC_SESSION_TOKEN: "session-token" },
    });
    expect(calls.some((call) => call.args[0] === "status")).toBe(true);
  });

  it("refuses to mount a second Space whose name differs only by case", async () => {
    const makeBackend = (dataRoot: string, calls: string[][]) => {
      let mountPath = "";
      return new MacOSSupadriveFolderBackend("/repo", dataRoot, {
        helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
        mkdir: async () => undefined,
        prepareMountPath: async () => undefined,
        runner: async (_command, args) => {
          calls.push(args);
          if (args[0] === "start") mountPath = args[4];
          if (args[0] === "stop") mountPath = "";
          return mountPath
            ? `mounted=true\nmountPath=${mountPath}\nfskitEnabled=true\nsyncWatcherAlive=true\n`
            : "mounted=false\nfskitEnabled=true\n";
        },
      });
    };
    const secondCalls: string[][] = [];
    const first = makeBackend("/data/case-a", []);
    const second = makeBackend("/data/case-b", secondCalls);

    await expect(first.prepare({ ...appConfig, fileSpace: "Photos" })).resolves.toMatchObject({ state: "ready" });
    await expect(second.prepare({ ...appConfig, fileSpace: "photos" })).resolves.toMatchObject({ state: "error" });
    expect(secondCalls.some((call) => call[0] === "start")).toBe(false);

    await first.disconnect();
    await expect(second.prepare({ ...appConfig, fileSpace: "photos" })).resolves.toMatchObject({ state: "ready" });
  });

  it("passes the cache root override flag only when a location is set", async () => {
    const makeBackend = (calls: Array<string[]>) => new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      mkdir: async () => undefined,
      prepareMountPath: async () => undefined,
      runner: async (_command, args) => {
        calls.push(args);
        if (args[0] === "status") {
          return calls.filter((call) => call[0] === "status").length === 1
            ? "mounted=false\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=false\n"
            : "mounted=true\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=true\n";
        }
        return "";
      },
    });

    const withOverride: Array<string[]> = [];
    await makeBackend(withOverride).prepare(appConfig, { cacheRootOverride: "/Users/ava/SupadriveCache" });
    const startWithOverride = withOverride.find((call) => call[0] === "start")!;
    expect(startWithOverride).toContain("--cache-root");
    expect(startWithOverride[startWithOverride.indexOf("--cache-root") + 1]).toBe("/Users/ava/SupadriveCache");

    const withoutOverride: Array<string[]> = [];
    await makeBackend(withoutOverride).prepare(appConfig, {});
    expect(withoutOverride.find((call) => call[0] === "start")).not.toContain("--cache-root");
  });

  it("passes bandwidth throttle flags only when a limit is set", async () => {
    const makeBackend = (calls: Array<string[]>) => new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      mkdir: async () => undefined,
      prepareMountPath: async () => undefined,
      runner: async (_command, args) => {
        calls.push(args);
        if (args[0] === "status") {
          return calls.filter((call) => call[0] === "status").length === 1
            ? "mounted=false\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=false\n"
            : "mounted=true\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=true\n";
        }
        return "";
      },
    });

    const withLimits: Array<string[]> = [];
    await makeBackend(withLimits).prepare(appConfig, { downloadBytesPerSecond: 1_250_000, uploadBytesPerSecond: 625_000 });
    const startWithLimits = withLimits.find((call) => call[0] === "start")!;
    expect(startWithLimits[startWithLimits.indexOf("--download-bytes-per-second") + 1]).toBe("1250000");
    expect(startWithLimits[startWithLimits.indexOf("--upload-bytes-per-second") + 1]).toBe("625000");

    const withoutLimits: Array<string[]> = [];
    await makeBackend(withoutLimits).prepare(appConfig, {});
    const startWithoutLimits = withoutLimits.find((call) => call[0] === "start")!;
    expect(startWithoutLimits).not.toContain("--download-bytes-per-second");
    expect(startWithoutLimits).not.toContain("--upload-bytes-per-second");
  });

  it("reads pinned paths from status and runs unpin-all and drop-cache", async () => {
    const calls: Array<string[]> = [];
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async (_command, args) => {
        calls.push(args);
        if (args[0] === "status") {
          return "mounted=true\nmountPath=/Volumes/Supadrive/Projects\npinnedCount=2\npinnedPaths=/Shoots,/clip.mov\n";
        }
        return "";
      },
    });

    await expect(backend.pinnedPaths()).resolves.toEqual(["/Shoots", "/clip.mov"]);
    await backend.unpinAll();
    await backend.dropCache();
    expect(calls.some((call) => call[0] === "unpin-all" && call.includes("--data-root"))).toBe(true);
    expect(calls.some((call) => call[0] === "drop-cache" && call.includes("--data-root"))).toBe(true);
  });

  it("skips remount when the Space is already connected at the same path", async () => {
    const preparedPaths: string[] = [];
    const calls: string[] = [];
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      mkdir: async () => undefined,
      prepareMountPath: async (path) => {
        preparedPaths.push(path);
      },
      runner: async (_command, args) => {
        calls.push(args[0] ?? "");
        if (args[0] === "status") {
          return "mounted=true\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=true\n";
        }
        return "";
      },
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test/", sessionToken: "session-token" })).resolves.toMatchObject({
      path: "/Volumes/Supadrive/Projects",
      state: "ready",
    });

    expect(preparedPaths).toEqual([]);
    expect(calls).toEqual(["status"]);
  });

  it("disconnects only the backend state for that Space", async () => {
    const calls: string[][] = [];
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/Spaces/space-a", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async (_command, args) => {
        calls.push(args);
        return "mounted=false\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=true\nsyncWatcherAlive=false\n";
      },
    });

    await expect(backend.disconnect()).resolves.toMatchObject({
      path: "/Volumes/Supadrive/Projects",
      state: "notPrepared",
    });
    expect(calls[0]).toEqual(["stop", "--data-root", "/data/Spaces/space-a"]);
    expect(calls[1]).toEqual(["status", "--data-root", "/data/Spaces/space-a"]);
  });

  it("requires installer repair when the mountpoint service does not restore the fixed path", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];

    await expect(prepareMacOSMountPath(
      "/Volumes/Supadrive",
      async (command, args) => {
        calls.push({ command, args });
        return "";
      },
      async () => {
        throw new Error("ENOENT");
      },
    )).rejects.toThrow("mount service is unavailable");

    expect(calls.map((call) => call.command)).toEqual(["/bin/sh"]);
    expect(calls.some((call) => call.command === "/usr/bin/osascript")).toBe(false);
  });

  it("clears a dead mount without administrator approval when the path becomes writable", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];

    await prepareMacOSMountPath(
      "/Volumes/Supadrive",
      async (command, args) => {
        calls.push({ command, args });
        return "";
      },
      async () => undefined,
    );

    expect(calls.map((call) => call.command)).toEqual(["/bin/sh"]);
    expect(calls[0]?.args.join("\n")).toContain("diskutil unmount force");
    expect(calls[0]?.args.join("\n")).not.toContain('rmdir "$mount_path"');
    expect(calls.some((call) => call.command === "/usr/bin/osascript")).toBe(false);
  });

  it("prepares a Space mount beneath the installer-owned Supadrive root", async () => {
    const clearedPaths: string[] = [];
    const accessedPaths: string[] = [];
    const createdPaths: string[] = [];

    await prepareMacOSMountPath(
      "/Volumes/Supadrive/Projects",
      async (_command, args) => {
        clearedPaths.push(args.at(-1) ?? "");
        return "";
      },
      async (path) => {
        accessedPaths.push(path);
      },
      async (path) => {
        createdPaths.push(String(path));
        return undefined;
      },
    );

    expect(clearedPaths).toEqual(["/Volumes/Supadrive/Projects"]);
    expect(accessedPaths).toEqual(["/Volumes/Supadrive", "/Volumes/Supadrive/Projects"]);
    expect(createdPaths).toEqual(["/Volumes/Supadrive/Projects"]);
  });

  it("does not request administrator approval for an existing writable mountpoint", async () => {
    const calls: Array<{ command: string; args: string[] }> = [];

    await prepareMacOSMountPath(
      "/Volumes/Supadrive",
      async (command, args) => {
        calls.push({ command, args });
        return "";
      },
      async () => undefined,
    );

    expect(calls.map((call) => call.command)).toEqual(["/bin/sh"]);
    expect(calls.some((call) => call.command === "/usr/bin/osascript")).toBe(false);
  });

  it("refuses any mount path other than the installer-owned location", async () => {
    await expect(prepareMacOSMountPath("/Applications/Supadrive", async () => "", async () => undefined)).rejects.toThrow(
      "unexpected mount location",
    );
  });

  it("builds hosted storage grant args for desktop backends", () => {
    expect(hostedStorageGrantArgs(appConfig, "https://api.supadrive.test/")).toEqual([
      "--api-base-url",
      "https://api.supadrive.test",
      "--team-id",
      "team-a",
      "--workspace-id",
      "workspace-a",
      "--file-space-id",
      "filespace-a",
    ]);
  });

  it("treats missing per-Space state as disconnected when Supadrive Folder is enabled", async () => {
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async () => "stateLoaded=false\nmounted=false\nmountPath=/Volumes/Supadrive\nfskitEnabled=true\nstateError=missing runtime state\n",
    });

    await expect(backend.status()).resolves.toMatchObject({
      path: "/Volumes/Supadrive",
      state: "notPrepared",
      message: "Prepare Supadrive Folder to continue.",
    });
  });

  it("reports the macOS folder as not prepared when the watcher stopped", async () => {
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async () => "mounted=true\nmountPath=/Volumes/Projects\nfskitEnabled=true\nsyncWatcherAlive=false\n",
    });

    await expect(backend.status()).resolves.toMatchObject({
      path: "/Volumes/Projects",
      state: "notPrepared",
      message: "Prepare Supadrive Folder to continue.",
    });
  });

  it("keeps a healthy mount ready when PluginKit discovery is temporarily stale", async () => {
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async () => "mounted=true\nmountPath=/Volumes/Supadrive\nfskitEnabled=false\nsyncWatcherAlive=false\n",
    });

    await expect(backend.status()).resolves.toMatchObject({
      path: "/Volumes/Supadrive",
      state: "ready",
      message: "Supadrive Folder is ready.",
    });
  });

  it("returns needsPermission instead of throwing when FSKit approval is missing", async () => {
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      mkdir: async () => undefined,
      prepareMountPath: async () => undefined,
      runner: async (_command, args) => {
        if (args[0] === "status") {
          return "mounted=false\nmountPath=/Volumes/Supadrive/Projects\nfskitEnabled=false\n";
        }
        throw new Error("Supadrive Folder permission is off in macOS. Enable it under File System Extensions.");
      },
    });

    await expect(
      backend.prepare({
        ...appConfig,
        fileSpace: "Projects",
        deviceID: "mac-1",
        bucket: "bucket",
        region: "us-east-1",
        controlKey: "control",
        priorityKey: "priority",
      }),
    ).resolves.toMatchObject({
      path: "/Volumes/Supadrive/Projects",
      state: "needsPermission",
    });
  });

  it("lists space files from the macOS helper JSON payload", async () => {
    const backend = new MacOSSupadriveFolderBackend("/repo", "/data/SupadriveFolder", {
      helperPath: () => "/Applications/Supadrive.app/Contents/Helpers/SupadriveFolder",
      runner: async (_command, args) => {
        if (args[0] === "list-files") {
          return JSON.stringify({
            files: [
              { path: "/docs/a.txt", logicalSizeBytes: 5 },
              { path: "/docs/B.pdf", logicalSizeBytes: 20, type: "application/pdf" },
            ],
          });
        }
        return "";
      },
    });

    await expect(backend.listSpaceFiles()).resolves.toEqual({
      files: [
        {
          id: "/docs/a.txt",
          name: "a.txt",
          path: "/docs/a.txt",
          sizeBytes: 5,
        },
        {
          id: "/docs/B.pdf",
          name: "B.pdf",
          path: "/docs/B.pdf",
          sizeBytes: 20,
          contentType: "application/pdf",
        },
      ],
    });
  });

  it("lets WinFsp create the Windows mount folder and clears an empty leftover", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-mount-dir-"));
    const mkdirCalls: string[] = [];
    const rmdirCalls: string[] = [];
    const spawned: string[][] = [];
    const makeBackend = (rmdir: (path: string) => Promise<void>) => new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: (async (path: string) => { mkdirCalls.push(String(path)); return undefined; }) as never,
      rmdir: (async (path: string) => { rmdirCalls.push(String(path)); await rmdir(path); }) as never,
      spawner: async (_command, args) => {
        spawned.push(args);
        return { pid: 4242, kill: vi.fn() } as unknown as ChildProcess;
      },
      processIdentity: () => ({ executablePath: "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe", startTime: "1" }),
      stat: async () => ({ isDirectory: () => true }) as never,
    });
    const options = { apiBaseURL: "https://api.supadrive.test", sessionToken: "session-token" };

    await makeBackend(async () => undefined).prepare(appConfig, options);
    expect(mkdirCalls).toContain("C:\\Users\\Ava\\Supadrive");
    expect(mkdirCalls).not.toContain("C:\\Users\\Ava\\Supadrive\\Projects");
    expect(rmdirCalls).toEqual(["C:\\Users\\Ava\\Supadrive\\Projects"]);
    expect(spawned).toHaveLength(1);

    const notEmpty = Object.assign(new Error("not empty"), { code: "ENOTEMPTY" });
    const blocked = makeBackend(async () => { throw notEmpty; });
    await expect(blocked.prepare(appConfig, options)).resolves.toMatchObject({ state: "error", message: expect.stringContaining("already exists") });
    expect(spawned).toHaveLength(1);
  });

  it("starts the Windows helper with Supadrive manifest mount args", async () => {
    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-start-"));
    const helperIdentity: WindowsHelperProcessIdentity = {
      executablePath: "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      startTime: "133700000000000000",
    };
    const child = { pid: 4242, kill: vi.fn() } as unknown as ChildProcess;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: async () => undefined,
      spawner: async (command, args, env) => {
        calls.push({ command, args, env });
        return child;
      },
      processIdentity: () => helperIdentity,
      stat: async () => ({ isDirectory: () => true }) as never,
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test", sessionToken: "session-token" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "connecting",
    });

    expect(calls).toEqual([
      {
        command: "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
        args: [
          "mount",
          "--bucket",
          "bucket-a",
          "--region",
          "us-east-1",
          "--endpoint-url",
          "https://storage.supadrive.test",
          "--control-key",
          "_supadrive/control/workspaces/workspace-a/namespace.json",
          "--priority-key",
          "_supadrive/control/workspaces/workspace-a/priority.json",
          "--object-prefix",
          "teams/team-a/workspaces/workspace-a/filespaces/filespace-a/",
          "--device-id",
          "device-a",
          "--mount",
          "C:\\Users\\Ava\\Supadrive\\Projects",
          "--poll-interval",
          "2s",
          "--api-base-url",
          "https://api.supadrive.test",
          "--team-id",
          "team-a",
          "--workspace-id",
          "workspace-a",
          "--file-space-id",
          "filespace-a",
        ],
        env: { SUPADRIVE_SYNC_SESSION_TOKEN: "session-token" },
      },
    ]);
    expect(windowsSupadriveFolderRoot({ USERPROFILE: "C:\\Users\\Ava" })).toBe("C:\\Users\\Ava\\Supadrive");
  });

  it("rejects an unsupported Windows cache-root override before spawning", async () => {
    const spawner = vi.fn(async () => ({ pid: 4242, kill: vi.fn() } as unknown as ChildProcess));
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: async () => undefined,
      spawner,
    });

    await expect(backend.prepare(appConfig, {
      apiBaseURL: "https://api.supadrive.test",
      cacheRootOverride: "C:\\SupadriveCache",
    })).resolves.toMatchObject({
      state: "error",
      message: "Custom cache locations are not supported on Windows.",
    });
    expect(spawner).not.toHaveBeenCalled();
  });

  it("treats a leftover Windows folder as disconnected until the helper process is alive", async () => {
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot: "C:\\Users\\Ava\\AppData\\Roaming\\supadrive-desktop\\SupadriveFolder",
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: async () => undefined,
      stat: async () => ({ isDirectory: () => true }) as never,
      processAlive: () => false,
    });

    await expect(backend.status()).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive",
      state: "notPrepared",
    });
  });

  it("reports a live Windows mount only while the helper pid is running", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-"));
    const alive = new Set<number>([4242]);
    const killed: number[] = [];
    const identity: WindowsHelperProcessIdentity = {
      executablePath: "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      startTime: "133700000000000000",
    };
    const child = {
      pid: 4242,
      kill: vi.fn(() => {
        alive.delete(4242);
        killed.push(4242);
      }),
    } as unknown as ChildProcess;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: async () => undefined,
      spawner: async () => child,
      stat: async () => ({ isDirectory: () => true }) as never,
      processAlive: (pid) => alive.has(pid),
      processIdentity: (pid) => alive.has(pid) ? identity : null,
      killProcess: (pid) => {
        alive.delete(pid);
        killed.push(pid);
      },
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "connecting",
    });
    await expect(backend.status()).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "ready",
    });
    await expect(backend.disconnect()).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "notPrepared",
    });
    expect(killed).toEqual([4242]);
    await expect(backend.status()).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "notPrepared",
    });
  });

  it("persists helper identity and refuses to kill a reused or mismatched pid", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-identity-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const expected: WindowsHelperProcessIdentity = {
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    const killed: number[] = [];
    const child = {
      pid: 4242,
      kill: vi.fn(() => {
        killed.push(4242);
      }),
    } as unknown as ChildProcess;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      mkdir: async () => undefined,
      spawner: async () => child,
      stat: async () => ({ isDirectory: () => true }) as never,
      processAlive: () => true,
      processIdentity: () => expected,
      killProcess: (pid) => killed.push(pid),
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "connecting",
    });
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8"))
      .resolves.toBe(`${JSON.stringify({ pid: 4242, ...expected, mountPath: "C:\\Users\\Ava\\Supadrive\\Projects" })}\n`);

    await expect(backend.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(killed).toEqual([4242]);

    await writeFile(
      join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME),
      `${JSON.stringify({ pid: 4242, ...expected, startTime: "133700000000000001" })}\n`,
    );
    await expect(backend.status()).resolves.toMatchObject({ state: "notPrepared" });
    await expect(backend.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(killed).toEqual([4242]);

    await writeFile(
      join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME),
      `${JSON.stringify({ pid: 4242, ...expected })}\n`,
    );
    const mismatched = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      processAlive: () => true,
      processIdentity: () => ({ ...expected, executablePath: "C:\\Windows\\System32\\notepad.exe" }),
      killProcess: (pid) => killed.push(pid),
    });
    await expect(mismatched.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(killed).toEqual([4242]);

    await writeFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "4242\n");
    await expect(mismatched.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(killed).toEqual([4242]);
  });

  it("waits briefly for helper process identity after spawning", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-identity-retry-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const identity: WindowsHelperProcessIdentity = {
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    const child = { pid: 4242, kill: vi.fn() } as unknown as ChildProcess;
    let inspections = 0;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      mkdir: async () => undefined,
      spawner: async () => child,
      processAlive: () => true,
      processIdentity: () => {
        inspections += 1;
        return inspections < 3 ? null : identity;
      },
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "connecting",
    });
    expect(inspections).toBeGreaterThanOrEqual(3);
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8"))
      .resolves.toContain('"pid":4242');
  });

  it("does not stop a helper while its identity is still being verified", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-identity-pending-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const identity: WindowsHelperProcessIdentity = {
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    const child = { pid: 4242, kill: vi.fn() } as unknown as ChildProcess;
    let resolveIdentity!: (value: WindowsHelperProcessIdentity) => void;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      spawner: async () => child,
      processIdentity: () => new Promise((resolve) => {
        resolveIdentity = resolve;
      }),
    });

    const preparing = backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" });
    await vi.waitFor(() => expect(resolveIdentity).toBeTypeOf("function"));
    await expect(backend.status()).resolves.toMatchObject({ state: "notPrepared" });
    expect(child.kill).not.toHaveBeenCalled();

    resolveIdentity(identity);
    await expect(preparing).resolves.toMatchObject({ state: "connecting" });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("preserves the pid file when Windows process identity is unknown", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-identity-unknown-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const record = {
      pid: 4242,
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    await writeFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), `${JSON.stringify(record)}\n`);
    const killed = vi.fn();
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      processAlive: () => true,
      processIdentity: () => null,
      killProcess: killed,
    });

    await expect(backend.status()).resolves.toMatchObject({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });
    await expect(backend.disconnect()).rejects.toThrow("could not verify its folder component identity");
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8")).resolves.toBe(`${JSON.stringify(record)}\n`);
    expect(killed).not.toHaveBeenCalled();
  });

  it("preserves malformed or unreadable pid files as unknown", async () => {
    const malformedRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-pid-malformed-"));
    const pidFile = join(malformedRoot, WINDOWS_HELPER_PID_FILE_NAME);
    await writeFile(pidFile, "not-json\n");
    const malformed = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot: malformedRoot,
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
    });

    await expect(malformed.status()).resolves.toMatchObject({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });
    await expect(malformed.disconnect()).rejects.toThrow("could not verify its folder component identity");
    await expect(readFile(pidFile, "utf8")).resolves.toBe("not-json\n");

    const unreadableRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-pid-unreadable-"));
    const unreadablePidFile = join(unreadableRoot, WINDOWS_HELPER_PID_FILE_NAME);
    await mkdir(unreadablePidFile);
    const unreadable = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot: unreadableRoot,
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
    });

    await expect(unreadable.status()).resolves.toMatchObject({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });
    await expect(unreadable.disconnect()).rejects.toThrow("could not verify its folder component identity");
    await expect(readFile(unreadablePidFile, "utf8")).rejects.toThrow();
  });

  it("keeps the pid file when stopping a verified helper fails", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-kill-failure-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const record = {
      pid: 4242,
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    await writeFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), `${JSON.stringify(record)}\n`);
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      processAlive: () => true,
      processIdentity: () => record,
      killProcess: () => {
        throw new Error("access denied while stopping helper");
      },
    });

    await expect(backend.disconnect()).rejects.toThrow("access denied while stopping helper");
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8"))
      .resolves.toBe(`${JSON.stringify(record)}\n`);
  });

  it("adopts a legacy numeric pid only after verifying its executable", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-legacy-pid-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const identity: WindowsHelperProcessIdentity = {
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    await writeFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "4242\n");
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      processAlive: () => true,
      processIdentity: () => identity,
      stat: async () => ({ isDirectory: () => true }) as never,
    });

    await expect(backend.status()).resolves.toMatchObject({ state: "ready" });
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8"))
      .resolves.toBe(`${JSON.stringify({ pid: 4242, ...identity })}\n`);
  });

  it("kills a spawned helper when its identity cannot be verified", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-spawn-cleanup-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const child = {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => {
        (child as unknown as { exitCode: number | null }).exitCode = 0;
        return true;
      }),
    } as unknown as ChildProcess;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      spawner: async () => child,
      processAlive: () => true,
      processIdentity: () => null,
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });
    expect(child.kill).toHaveBeenCalledOnce();
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8")).rejects.toThrow();
  });

  it("kills a spawned helper when persisting its identity fails", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-pid-write-failure-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    const child = {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => {
        (child as unknown as { exitCode: number | null }).exitCode = 0;
        return true;
      }),
    } as unknown as ChildProcess;
    const identity: WindowsHelperProcessIdentity = {
      executablePath: helperPath,
      startTime: "133700000000000000",
    };
    let mkdirCalls = 0;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      mkdir: async () => {
        mkdirCalls += 1;
        if (mkdirCalls === 3) {
          throw new Error("cannot persist pid");
        }
      },
      spawner: async () => child,
      processAlive: () => true,
      processIdentity: () => identity,
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      state: "error",
      message: "Supadrive for Windows could not start its folder component.",
    });
    expect(child.kill).toHaveBeenCalledOnce();
    await expect(readFile(join(dataRoot, WINDOWS_HELPER_PID_FILE_NAME), "utf8")).rejects.toThrow();
  });

  it("blocks respawn and retries an owned helper when kill returns false", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-kill-false-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    let allowStop = false;
    const child = {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => {
        if (!allowStop) {
          return false;
        }
        (child as unknown as { exitCode: number | null }).exitCode = 0;
        return true;
      }),
    } as unknown as ChildProcess;
    const spawner = vi.fn(async () => child);
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      spawner,
      processAlive: () => true,
      processIdentity: () => ({ executablePath: "C:\\Windows\\System32\\notepad.exe", startTime: "1" }),
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      state: "error",
      message: WINDOWS_HELPER_CLEANUP_ERROR,
    });
    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      state: "error",
      message: WINDOWS_HELPER_CLEANUP_ERROR,
    });
    expect(spawner).toHaveBeenCalledOnce();

    allowStop = true;
    await expect(backend.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(child.kill).toHaveBeenCalledTimes(3);
  });

  it("retains an owned helper when kill throws until disconnect can stop it", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "supadrive-windows-folder-kill-throw-"));
    const helperPath = "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe";
    let allowStop = false;
    const child = {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: vi.fn(() => {
        if (!allowStop) {
          throw new Error("access denied while stopping helper");
        }
        (child as unknown as { exitCode: number | null }).exitCode = 0;
        return true;
      }),
    } as unknown as ChildProcess;
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      mkdir: mkdirSkippingWindowsPaths,
      env: { USERPROFILE: "C:\\Users\\Ava" },
      dataRoot,
      helperPath: () => helperPath,
      spawner: async () => child,
      processAlive: () => true,
      processIdentity: () => ({ executablePath: "C:\\Windows\\System32\\notepad.exe", startTime: "1" }),
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      state: "error",
      message: WINDOWS_HELPER_CLEANUP_ERROR,
    });
    await expect(backend.status()).resolves.toMatchObject({
      state: "error",
      message: WINDOWS_HELPER_CLEANUP_ERROR,
    });
    await expect(backend.disconnect()).rejects.toThrow(WINDOWS_HELPER_CLEANUP_ERROR);

    allowStop = true;
    await expect(backend.disconnect()).resolves.toMatchObject({ state: "notPrepared" });
    expect(child.kill).toHaveBeenCalledTimes(4);
  });

  it("gives each Windows Space a valid folder of its own", () => {
    expect(windowsSpaceMountPath("C:\\Users\\Ava\\Supadrive", { fileSpace: "Q3: Plans?" })).toBe("C:\\Users\\Ava\\Supadrive\\Q3- Plans-");
    expect(windowsSpaceMountPath("C:\\Users\\Ava\\Supadrive", { fileSpace: "Notes. " })).toBe("C:\\Users\\Ava\\Supadrive\\Notes");
    expect(windowsSpaceMountPath("C:\\Users\\Ava\\Supadrive", { fileSpace: "CON" })).toBe("C:\\Users\\Ava\\Supadrive\\_CON");
    expect(windowsSpaceMountPath("C:\\Users\\Ava\\Supadrive", { fileSpace: "..." })).toBe("C:\\Users\\Ava\\Supadrive\\Supadrive");
  });

  it("shows a product error when the Windows helper cannot start", async () => {
    const backend = new WindowsSupadriveFolderBackend("/repo", {
      env: { USERPROFILE: "C:\\Users\\Ava" },
      helperPath: () => "C:\\Program Files\\Supadrive\\SupadriveWinFsp.exe",
      mkdir: async () => undefined,
      spawner: async () => {
        throw new Error("cannot find winfsp");
      },
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive\\Projects",
      state: "error",
      message: "Supadrive for Windows could not start its folder component.",
    });
  });

  it("keeps the Windows local simulator as an explicit fallback", async () => {
    const mkdirCalls: string[] = [];
    const folderRoot = windowsSimulatorFolderRoot({ USERPROFILE: "C:\\Users\\Ava" });
    const backend = new WindowsLocalFolderSimulatorBackend({
      env: { USERPROFILE: "C:\\Users\\Ava" },
      mkdir: async (path) => {
        mkdirCalls.push(String(path));
        return undefined;
      },
      stat: async () => ({ isDirectory: () => true }) as never,
    });

    await expect(backend.prepare(appConfig, { apiBaseURL: "https://api.supadrive.test" })).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive",
      state: "ready",
    });
    await expect(backend.status()).resolves.toMatchObject({
      path: "C:\\Users\\Ava\\Supadrive",
      state: "ready",
    });
    await expect(backend.uploadStatus()).resolves.toEqual({ pendingCount: 0, files: [] });

    expect(folderRoot).toBe("C:\\Users\\Ava\\Supadrive");
    expect(mkdirCalls).toEqual(["C:\\Users\\Ava\\Supadrive"]);
    expect(WINDOWS_LOCAL_FOLDER_SIMULATOR_NOTE).toContain("fallback-only");
  });
});
