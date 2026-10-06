import type { FileSpaceItem, LegacyControlManifest } from "../contracts/files.js";

export function importLegacyItems(
  fileSpaceID: string,
  manifest: LegacyControlManifest,
  insert: (item: FileSpaceItem) => void,
): FileSpaceItem[] {
  const items: FileSpaceItem[] = [];
  const directoryIDs = new Map<string, string>();
  const modifiedAt = new Date(0).toISOString();
  const ensureDirectory = (path: string, explicit?: { itemID?: string; version?: number; modifiedTime?: string }): string | null => {
    const parts = normalizedManifestPath(path).split("/").filter(Boolean);
    let parentItemID: string | null = null;
    let current = "";
    for (const [index, name] of parts.entries()) {
      current = current ? `${current}/${name}` : name;
      const existing = directoryIDs.get(current);
      if (existing) {
        parentItemID = existing;
        continue;
      }
      const isExplicit = index === parts.length - 1 ? explicit : undefined;
      const id = legacyItemID(fileSpaceID, "folder", isExplicit?.itemID ?? current);
      const item: FileSpaceItem = {
        id,
        fileSpaceID,
        parentItemID,
        kind: "folder",
        name,
        version: isExplicit?.version ?? 1,
        modifiedAt: isExplicit?.modifiedTime ?? modifiedAt,
      };
      items.push(item);
      insert(item);
      directoryIDs.set(current, id);
      parentItemID = id;
    }
    return parentItemID;
  };
  for (const directory of manifest.directories ?? []) {
    ensureDirectory(directory.path, directory);
  }
  for (const file of manifest.files) {
    const path = normalizedManifestPath(file.path);
    const parts = path.split("/");
    const name = parts.pop();
    if (!name) {
      continue;
    }
    const parentItemID = parts.length > 0 ? ensureDirectory(parts.join("/")) : null;
    const item: FileSpaceItem = {
      id: legacyItemID(fileSpaceID, "file", file.fileID || path),
      fileSpaceID,
      parentItemID,
      kind: "file",
      name,
      version: file.version ?? 1,
      sizeBytes: file.logicalSizeBytes,
      modifiedAt: file.modifiedTime,
      ...(file.type ? { contentType: file.type } : {}),
      ...(file.key ? { objectKey: file.key } : {}),
      ...(file.source ? { source: file.source } : {}),
      ...(file.workspace ? { workspace: file.workspace } : {}),
      ...(file.bucket ? { bucket: file.bucket } : {}),
      ...(file.region ? { region: file.region } : {}),
      ...(file.endpoint ? { endpoint: file.endpoint } : {}),
      ...(file.tags ? { tags: file.tags } : {}),
      ...(file.uploadStatus ? { uploadStatus: file.uploadStatus } : {}),
      ...(file.chunkSizeBytes ? { chunkSizeBytes: file.chunkSizeBytes } : {}),
      ...(file.chunks ? { chunks: file.chunks } : {}),
    };
    items.push(item);
    insert(item);
  }
  return items;
}

function normalizedManifestPath(path: string): string {
  const parts = path.replaceAll("\\", "/").split("/").filter((part) => part && part !== ".");
  if (parts.includes("..")) {
    throw new Error("control manifest path is invalid");
  }
  return parts.join("/");
}

function legacyItemID(fileSpaceID: string, kind: "file" | "folder", path: string): string {
  return `legacy_${kind}_${Buffer.from(`${fileSpaceID}:${path}`).toString("base64url")}`;
}
