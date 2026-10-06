import { describe, expect, it } from "vitest";

import { spaceEntriesFromRemoteItems } from "./space-directory-items";

describe("spaceEntriesFromRemoteItems", () => {
  const items = [
    { id: "folder-docs", parentItemID: null, kind: "folder" as const, name: "Docs" },
    { id: "file-readme", parentItemID: "folder-docs", kind: "file" as const, name: "readme.txt" },
    { id: "file-clip", parentItemID: null, kind: "file" as const, name: "clip.mp4" },
  ];

  it("lists the root from the account items snapshot", () => {
    expect(spaceEntriesFromRemoteItems(items, "/")).toEqual([
      { id: "/Docs", name: "Docs", path: "/Docs", kind: "directory", sizeBytes: 0 },
      { id: "/clip.mp4", name: "clip.mp4", path: "/clip.mp4", kind: "file", sizeBytes: 0 },
    ]);
  });

  it("lists a nested folder from the account items snapshot", () => {
    expect(spaceEntriesFromRemoteItems(items, "/Docs")).toEqual([
      { id: "/Docs/readme.txt", name: "readme.txt", path: "/Docs/readme.txt", kind: "file", sizeBytes: 0 },
    ]);
  });
});
