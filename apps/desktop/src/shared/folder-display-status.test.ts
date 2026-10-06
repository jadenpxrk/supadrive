import { describe, expect, it } from "vitest";

import {
  connectFeedbackForFilespace,
  folderStatusForFilespace,
  isFileSystemExtensionMessage,
  needsFileSystemExtensionAccess,
} from "./folder-display-status";
import type { SupadriveFolderStatus } from "./product-types";

const failed: SupadriveFolderStatus = {
  path: "/Volumes/OldSpace",
  state: "error",
  message: "Could not connect to storage.",
};

describe("folderStatusForFilespace", () => {
  it("keeps the failed Space's error while that Space is selected", () => {
    expect(folderStatusForFilespace({
      status: failed,
      filespaceID: "space-s3",
      connectedFilespaceIDs: [],
      activePrepareFilespaceID: "space-s3",
    })).toEqual(failed);
  });

  it("hides another Space's connect error after switching", () => {
    expect(folderStatusForFilespace({
      status: failed,
      filespaceID: "space-r2",
      connectedFilespaceIDs: [],
      activePrepareFilespaceID: "space-s3",
    })).toEqual({
      path: "",
      state: "notPrepared",
      message: "Supadrive Folder is not connected yet.",
    });
  });
});

describe("needsFileSystemExtensionAccess", () => {
  it("treats needsPermission as a File System Extensions prompt", () => {
    expect(needsFileSystemExtensionAccess({
      path: "/Volumes/Supadrive",
      state: "needsPermission",
      message: "Enable Supadrive Folder in macOS to continue.",
    })).toBe(true);
  });

  it("ignores unrelated connect errors", () => {
    expect(isFileSystemExtensionMessage("Could not connect to storage.")).toBe(false);
  });
});

describe("connectFeedbackForFilespace", () => {
  it("keeps the mutation error on the Space that failed", () => {
    expect(connectFeedbackForFilespace({
      filespaceID: "space-s3",
      prepareFilespaceID: "space-s3",
      preparePending: false,
      prepareError: "Could not connect to storage.",
    })).toEqual({ connecting: false, error: "Could not connect to storage." });
  });

  it("does not show the previous Space's mutation error on a newly selected Space", () => {
    expect(connectFeedbackForFilespace({
      filespaceID: "space-r2",
      prepareFilespaceID: "space-s3",
      preparePending: false,
      prepareError: "Could not connect to storage.",
    })).toEqual({ connecting: false, error: undefined });
  });
});
