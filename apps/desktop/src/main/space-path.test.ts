import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  assertRealPathInsideRoot,
  isPathInsideRoot,
  joinSpacePath,
  normalizeSpacePath,
  parentSpacePath,
  resolveMountedSpacePath,
  shouldHideSpaceEntry,
} from "./space-path";

describe("space-path", () => {
  it("normalizes rooted space paths", () => {
    expect(normalizeSpacePath("/")).toBe("/");
    expect(normalizeSpacePath("docs/clips")).toBe("/docs/clips");
    expect(normalizeSpacePath("/docs//clips/")).toBe("/docs/clips");
  });

  it("rejects traversal segments", () => {
    expect(() => normalizeSpacePath("/../etc/passwd")).toThrow(/Invalid file path/);
    expect(() => normalizeSpacePath("/docs/./secret")).toThrow(/Invalid file path/);
  });

  it("resolves paths under the mount root", () => {
    const mountRoot = "/Volumes/Supadrive";
    expect(resolveMountedSpacePath(mountRoot, "/")).toBe(resolve(mountRoot));
    expect(resolveMountedSpacePath(mountRoot, "/docs/a.txt")).toBe(resolve(mountRoot, "docs", "a.txt"));
  });

  it("joins child names into space paths", () => {
    expect(joinSpacePath("/", "Docs")).toBe("/Docs");
    expect(joinSpacePath("/Docs", "Clips")).toBe("/Docs/Clips");
    expect(() => joinSpacePath("/", "../x")).toThrow(/Invalid folder name/);
  });

  it("returns the parent of a space path", () => {
    expect(parentSpacePath("/")).toBe("/");
    expect(parentSpacePath("/notes.txt")).toBe("/");
    expect(parentSpacePath("/Docs/Clips/a.mov")).toBe("/Docs/Clips");
  });

  it("detects paths inside a mount root", () => {
    const mountRoot = "/Volumes/Supadrive/Space";
    expect(isPathInsideRoot(mountRoot, mountRoot)).toBe(true);
    expect(isPathInsideRoot(`${mountRoot}/notes.txt`, mountRoot)).toBe(true);
    expect(isPathInsideRoot("/tmp/notes.txt", mountRoot)).toBe(false);
  });

  it("rejects paths that escape the mount root through a symlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "supadrive-space-path-"));
    const mountRoot = join(root, "mount");
    const outside = join(root, "outside");
    await Promise.all([mkdir(mountRoot), mkdir(outside)]);
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(mountRoot, "linked"));

    await expect(assertRealPathInsideRoot(join(mountRoot, "linked", "secret.txt"), mountRoot))
      .rejects.toThrow(/outside the mounted Space/);
  });

  it("hides Finder metadata entries", () => {
    expect(shouldHideSpaceEntry(".DS_Store")).toBe(true);
    expect(shouldHideSpaceEntry("._clip.mov")).toBe(true);
    expect(shouldHideSpaceEntry("clip.mov")).toBe(false);
  });
});
