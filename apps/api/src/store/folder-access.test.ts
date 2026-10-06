import { describe, expect, it } from "vitest";

import {
  canConnectToFileSpace,
  effectiveItemAccess,
  itemAncestorChain,
  visibleSnapshotItems,
} from "./folder-access.js";
import type { StoredFileSpaceGrant } from "./account-store.js";

const spaceGrant = (access: "read" | "write"): StoredFileSpaceGrant => ({
  fileSpaceID: "space", teamID: "team", userID: "user", access, createdAt: "",
});

const parents = new Map<string, string | null>([
  ["root-folder", null],
  ["shoots", null],
  ["clip", "shoots"],
  ["nested", "clip"],
]);

describe("itemAncestorChain", () => {
  it("walks item to root and stops on cycles", () => {
    expect(itemAncestorChain("nested", parents)).toEqual(["nested", "clip", "shoots"]);
    expect(itemAncestorChain(null, parents)).toEqual([]);
    const cyclic = new Map<string, string | null>([["a", "b"], ["b", "a"]]);
    expect(itemAncestorChain("a", cyclic)).toEqual(["a", "b"]);
  });
});

describe("effectiveItemAccess", () => {
  it("always grants owners write", () => {
    expect(effectiveItemAccess("owner", undefined, ["clip", "shoots"], new Map())).toBe("write");
  });

  it("prefers the nearest folder grant over the Space grant", () => {
    const grants = new Map<string, "read" | "write">([["shoots", "write"]]);
    expect(effectiveItemAccess("member", undefined, ["clip", "shoots"], grants)).toBe("write");
    expect(effectiveItemAccess("member", spaceGrant("write"), ["clip", "shoots"], new Map([["shoots", "read"]]))).toBe("read");
    const nearest = new Map<string, "read" | "write">([["shoots", "read"], ["clip", "write"]]);
    expect(effectiveItemAccess("member", undefined, ["nested", "clip", "shoots"], nearest)).toBe("write");
  });

  it("falls back to the Space grant, then none", () => {
    expect(effectiveItemAccess("member", spaceGrant("read"), ["clip"], new Map())).toBe("read");
    expect(effectiveItemAccess("member", undefined, ["clip"], new Map())).toBe("none");
  });
});

describe("canConnectToFileSpace", () => {
  it("lets a folder grant satisfy read connect but never Space-level write", () => {
    expect(canConnectToFileSpace("member", undefined, true, "read")).toBe(true);
    expect(canConnectToFileSpace("member", undefined, true, "write")).toBe(false);
    expect(canConnectToFileSpace("member", undefined, false, "read")).toBe(false);
    expect(canConnectToFileSpace("member", spaceGrant("write"), false, "write")).toBe(true);
    expect(canConnectToFileSpace("owner", undefined, false, "write")).toBe(true);
  });
});

describe("visibleSnapshotItems", () => {
  const items = [
    { id: "shoots", parentItemID: null },
    { id: "clip", parentItemID: "shoots" },
    { id: "private", parentItemID: null },
  ];

  it("keeps readable subtrees and ancestor shells only", () => {
    const grants = new Map<string, "read" | "write">([["clip", "read"]]);
    const visible = visibleSnapshotItems(items, (chain) =>
      effectiveItemAccess("member", undefined, chain, grants) !== "none");
    expect(visible.map((item) => item.id).sort()).toEqual(["clip", "shoots"]);
  });

  it("returns everything when the Space grant reads", () => {
    const visible = visibleSnapshotItems(items, (chain) =>
      effectiveItemAccess("member", spaceGrant("read"), chain, new Map()) !== "none");
    expect(visible).toHaveLength(3);
  });
});
