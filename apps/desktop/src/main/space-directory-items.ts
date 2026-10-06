import type { BackendFileSpaceItem } from "../shared/backend-types";
import type { SpaceEntry } from "../shared/product-types";
import { joinSpacePath, normalizeSpacePath } from "./space-path";

export function spaceEntriesFromRemoteItems(
  items: BackendFileSpaceItem[],
  currentPath: string,
): SpaceEntry[] {
  const path = normalizeSpacePath(currentPath);
  const prefix = path === "/" ? "/" : `${path}/`;
  const byID = new Map(items.map((item) => [item.id, item]));
  const entries = new Map<string, SpaceEntry>();
  for (const item of items) {
    const parts: string[] = [];
    let current: BackendFileSpaceItem | undefined = item;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      current = current.parentItemID ? byID.get(current.parentItemID) : undefined;
    }
    if (parts.length === 0) {
      continue;
    }
    const filePath = `/${parts.join("/")}`;
    if (filePath !== path && !filePath.startsWith(prefix)) {
      continue;
    }
    if (filePath === path) {
      continue;
    }
    const remainder = filePath.slice(prefix.length);
    const [name, ...descendants] = remainder.split("/");
    if (!name) {
      continue;
    }
    const entryPath = joinSpacePath(path, name);
    const kind = descendants.length > 0 || item.kind === "folder" ? "directory" : "file";
    const existing = entries.get(entryPath);
    if (existing && existing.kind === "directory") {
      continue;
    }
    entries.set(entryPath, {
      id: entryPath,
      name,
      path: entryPath,
      kind,
      sizeBytes: kind === "file" ? item.sizeBytes ?? 0 : 0,
      ...(kind === "file" && item.objectKey ? { contentVersion: `${item.id}:${item.objectKey}:${item.version ?? 0}` } : {}),
    });
  }
  return [...entries.values()].sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === "directory" ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
}
