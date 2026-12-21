import { createHash, randomUUID } from "node:crypto";

import type { TeamDirectory } from "../contracts/account.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { StorageGrantContext } from "./account-store.js";
import { includedStorageBytes, planLimits } from "./workspace-plan.js";
import { accessSatisfies } from "./workspace-membership.js";

export function prefixedID(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function isObjectKeyUnderPrefix(objectKey: string, prefix: string): boolean {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");
  return normalizedPrefix.length > 0 && objectKey.startsWith(`${normalizedPrefix}/`);
}

export function nextGarbageRetryAt(attempts: number, now: Date): string {
  const delay = Math.min(60 * 60 * 1_000, 30 * 1_000 * 2 ** Math.min(attempts, 10));
  return new Date(now.getTime() + delay).toISOString();
}

export function itemObjectReferences(item: {
  objectKey?: string | null;
  objectVersionID?: string | null;
  chunks?: Array<Record<string, unknown>> | null;
}): Array<{ key: string; versionID?: string }> {
  return [
    ...(item.objectKey ? [{ key: item.objectKey, ...(item.objectVersionID ? { versionID: item.objectVersionID } : {}) }] : []),
    ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [{ key: chunk.key }] : []),
  ];
}

export function isValidResolvedContext(
  resolvedContext: StorageGrantContext | undefined,
  input: { teamID: string; workspaceID: string; fileSpaceID: string; branchID?: string },
  minAccess: "read" | "write",
): resolvedContext is StorageGrantContext {
  return Boolean(
    resolvedContext
    && resolvedContext.team.id === input.teamID
    && resolvedContext.workspace.id === input.workspaceID
    && resolvedContext.fileSpace.id === input.fileSpaceID
    && (input.branchID === undefined || !resolvedContext.accessKeyBranchID || resolvedContext.accessKeyBranchID === input.branchID)
    && accessSatisfies(resolvedContext.verifiedMinAccess ?? "read", minAccess),
  );
}

export function teamUsageSummary(
  team: { plan: string; quotaBytes: number },
  memberCount: number,
  usedBytes: number,
): TeamDirectory["usage"] {
  const limits = planLimits(team.plan);
  return {
    plan: team.plan,
    planID: limits.id,
    planName: limits.name,
    memberCount,
    maxMembers: limits.maxMembers,
    usedBytes,
    includedBytes: includedStorageBytes(team.plan, memberCount),
    quotaBytes: team.quotaBytes,
    maxBytes: limits.maxBytes,
  };
}

export function principalScopeHashValue(userID: string, grants: Map<string, "read" | "write">): string {
  const serialized = [...grants.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([folderID, access]) => `${folderID}:${access}`)
    .join(",");
  return createHash("sha256").update(`${userID}|${serialized}`).digest("hex").slice(0, 16);
}

export function sortByTreeDepthDesc<T extends { id: string; parentItemID: string | null }>(items: T[]): T[] {
  const byID = new Map(items.map((item) => [item.id, item]));
  const depth = (item: T): number => {
    let level = 0;
    let parentID = item.parentItemID;
    const seen = new Set<string>();
    while (parentID && byID.has(parentID) && !seen.has(parentID)) {
      seen.add(parentID);
      level += 1;
      parentID = byID.get(parentID)!.parentItemID;
    }
    return level;
  };
  return [...items].sort((left, right) => depth(right) - depth(left));
}

export function buildLandedUpdatedItem(
  sourceItem: FileSpaceItem,
  targetItem: FileSpaceItem,
  resolvedParent: string | null,
  nowISO: string,
): FileSpaceItem {
  const nextItem: FileSpaceItem = {
    ...targetItem,
    name: sourceItem.name,
    parentItemID: resolvedParent,
    kind: sourceItem.kind,
    ...(sourceItem.mode === undefined ? {} : { mode: sourceItem.mode }),
    ...(sourceItem.linkTarget === undefined ? {} : { linkTarget: sourceItem.linkTarget }),
    ...(sourceItem.sizeBytes === undefined ? {} : { sizeBytes: sourceItem.sizeBytes }),
    ...(sourceItem.contentType === undefined ? {} : { contentType: sourceItem.contentType }),
    ...(sourceItem.objectKey === undefined ? {} : { objectKey: sourceItem.objectKey }),
    ...(sourceItem.objectETag === undefined ? {} : { objectETag: sourceItem.objectETag }),
    ...(sourceItem.objectVersionID === undefined ? {} : { objectVersionID: sourceItem.objectVersionID }),
    ...(sourceItem.contentSha256 === undefined ? {} : { contentSha256: sourceItem.contentSha256 }),
    ...(sourceItem.encrypted === undefined ? {} : { encrypted: sourceItem.encrypted }),
    ...(sourceItem.encryptionIV === undefined ? {} : { encryptionIV: sourceItem.encryptionIV }),
    ...(sourceItem.dekVersion === undefined ? {} : { dekVersion: sourceItem.dekVersion }),
    ...(sourceItem.slabOffset === undefined ? {} : { slabOffset: sourceItem.slabOffset }),
    ...(sourceItem.slabLength === undefined ? {} : { slabLength: sourceItem.slabLength }),
    ...(sourceItem.chunkSizeBytes === undefined ? {} : { chunkSizeBytes: sourceItem.chunkSizeBytes }),
    ...(sourceItem.chunks === undefined ? {} : { chunks: sourceItem.chunks }),
    version: targetItem.version + 1,
    modifiedAt: nowISO,
  };
  if (sourceItem.slabOffset === undefined) {
    delete nextItem.slabOffset;
    delete nextItem.slabLength;
  }
  if (sourceItem.encrypted === undefined) delete nextItem.encrypted;
  if (sourceItem.encryptionIV === undefined) delete nextItem.encryptionIV;
  if (sourceItem.dekVersion === undefined) delete nextItem.dekVersion;
  return nextItem;
}

export function buildLandedCreatedItem(
  sourceItem: FileSpaceItem,
  newID: string,
  targetBranchID: string,
  resolvedParent: string | null,
  nowISO: string,
): FileSpaceItem {
  const created: FileSpaceItem = {
    ...sourceItem,
    id: newID,
    branchID: targetBranchID,
    parentItemID: resolvedParent,
    version: 1,
    modifiedAt: nowISO,
  };
  delete created.originItemID;
  return created;
}
