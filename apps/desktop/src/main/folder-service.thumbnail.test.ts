import { createHash } from "node:crypto";
import { mkdtemp, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupadriveFolderBackend } from "./folder-backend";

const electron = vi.hoisted(() => ({
  createThumbnailFromPath: vi.fn(),
}));

vi.mock("electron", () => ({
  dialog: {},
  nativeImage: {
    createThumbnailFromPath: electron.createThumbnailFromPath,
  },
  shell: {},
}));

import { cleanupThumbnailCache, FolderService } from "./folder-service";

beforeEach(() => {
  electron.createThumbnailFromPath.mockReset();
});

describe("FolderService.getSpaceThumbnail", () => {
  it("returns the proportioned PNG representation instead of the square data URL representation", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-"));
    const cacheDirectory = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-cache-test-"));
    const filePath = join(root, "preview.pdf");
    await writeFile(filePath, "preview");
    const toDataURL = vi.fn(() => "data:image/png;base64,c3F1YXJl");
    const toPNG = vi.fn(() => Buffer.from("proportioned"));
    electron.createThumbnailFromPath.mockResolvedValueOnce({
      isEmpty: () => false,
      toDataURL,
      toPNG,
    });
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: root,
      prepare: vi.fn(),
      status: vi.fn(async () => ({ path: root, state: "ready" as const, message: "" })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };

    const service = new FolderService(root, root, { backend, thumbnailCacheDirectory: cacheDirectory });

    await expect(service.getSpaceThumbnail("/preview.pdf")).resolves.toBe(
      `data:image/png;base64,${Buffer.from("proportioned").toString("base64")}`,
    );
    expect(toPNG).toHaveBeenCalledOnce();
    expect(toDataURL).not.toHaveBeenCalled();
    expect(electron.createThumbnailFromPath.mock.calls[0]?.[0]).toContain(cacheDirectory);
    expect(electron.createThumbnailFromPath.mock.calls[0]?.[0]).not.toBe(filePath);
  });

  it("waits for QuickLook instead of aborting a slow thumbnail", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-wait-"));
    const cacheDirectory = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-cache-wait-test-"));
    const filePath = join(root, "preview.pdf");
    await writeFile(filePath, "preview");
    electron.createThumbnailFromPath.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              isEmpty: () => false,
              toDataURL: () => "data:image/png;base64,c3F1YXJl",
              toPNG: () => Buffer.from("late"),
            });
          }, 2500);
        }),
    );
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: root,
      prepare: vi.fn(),
      status: vi.fn(async () => ({ path: root, state: "ready" as const, message: "" })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };

    const service = new FolderService(root, root, { backend, thumbnailCacheDirectory: cacheDirectory });

    await expect(service.getSpaceThumbnail("/preview.pdf")).resolves.toBe(
      `data:image/png;base64,${Buffer.from("late").toString("base64")}`,
    );
  });

  it("removes stale copies and bounds the thumbnail cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-cache-"));
    const stalePath = join(directory, "stale.png");
    await writeFile(stalePath, "stale");
    const staleDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(stalePath, staleDate, staleDate);
    await Promise.all(
      Array.from({ length: 65 }, (_, index) => writeFile(join(directory, `thumbnail-${index}.png`), "thumbnail")),
    );

    await cleanupThumbnailCache(directory);

    await expect(stat(stalePath)).rejects.toThrow();
    expect((await readdir(directory)).length).toBeLessThanOrEqual(64);
  });

  it("does not evict a copied file while QuickLook is still reading it", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-in-flight-"));
    const cacheDirectory = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-cache-in-flight-test-"));
    const filePath = join(root, "preview.pdf");
    await writeFile(filePath, "preview");
    let releaseThumbnail: (() => void) | undefined;
    electron.createThumbnailFromPath.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseThumbnail = () => resolve({
          isEmpty: () => false,
          toDataURL: () => "data:image/png;base64,c3F1YXJl",
          toPNG: () => Buffer.from("late"),
        });
      }),
    );
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: root,
      prepare: vi.fn(),
      status: vi.fn(async () => ({ path: root, state: "ready" as const, message: "" })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend, thumbnailCacheDirectory: cacheDirectory });

    const thumbnail = service.getSpaceThumbnail("/preview.pdf");
    await vi.waitFor(() => expect(electron.createThumbnailFromPath).toHaveBeenCalled());
    const localPath = electron.createThumbnailFromPath.mock.calls.at(-1)?.[0] as string;
    await Promise.all(
      Array.from({ length: 70 }, (_, index) => writeFile(join(dirname(localPath), `filler-${index}.png`), "filler")),
    );
    await cleanupThumbnailCache(dirname(localPath));
    await expect(stat(localPath)).resolves.toMatchObject({ isFile: expect.any(Function) });

    releaseThumbnail?.();
    await expect(thumbnail).resolves.toBe(`data:image/png;base64,${Buffer.from("late").toString("base64")}`);
  });

  // 65 serialized cache scans run thousands of stats; Windows CI disks are far slower than macOS.
  it("does not pin queued cache paths while reserving space for the active copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-burst-"));
    const cacheDirectory = await mkdtemp(join(tmpdir(), "supadrive-thumbnail-cache-burst-test-"));
    const sourcePaths: string[] = [];
    for (let index = 0; index < 65; index += 1) {
      const sourcePath = join(root, `preview-${index}.dat`);
      await writeFile(sourcePath, "x");
      const info = await stat(sourcePath);
      const digest = createHash("sha1").update(`${sourcePath}:${info.size}:${info.mtimeMs}`).digest("hex").slice(0, 16);
      await writeFile(join(cacheDirectory, `${digest}.dat`), "x");
      sourcePaths.push(sourcePath);
    }
    electron.createThumbnailFromPath.mockResolvedValue({
      isEmpty: () => false,
      toPNG: () => Buffer.from("thumbnail"),
    });
    const backend: SupadriveFolderBackend = {
      kind: "macos-helper",
      folderRoot: root,
      prepare: vi.fn(),
      status: vi.fn(async () => ({ path: root, state: "ready" as const, message: "" })),
      uploadStatus: vi.fn(),
      listSpaceFiles: vi.fn(),
    };
    const service = new FolderService(root, root, { backend, thumbnailCacheDirectory: cacheDirectory });

    const thumbnails = await Promise.all(sourcePaths.map((sourcePath) => service.getSpaceThumbnail(`/${sourcePath.slice(root.length + 1)}`)));

    expect(thumbnails.every((thumbnail) => thumbnail !== null)).toBe(true);
    expect(electron.createThumbnailFromPath).toHaveBeenCalledTimes(65);
  }, 30_000);
});
