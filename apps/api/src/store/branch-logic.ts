import type { BranchConflict, BranchSummary, FileVersionEntry } from "../contracts/branches.js";
import type { FileSpaceItem } from "../contracts/files.js";
import { DEFAULT_BRANCH_ID, itemNameKey } from "./file-space-store.js";

export type BranchTombstone = {
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  deletedAt: string;
  revision: number;
};

export type BlobRecord = {
  fileSpaceID: string;
  objectKey: string;
  contentSha256: string | null;
  sizeBytes: number;
  refCount: number;
  createdAt: string;
};

export type DeleteEvent = {
  itemID: string;
  revision: number;
};

export function collectItemObjectKeys(item: {
  objectKey?: string | null;
  sizeBytes?: number | null;
  chunks?: Array<Record<string, unknown>> | null;
}): Array<{ key: string; sizeBytes: number }> {
  const seen = new Set<string>();
  const result: Array<{ key: string; sizeBytes: number }> = [];
  if (item.objectKey) {
    seen.add(item.objectKey);
    result.push({ key: item.objectKey, sizeBytes: item.sizeBytes ?? 0 });
  }
  for (const chunk of item.chunks ?? []) {
    if (typeof chunk.key === "string" && !seen.has(chunk.key)) {
      seen.add(chunk.key);
      result.push({ key: chunk.key, sizeBytes: typeof chunk.length === "number" ? chunk.length : 0 });
    }
  }
  return result;
}

export function itemFromVersion(version: FileVersionEntry, originItemID?: string | null): FileSpaceItem {
  return {
    id: version.itemID,
    fileSpaceID: version.fileSpaceID,
    branchID: version.branchID,
    parentItemID: version.parentItemID,
    kind: version.kind,
    name: version.name,
    ...(version.mode === undefined ? {} : { mode: version.mode }),
    ...(version.linkTarget === undefined ? {} : { linkTarget: version.linkTarget }),
    version: version.version,
    ...(version.sizeBytes === undefined ? {} : { sizeBytes: version.sizeBytes }),
    ...(version.contentType === undefined ? {} : { contentType: version.contentType }),
    modifiedAt: version.createdAt,
    ...(version.objectKey === undefined ? {} : { objectKey: version.objectKey }),
    ...(version.objectETag === undefined ? {} : { objectETag: version.objectETag }),
    ...(version.objectVersionID === undefined ? {} : { objectVersionID: version.objectVersionID }),
    ...(version.contentSha256 === undefined ? {} : { contentSha256: version.contentSha256 }),
    ...(originItemID === undefined || originItemID === null ? {} : { originItemID }),
    ...(version.encrypted ? { encrypted: true } : {}),
    ...(version.encryptionIV === undefined ? {} : { encryptionIV: version.encryptionIV }),
    ...(version.slabOffset === undefined ? {} : { slabOffset: version.slabOffset }),
    ...(version.slabLength === undefined ? {} : { slabLength: version.slabLength }),
    ...(version.chunkSizeBytes === undefined ? {} : { chunkSizeBytes: version.chunkSizeBytes }),
    ...(version.chunks === undefined ? {} : { chunks: version.chunks }),
    ...(version.kind === "file" ? { uploadStatus: "complete" } : {}),
  };
}

export function branchAncestorChain(branches: Map<string, BranchSummary>, branchID: string): BranchSummary[] {
  const chain: BranchSummary[] = [];
  const seen = new Set<string>();
  let current: string | null = branchID;
  while (current && !seen.has(current)) {
    seen.add(current);
    const branch = branches.get(current);
    if (!branch) {
      if (current === DEFAULT_BRANCH_ID && chain.length === 0) {
        return [{
          id: DEFAULT_BRANCH_ID,
          parentBranchID: null,
          baseRevision: 0,
          headRevision: 0,
          createdBy: null,
          createdAt: new Date(0).toISOString(),
        }];
      }
      break;
    }
    chain.unshift(branch);
    current = branch.parentBranchID;
  }
  return chain;
}

export function resolveEffectiveItems(input: {
  chain: BranchSummary[];
  leafOverrideCutoff?: number;
  versionsByBranch: Map<string, FileVersionEntry[]>;
  liveItemsForLeaf: FileSpaceItem[];
  tombstonesByBranch: Map<string, BranchTombstone[]>;
  deleteRevisionsByItem: Map<string, number[]>;
  originByItemID: Map<string, string | null>;
}): FileSpaceItem[] {
  const effective = new Map<string, FileSpaceItem>();
  const originToOverlay = new Map<string, string>();
  const idToLogical = new Map<string, string>();

  const registerLogical = (item: FileSpaceItem) => {
    const logicalID = item.originItemID ?? item.id;
    idToLogical.set(item.id, logicalID);
    if (item.originItemID) {
      const prev = originToOverlay.get(item.originItemID);
      if (prev && prev !== item.id) {
        originToOverlay.set(prev, item.id);
      }
      originToOverlay.set(item.originItemID, item.id);
    }
    effective.set(logicalID, item);
  };

  const applyTombstone = (tombstoneItemID: string) => {
    const logicalID = idToLogical.get(tombstoneItemID) ?? input.originByItemID.get(tombstoneItemID) ?? tombstoneItemID;
    effective.delete(logicalID);
  };

  for (let i = 0; i < input.chain.length; i += 1) {
    const branch = input.chain[i]!;
    const isLeaf = i === input.chain.length - 1;
    const cutoff = isLeaf ? input.leafOverrideCutoff : input.chain[i + 1]!.baseRevision;

    if (cutoff !== undefined) {
      const tombstones = (input.tombstonesByBranch.get(branch.id) ?? []).filter((t) => t.revision <= cutoff);
      for (const t of tombstones) {
        applyTombstone(t.itemID);
      }
      const latestByItem = new Map<string, FileVersionEntry>();
      for (const v of input.versionsByBranch.get(branch.id) ?? []) {
        if (v.revision > cutoff) continue;
        const prev = latestByItem.get(v.itemID);
        if (!prev || v.revision > prev.revision || (v.revision === prev.revision && v.version > prev.version)) {
          latestByItem.set(v.itemID, v);
        }
      }
      for (const v of latestByItem.values()) {
        const deletes = input.deleteRevisionsByItem.get(v.itemID) ?? [];
        const deletedAfter = deletes.some((rev) => rev > v.revision && rev <= cutoff);
        if (deletedAfter) continue;
        const originID = input.originByItemID.get(v.itemID) ?? null;
        const item = itemFromVersion(v, originID);
        registerLogical(item);
      }
    } else {
      const tombstones = input.tombstonesByBranch.get(branch.id) ?? [];
      for (const t of tombstones) {
        applyTombstone(t.itemID);
      }
      for (const item of input.liveItemsForLeaf) {
        registerLogical(item);
      }
    }
  }

  const resolveOverlayID = (id: string | null): string | null => {
    if (!id) return null;
    let current = id;
    const seen = new Set<string>();
    while (originToOverlay.has(current) && !seen.has(current)) {
      seen.add(current);
      current = originToOverlay.get(current)!;
    }
    return current;
  };

  return [...effective.values()]
    .map((item) => {
      const resolvedParent = resolveOverlayID(item.parentItemID);
      return resolvedParent === item.parentItemID ? item : { ...item, parentItemID: resolvedParent };
    })
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

export function buildLogicalItemPaths(items: FileSpaceItem[]): {
  pathByID: Map<string, string>;
  pathByLogicalID: Map<string, string>;
} {
  const byID = new Map(items.map((item) => [item.id, item]));
  const byOrigin = new Map<string, FileSpaceItem>();
  for (const item of items) {
    if (item.originItemID) byOrigin.set(item.originItemID, item);
  }
  const pathByID = new Map<string, string>();
  const resolve = (id: string, visited = new Set<string>()): string => {
    const cached = pathByID.get(id);
    if (cached !== undefined) return cached;
    if (visited.has(id)) return "";
    visited.add(id);
    const item = byID.get(id) ?? byOrigin.get(id);
    if (!item) return "";
    const parentPath = item.parentItemID ? resolve(item.parentItemID, visited) : "";
    const full = parentPath ? `${parentPath}/${item.name}` : `/${item.name}`;
    pathByID.set(item.id, full);
    return full;
  };
  const pathByLogicalID = new Map<string, string>();
  for (const item of items) {
    const full = resolve(item.id);
    pathByLogicalID.set(item.originItemID ?? item.id, full);
  }
  return { pathByID, pathByLogicalID };
}

function itemStateSignature(item: FileSpaceItem, parentLogicalID: string | null): string {
  return JSON.stringify([
    item.name,
    parentLogicalID,
    item.kind,
    item.objectKey ?? null,
    item.sizeBytes ?? null,
    item.contentType ?? null,
    item.mode ?? null,
    item.linkTarget ?? null,
    item.contentSha256 ?? null,
    item.slabOffset ?? null,
    item.slabLength ?? null,
  ]);
}

function pathKey(path: string, caseSensitive: boolean): string {
  return caseSensitive ? path : path.toLowerCase();
}

export type LandPlan = {
  conflicts: BranchConflict[];
  creates: FileSpaceItem[];
  updates: Array<{ sourceItem: FileSpaceItem; targetItem: FileSpaceItem }>;
  deletes: Array<{ logicalID: string; targetItem: FileSpaceItem }>;
  replacementsForSourceWins: Map<string, FileSpaceItem>;
};

export function computeLandPlan(input: {
  baseItems: FileSpaceItem[];
  targetItems: FileSpaceItem[];
  sourceOverlayItems: FileSpaceItem[];
  sourceTombstones: BranchTombstone[];
  sourceEffectiveItems: FileSpaceItem[];
  caseSensitive: boolean;
  strategy: "fail" | "source_wins";
}): LandPlan {
  const baseByLogical = new Map<string, FileSpaceItem>();
  const baseLogicalByID = new Map<string, string>();
  for (const item of input.baseItems) {
    const logical = item.originItemID ?? item.id;
    baseByLogical.set(logical, item);
    baseLogicalByID.set(item.id, logical);
  }

  const targetByLogical = new Map<string, FileSpaceItem>();
  const targetLogicalByID = new Map<string, string>();
  for (const item of input.targetItems) {
    const logical = item.originItemID ?? item.id;
    targetByLogical.set(logical, item);
    targetLogicalByID.set(item.id, logical);
  }

  const targetChangedIDs = new Set<string>();
  const allBaseAndTargetIDs = new Set([...baseByLogical.keys(), ...targetByLogical.keys()]);
  for (const logicalID of allBaseAndTargetIDs) {
    const baseItem = baseByLogical.get(logicalID);
    const targetItem = targetByLogical.get(logicalID);
    if (!baseItem || !targetItem) {
      targetChangedIDs.add(logicalID);
      continue;
    }
    const baseParentLogical = baseItem.parentItemID ? (baseLogicalByID.get(baseItem.parentItemID) ?? baseItem.parentItemID) : null;
    const targetParentLogical = targetItem.parentItemID ? (targetLogicalByID.get(targetItem.parentItemID) ?? targetItem.parentItemID) : null;
    if (itemStateSignature(baseItem, baseParentLogical) !== itemStateSignature(targetItem, targetParentLogical)) {
      targetChangedIDs.add(logicalID);
    }
  }

  const { pathByLogicalID: targetPaths } = buildLogicalItemPaths(input.targetItems);
  const { pathByID: sourcePaths } = buildLogicalItemPaths(input.sourceEffectiveItems);
  const { pathByLogicalID: basePaths } = buildLogicalItemPaths(input.baseItems);

  const targetLogicalByPathKey = new Map<string, string>();
  for (const [logicalID, path] of targetPaths) {
    targetLogicalByPathKey.set(pathKey(path, input.caseSensitive), logicalID);
  }

  const liveOverlayByOrigin = new Map<string, FileSpaceItem>();
  const creates: FileSpaceItem[] = [];
  const updates: Array<{ sourceItem: FileSpaceItem; targetItem: FileSpaceItem }> = [];
  const deletes: Array<{ logicalID: string; targetItem: FileSpaceItem }> = [];
  const conflicts: BranchConflict[] = [];
  const replacementsForSourceWins = new Map<string, FileSpaceItem>();

  for (const srcItem of input.sourceOverlayItems) {
    if (srcItem.originItemID) {
      liveOverlayByOrigin.set(srcItem.originItemID, srcItem);
      const targetItem = targetByLogical.get(srcItem.originItemID);
      const srcPath = sourcePaths.get(srcItem.id) ?? `/${srcItem.name}`;
      if (!targetItem) {
        if (input.strategy !== "source_wins") {
          conflicts.push({ path: srcPath, itemID: srcItem.originItemID, reason: "modified on source and deleted on target" });
          continue;
        }
        creates.push(srcItem);
        continue;
      }
      if (targetChangedIDs.has(srcItem.originItemID) && input.strategy !== "source_wins") {
        conflicts.push({ path: srcPath, itemID: srcItem.originItemID, reason: "modified on both branches" });
        continue;
      }
      const existingAtPath = targetLogicalByPathKey.get(pathKey(srcPath, input.caseSensitive));
      if (existingAtPath && existingAtPath !== srcItem.originItemID) {
        if (input.strategy !== "source_wins") {
          conflicts.push({ path: srcPath, itemID: srcItem.originItemID, reason: "path conflict on target" });
          continue;
        }
        const collidingTarget = targetByLogical.get(existingAtPath);
        if (collidingTarget) replacementsForSourceWins.set(srcItem.id, collidingTarget);
      }
      updates.push({ sourceItem: srcItem, targetItem });
    } else {
      const srcPath = sourcePaths.get(srcItem.id) ?? `/${srcItem.name}`;
      const existingLogical = targetLogicalByPathKey.get(pathKey(srcPath, input.caseSensitive));
      if (existingLogical) {
        if (input.strategy !== "source_wins") {
          conflicts.push({ path: srcPath, itemID: existingLogical, reason: "created on both branches" });
          continue;
        }
        const collidingTarget = targetByLogical.get(existingLogical);
        if (collidingTarget) replacementsForSourceWins.set(srcItem.id, collidingTarget);
      }
      creates.push(srcItem);
    }
  }

  const seenDeleted = new Set<string>();
  for (const tombstone of input.sourceTombstones) {
    const logicalID = tombstone.itemID;
    if (seenDeleted.has(logicalID) || liveOverlayByOrigin.has(logicalID)) continue;
    seenDeleted.add(logicalID);
    const targetItem = targetByLogical.get(logicalID);
    if (!targetItem) continue;
    if (targetChangedIDs.has(logicalID) && input.strategy !== "source_wins") {
      const path = targetPaths.get(logicalID) ?? basePaths.get(logicalID) ?? logicalID;
      conflicts.push({ path, itemID: logicalID, reason: "modified on target and deleted on source" });
      continue;
    }
    deletes.push({ logicalID, targetItem });
  }

  const depth = (item: FileSpaceItem, byID: Map<string, FileSpaceItem>): number => {
    let d = 0;
    let p = item.parentItemID;
    const seen = new Set<string>();
    while (p && byID.has(p) && !seen.has(p)) {
      seen.add(p);
      d += 1;
      p = byID.get(p)!.parentItemID;
    }
    return d;
  };
  const srcByID = new Map(input.sourceOverlayItems.map((i) => [i.id, i]));
  creates.sort((a, b) => depth(a, srcByID) - depth(b, srcByID));
  const tgtByID = new Map(input.targetItems.map((i) => [i.id, i]));
  deletes.sort((a, b) => depth(b.targetItem, tgtByID) - depth(a.targetItem, tgtByID));

  return { conflicts, creates, updates, deletes, replacementsForSourceWins };
}

export function isItemNeededByActiveChildBranches(input: {
  branches: Map<string, BranchSummary>;
  itemBranchID: string;
  itemMinRevision?: number;
  itemDeleteRevision: number | null;
}): boolean {
  const minRev = input.itemMinRevision ?? 0;
  for (const branch of input.branches.values()) {
    if (branch.parentBranchID !== input.itemBranchID) continue;
    if (branch.baseRevision < minRev) continue;
    if (input.itemDeleteRevision === null || branch.baseRevision < input.itemDeleteRevision) {
      return true;
    }
  }
  return false;
}

export function findParentFolderForPath(items: FileSpaceItem[], parentItemID: string | null): FileSpaceItem | null {
  if (!parentItemID) return null;
  return items.find((item) => item.id === parentItemID && item.kind === "folder") ?? null;
}

export function siblingExistsInItems(
  items: FileSpaceItem[],
  parentItemID: string | null,
  name: string,
  caseSensitive: boolean,
  excludingIDs: Set<string>,
): boolean {
  const key = itemNameKey(name, caseSensitive);
  return items.some((item) =>
    item.parentItemID === parentItemID
    && !excludingIDs.has(item.id)
    && itemNameKey(item.name, caseSensitive) === key,
  );
}
