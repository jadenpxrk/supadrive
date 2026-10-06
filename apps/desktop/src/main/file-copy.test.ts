import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { copyFilesToSupadriveFolder, destinationPathFor, nodeFileCopyDeps, type SupadriveFileCopyDeps } from "./file-copy";

describe("copyFilesToSupadriveFolder", () => {
  it("generates stable destination names", () => {
    expect(destinationPathFor("/tmp/clip.mov", "/Volumes/Supadrive", 1)).toBe("/Volumes/Supadrive/clip.mov");
    expect(destinationPathFor("/tmp/clip.mov", "/Volumes/Supadrive", 2)).toBe("/Volumes/Supadrive/clip 2.mov");
    expect(destinationPathFor("/tmp/README", "/Volumes/Supadrive", 3)).toBe("/Volumes/Supadrive/README 3");
  });

  it("skips existing destination names", async () => {
    const copied: string[] = [];
    const deps: SupadriveFileCopyDeps = {
      exists: async (path) => path.endsWith("/clip.mov") || path.endsWith("/clip 2.mov"),
      copyExclusive: async (_source, destination) => {
        copied.push(destination);
      },
    };

    await expect(copyFilesToSupadriveFolder(["/tmp/clip.mov"], "/Volumes/Supadrive", deps)).resolves.toEqual(["clip 3.mov"]);
    expect(copied).toEqual(["/Volumes/Supadrive/clip 3.mov"]);
  });

  it("retries when an exclusive copy races with another writer", async () => {
    const attempted: string[] = [];
    const deps: SupadriveFileCopyDeps = {
      exists: async () => false,
      copyExclusive: async (_source, destination) => {
        attempted.push(destination);
        if (attempted.length === 1) {
          const error = new Error("exists") as Error & { code: string };
          error.code = "EEXIST";
          throw error;
        }
      },
    };

    await expect(copyFilesToSupadriveFolder(["/tmp/clip.mov"], "/Volumes/Supadrive", deps)).resolves.toEqual(["clip 2.mov"]);
    expect(attempted).toEqual(["/Volumes/Supadrive/clip.mov", "/Volumes/Supadrive/clip 2.mov"]);
  });

  it("keeps an existing destination when the exclusive create loses a race", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-copy-"));
    try {
      await writeFile(join(root, "source.txt"), "new");
      await writeFile(join(root, "clip.txt"), "existing");
      await expect(nodeFileCopyDeps.copyExclusive(join(root, "source.txt"), join(root, "clip.txt"))).rejects.toMatchObject({ code: "EEXIST" });
      await expect(readFile(join(root, "clip.txt"), "utf8")).resolves.toBe("existing");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
