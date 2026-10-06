import type { SupadriveFolderStatus } from "./product-types";

const disconnectedStatus: SupadriveFolderStatus = {
  path: "",
  state: "notPrepared",
  message: "Supadrive Folder is not connected yet.",
};

export function folderStatusForFilespace(input: {
  status: SupadriveFolderStatus;
  filespaceID?: string | null;
  connectedFilespaceIDs: string[];
  activePrepareFilespaceID?: string;
}): SupadriveFolderStatus {
  const filespaceID = input.filespaceID;
  if (
    !filespaceID
    || !input.activePrepareFilespaceID
    || input.activePrepareFilespaceID === filespaceID
    || input.connectedFilespaceIDs.includes(filespaceID)
  ) {
    return input.status;
  }
  if (input.status.state === "notPrepared") {
    return input.status;
  }
  return disconnectedStatus;
}

export function isFileSystemExtensionMessage(message?: string): boolean {
  if (!message) {
    return false;
  }
  const lower = message.toLowerCase();
  return lower.includes("file system extension") || lower.includes("enable supadrive folder");
}

export function needsFileSystemExtensionAccess(status: SupadriveFolderStatus): boolean {
  return status.state === "needsPermission" || isFileSystemExtensionMessage(status.message);
}

export function connectFeedbackForFilespace(input: {
  filespaceID?: string | null;
  prepareFilespaceID?: string;
  preparePending: boolean;
  prepareError?: string;
}): { connecting: boolean; error?: string } {
  const forThisSpace = Boolean(input.filespaceID) && input.prepareFilespaceID === input.filespaceID;
  return {
    connecting: input.preparePending && forThisSpace,
    error: forThisSpace ? input.prepareError : undefined,
  };
}
