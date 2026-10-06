import { chmod, mkdir, mkdtemp, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { SupadriveFolderBackend } from "./folder-backend";
import { FolderService, isLaunchable } from "./folder-service";

describe("isLaunchable", () => {
  it("flags apps, scripts, and executable files but not documents", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-launchable-"));
    await writeFile(join(root, "report.pdf"), "pdf");
    await writeFile(join(root, "tool"), "#!/bin/sh");
    await chmod(join(root, "tool"), 0o755);

    await expect(isLaunchable(join(root, "report.pdf"))).resolves.toBe(false);
    await expect(isLaunchable(join(root, "tool"))).resolves.toBe(process.platform !== "win32");
    await expect(isLaunchable(join(root, "Invoice.COMMAND"))).resolves.toBe(true);
    await expect(isLaunchable(join(root, "Setup.app"))).resolves.toBe(true);
  });
});

describe("FolderService.importFiles", () => {
  it("copies absolute files into the ready mount and skips folders or relative paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-import-"));
    const sourceFile = join(root, "notes.txt");
    const sourceDir = join(root, "folder");
    const mountRoot = join(root, "mount");
    await writeFile(sourceFile, "hello");
    await mkdir(sourceDir);
    await mkdir(mountRoot);

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };

    const service = new FolderService(root, root, { backend });
    await expect(service.importFiles([sourceFile, sourceDir, "relative.txt", ""])).resolves.toEqual(["notes.txt"]);
  });

  it("refuses imports when the Space is not connected", async () => {
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: "/Volumes/Supadrive",
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: "/Volumes/Supadrive",
        state: "notPrepared" as const,
        message: "Not connected",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService("/repo", "/data", { backend });
    const source = join(await mkdtemp(join(tmpdir(), "supadrive-import-idle-")), "a.txt");
    await writeFile(source, "a");
    await expect(service.importFiles([source])).rejects.toThrow(/Not connected|Connect this Space/);
  });

  it("skips files already in the mount", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-import-inside-"));
    const sourceFile = join(root, "notes.txt");
    const mountRoot = join(root, "mount");
    await writeFile(sourceFile, "hello");
    await mkdir(mountRoot);
    await writeFile(join(mountRoot, "inside.txt"), "in");

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };

    const service = new FolderService(root, root, { backend });
    await expect(service.importFiles([join(mountRoot, "inside.txt"), sourceFile])).resolves.toEqual(["notes.txt"]);
  });

  it("skips symlinks", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "supadrive-import-link-"));
    const sourceFile = join(root, "notes.txt");
    const link = join(root, "notes-link.txt");
    const mountRoot = join(root, "mount");
    await writeFile(sourceFile, "hello");
    await mkdir(mountRoot);
    await symlink(sourceFile, link);

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };

    const service = new FolderService(root, root, { backend });
    await expect(service.importFiles([link])).resolves.toEqual([]);
  });
});

describe("resolveMountedSpaceFilePath", () => {
  it("joins space-relative paths under the mount root", async () => {
    const { resolveMountedSpaceFilePath } = await import("./folder-service");
    const mountRoot = await mkdtemp(join(tmpdir(), "supadrive-mount-"));
    expect(resolveMountedSpaceFilePath(mountRoot, "/notes/readme.txt")).toBe(
      resolve(join(mountRoot, "notes", "readme.txt")),
    );
  });

  it("rejects path traversal", async () => {
    const { resolveMountedSpaceFilePath } = await import("./folder-service");
    const mountRoot = await mkdtemp(join(tmpdir(), "supadrive-mount-"));
    expect(() => resolveMountedSpaceFilePath(mountRoot, "/../etc/passwd")).toThrow(/Invalid file path/);
  });
});

describe("FolderService space directory", () => {
  it("lists folders and files in the current directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-dir-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);
    await mkdir(join(mountRoot, "Docs"));
    await writeFile(join(mountRoot, "readme.txt"), "hi");
    await writeFile(join(mountRoot, ".DS_Store"), "");

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.listSpaceDirectory("/")).resolves.toEqual({
      path: "/",
      entries: [
        { id: "/Docs", name: "Docs", path: "/Docs", kind: "directory", sizeBytes: 0 },
        { id: "/readme.txt", name: "readme.txt", path: "/readme.txt", kind: "file", sizeBytes: 2 },
      ],
    });
  });

  it("uses the synchronized namespace when the mounted directory cannot be read", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-dir-fallback-"));
    const mountRoot = join(root, "missing-mount");

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(async () => ({
        files: [{ id: "/Docs/readme.txt", name: "readme.txt", path: "/Docs/readme.txt", sizeBytes: 2 }],
      })),
    };

    const service = new FolderService(root, root, { backend });
    await expect(service.listSpaceDirectory("/")).resolves.toMatchObject({
      path: "/",
      entries: [{ id: "/Docs", name: "Docs", path: "/Docs", kind: "directory", sizeBytes: 0 }],
    });
    await expect(service.listSpaceDirectory("/Docs")).resolves.toMatchObject({
      path: "/Docs",
      entries: [{ id: "/Docs/readme.txt", name: "readme.txt", path: "/Docs/readme.txt", kind: "file", sizeBytes: 2 }],
    });
  });

  it("does not resurrect deleted files from the namespace snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-delete-ns-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);
    await writeFile(join(mountRoot, "notes.txt"), "hello");
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(async () => {
        try {
          await stat(join(mountRoot, "notes.txt"));
          return { files: [{ id: "/notes.txt", name: "notes.txt", path: "/notes.txt", sizeBytes: 5 }] };
        } catch {
          return { files: [] };
        }
      }),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.deleteSpaceItem("/notes.txt")).resolves.toEqual({
      path: "/",
      entries: [],
    });
    await expect(service.listSpaceDirectory("/")).resolves.toEqual({
      path: "/",
      entries: [],
    });
  });

  it("lets the live mount win over a stale namespace snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-dir-union-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);
    await writeFile(join(mountRoot, "clip.mp4"), "local");
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(async () => ({
        files: [{ id: "/clip.mp4", name: "clip.mp4", path: "/clip.mp4", sizeBytes: 999 }],
      })),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.listSpaceDirectory("/")).resolves.toMatchObject({
      path: "/",
      entries: [{ id: "/clip.mp4", name: "clip.mp4", path: "/clip.mp4", kind: "file", sizeBytes: 5 }],
    });
  });

  it("still lists published files when the mount directory is empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-dir-ns-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(async () => ({
        files: [{ id: "/clip.mp4", name: "clip.mp4", path: "/clip.mp4", sizeBytes: 150 }],
      })),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.listSpaceDirectory("/")).resolves.toMatchObject({
      path: "/",
      entries: [{ id: "/clip.mp4", name: "clip.mp4", path: "/clip.mp4", kind: "file", sizeBytes: 150 }],
    });
  });

  it("creates a folder under the current path", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-mkdir-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);

    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.createSpaceFolder("/Projects")).resolves.toMatchObject({
      path: "/",
      entries: [{ name: "Projects", kind: "directory" }],
    });
    await expect(service.createSpaceFolder("/Projects")).rejects.toThrow("A folder with that name already exists.");
    await expect(service.createSpaceFolder("/Missing/Child")).rejects.toThrow("Parent folder is missing.");

    await writeFile(join(mountRoot, "not-a-folder"), "file");
    await expect(service.createSpaceFolder("/not-a-folder/Child")).rejects.toThrow("Parent folder is missing.");
  });

  it("deletes a file from the ready mount", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-delete-"));
    const mountRoot = join(root, "mount");
    await mkdir(mountRoot);
    await writeFile(join(mountRoot, "notes.txt"), "hello");
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend });
    await expect(service.deleteSpaceItem("/notes.txt")).resolves.toMatchObject({
      path: "/",
      entries: [],
    });
  });

  it("refuses to delete through an intermediate symlink", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "supadrive-delete-link-"));
    const mountRoot = join(root, "mount");
    const outside = join(root, "outside");
    await mkdir(mountRoot);
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "keep");
    await symlink(outside, join(mountRoot, "linked"));
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: mountRoot,
      prepare: vi.fn(),
      status: vi.fn(async () => ({
        path: mountRoot,
        state: "ready" as const,
        message: "",
      })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend });

    await expect(service.deleteSpaceItem("/linked/secret.txt")).rejects.toThrow(/outside the mounted Space/);
    await expect(stat(join(outside, "secret.txt"))).resolves.toMatchObject({ isFile: expect.any(Function) });
  });
});
