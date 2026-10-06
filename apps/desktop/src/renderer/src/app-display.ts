import type { SupadriveFolderStatus } from "../../shared/product-types";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function folderStateLabel(state: SupadriveFolderStatus["state"]): string {
  switch (state) {
    case "ready":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "needsPermission":
      return "Needs approval";
    case "error":
      return "Needs attention";
    case "notPrepared":
      return "Not connected";
  }
}

export function accountDisplayName(email: string): string {
  const trimmed = email.trim();
  if (!trimmed) {
    return "Supadrive";
  }
  const local = trimmed.split("@")[0]?.trim();
  return local || trimmed;
}

export function accountInitials(email: string): string {
  const trimmed = email.trim();
  if (!trimmed) {
    return "B";
  }
  return trimmed.slice(0, 1).toUpperCase();
}
