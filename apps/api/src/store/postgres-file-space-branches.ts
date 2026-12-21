import type { BranchSummary, FileVersionEntry, LandBranchPreview, LandBranchResult } from "../contracts/branches.js";
import { branchSlugSchema } from "../contracts/branches.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { Database, Queryable } from "../db/postgres.js";
import { joinPrefix, type StorageDefaults, type StorageGrantContext } from "./account-store.js";
import {
  branchAncestorChain,
  buildRevertedItem,
  computeLandPlan,
  landPreview,
  sortBranches,
} from "./branch-logic.js";
import {
  BranchConflictError,
  DEFAULT_BRANCH_ID,
  type CommittedItemMutation,
  type FileSpaceScopeInput,
} from "./file-space-store.js";
import {
  buildLandedCreatedItem,
  buildLandedUpdatedItem,
  prefixedID,
  sortByTreeDepthDesc,
} from "./store-helpers.js";
import {
  fileSpaceItemColumns,
  fileSpaceItemFromRow,
  fileVersionColumns,
  fileVersionFromRow,
  iso,
  type FileSpaceItemRow,
  type FileVersionRow,
} from "./postgres-account-rows.js";
import {
  activeBranchesForSpace,
  adjustFileSpaceUsedBytes,
  currentRevision,
  decrementVersionBlobRefs,
  effectiveItemsForBranch,
  ensureMainBranch,
  insertChange,
  insertFileSpaceItem,
  insertTombstone,
  registerVersion,
  setBranchHead,
  sweepOrphanedVersions,
  updateStoredItem,
} from "./postgres-item-storage.js";

export async function createBranch(
  database: Database,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & { name: string; fromBranchID?: string },
): Promise<BranchSummary> {
  if (context.principalKind === "access_key" && context.accessKeyBranchID) {
    throw new Error("forbidden");
  }
  const name = branchSlugSchema.parse(input.name);
  const parentBranchID = input.fromBranchID ?? DEFAULT_BRANCH_ID;
  return await database.transaction(async (client) => {
    await ensureMainBranch(client, input.fileSpaceID, context.fileSpace.createdBy, context.fileSpace.createdAt);
    const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
    if (activeBranches.has(name)) {
      throw new Error("branch already exists");
    }
    const parent = activeBranches.get(parentBranchID);
    if (!parent) {
      throw new Error("branch not found");
    }
    const rev = await currentRevision(client, input.fileSpaceID);
    const baseRevision = Math.max(parent.headRevision, rev);
    const createdAt = input.now.toISOString();
    await client.query(`
      INSERT INTO supadrive_branches (file_space_id, id, parent_branch_id, base_revision, head_revision, created_by, created_at, deleted_at)
      VALUES ($1, $2, $3, $4, $4, $5, $6, NULL)
      ON CONFLICT (file_space_id, id) DO UPDATE SET
        parent_branch_id = EXCLUDED.parent_branch_id,
        base_revision = EXCLUDED.base_revision,
        head_revision = EXCLUDED.head_revision,
        created_by = EXCLUDED.created_by,
        created_at = EXCLUDED.created_at,
        deleted_at = NULL
    `, [input.fileSpaceID, name, parentBranchID, baseRevision, context.user.id, createdAt]);
    return {
      id: name,
      parentBranchID,
      baseRevision,
      headRevision: baseRevision,
      createdBy: context.user.id,
      createdAt,
    };
  });
}

export async function listBranches(
  database: Database,
  input: FileSpaceScopeInput,
): Promise<BranchSummary[]> {
  const readClient: Queryable = { query: database.readQuery.bind(database) };
  const active = await activeBranchesForSpace(readClient, input.fileSpaceID);
  return sortBranches([...active.values()]);
}

export async function deleteBranch(
  database: Database,
  context: StorageGrantContext,
  storage: StorageDefaults,
  input: FileSpaceScopeInput & { branchID: string },
): Promise<void> {
  if (context.principalKind === "access_key" && context.accessKeyBranchID && context.accessKeyBranchID !== input.branchID) {
    throw new Error("forbidden");
  }
  if (input.branchID === DEFAULT_BRANCH_ID) {
    throw new Error("cannot delete main branch");
  }
  const storagePrefix = joinPrefix(storage.prefix, input.teamID, input.workspaceID, input.fileSpaceID);
  await database.transaction(async (client) => {
    const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
    if (!activeBranches.has(input.branchID)) {
      throw new Error("branch not found");
    }
    for (const candidate of activeBranches.values()) {
      if (candidate.parentBranchID === input.branchID) {
        throw new Error("branch has active child branches");
      }
    }
    await client.query(`
      UPDATE supadrive_branches SET deleted_at = $3
      WHERE file_space_id = $1 AND id = $2
    `, [input.fileSpaceID, input.branchID, input.now.toISOString()]);
    const branchItems = (await client.query<{
      id: string;
      parent_item_id: string | null;
      kind: string;
      size_bytes: number | string | null;
    }>(`
      SELECT id, parent_item_id, kind, size_bytes FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND branch_id = $2
    `, [input.fileSpaceID, input.branchID])).rows;
    const branchItemIDs = new Set(branchItems.map((i) => i.id));
    const orderedItems = sortByTreeDepthDesc(
      branchItems.map((item) => ({ id: item.id, parentItemID: item.parent_item_id })),
    );
    for (const item of orderedItems) {
      await client.query(`DELETE FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2`, [item.id, input.fileSpaceID]);
    }
    const removedBytes = branchItems
      .filter((item) => item.kind === "file")
      .reduce((total, item) => total + Number(item.size_bytes ?? 0), 0);
    await adjustFileSpaceUsedBytes(client, input.fileSpaceID, -removedBytes);
    await client.query(`
      DELETE FROM supadrive_branch_tombstones WHERE file_space_id = $1 AND branch_id = $2
    `, [input.fileSpaceID, input.branchID]);
    const allVersions = (await client.query<FileVersionRow>(`
      SELECT ${fileVersionColumns} FROM supadrive_file_versions WHERE file_space_id = $1
    `, [input.fileSpaceID])).rows.map(fileVersionFromRow);
    const versionsToRemove = allVersions.filter((v) => v.branchID === input.branchID || branchItemIDs.has(v.itemID));
    await decrementVersionBlobRefs(client, {
      fileSpaceID: input.fileSpaceID,
      teamID: input.teamID,
      storagePrefix,
      versionsToRemove,
      reason: "deleted",
      now: input.now,
      storage,
    });
    await sweepOrphanedVersions(client, {
      fileSpaceID: input.fileSpaceID,
      teamID: input.teamID,
      storagePrefix,
      reason: "deleted",
      now: input.now,
      storage,
    });
  });
}

export async function previewLandBranch(
  database: Database,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & { sourceBranchID: string; targetBranchID?: string },
): Promise<LandBranchPreview> {
  await ensureMainBranch(database, input.fileSpaceID, context.fileSpace.createdBy, context.fileSpace.createdAt);
  const { source, targetBranchID, plan } = await landPlanWith(database, context, input);
  return landPreview(source.id, targetBranchID, plan);
}

export async function landBranch(
  database: Database,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    sourceBranchID: string;
    targetBranchID?: string;
    strategy?: "fail" | "source_wins";
  },
): Promise<LandBranchResult> {
  const caseSensitive = Boolean(context.fileSpace.caseSensitive);
  return await database.transaction(async (client) => {
    await ensureMainBranch(client, input.fileSpaceID, context.fileSpace.createdBy, context.fileSpace.createdAt);
    const { source, targetBranchID, targetItems, sourceOverlayItems, plan } = await landPlanWith(client, context, input);
    if (plan.conflicts.length > 0) {
      throw new BranchConflictError(plan.conflicts);
    }

    let revision = await currentRevision(client, input.fileSpaceID);
    const initialRevision = revision;
    const nowISO = input.now.toISOString();
    const sourceToTargetID = new Map<string, string>();
    const targetLogicalByID = new Map<string, string>();
    for (const item of targetItems) {
      targetLogicalByID.set(item.id, item.originItemID ?? item.id);
    }
    const sourceOriginByID = new Map(sourceOverlayItems.map((i) => [i.id, i.originItemID ?? null]));
    let appliedCount = 0;

    for (const { sourceItem, targetItem } of plan.updates) {
      const colliding = plan.replacementsForSourceWins.get(sourceItem.id);
      if (colliding && colliding.id !== targetItem.id) {
        revision += 1;
        await client.query(`UPDATE supadrive_file_space_items SET deleted_at = $2 WHERE id = $1`, [colliding.id, nowISO]);
        await insertTombstone(client, input.fileSpaceID, targetBranchID, colliding.id, nowISO, revision);
        await insertChange(client, input.fileSpaceID, { revision, operation: "delete", itemID: colliding.id });
      }
      const resolvedParent = sourceItem.parentItemID
        ? (sourceToTargetID.get(sourceItem.parentItemID) ?? targetLogicalByID.get(sourceItem.parentItemID) ?? sourceItem.parentItemID)
        : null;
      const nextItem = buildLandedUpdatedItem(sourceItem, targetItem, resolvedParent, nowISO);
      revision += 1;
      await updateStoredItem(client, nextItem, caseSensitive);
      await registerVersion(client, nextItem, revision, input.now);
      await insertChange(client, input.fileSpaceID, { revision, operation: "upsert", itemID: nextItem.id, item: nextItem });
      appliedCount += 1;
    }

    for (const sourceItem of plan.creates) {
      const colliding = plan.replacementsForSourceWins.get(sourceItem.id);
      if (colliding) {
        revision += 1;
        await client.query(`UPDATE supadrive_file_space_items SET deleted_at = $2 WHERE id = $1`, [colliding.id, nowISO]);
        await insertTombstone(client, input.fileSpaceID, targetBranchID, colliding.id, nowISO, revision);
        await insertChange(client, input.fileSpaceID, { revision, operation: "delete", itemID: colliding.id });
      }
      const newID = prefixedID("item");
      sourceToTargetID.set(sourceItem.id, newID);
      const resolvedParent = sourceItem.parentItemID
        ? (sourceToTargetID.get(sourceItem.parentItemID) ?? sourceOriginByID.get(sourceItem.parentItemID) ?? sourceItem.parentItemID)
        : null;
      const created = buildLandedCreatedItem(sourceItem, newID, targetBranchID, resolvedParent, nowISO);
      revision += 1;
      await insertFileSpaceItem(client, created, caseSensitive);
      await registerVersion(client, created, revision, input.now);
      await insertChange(client, input.fileSpaceID, { revision, operation: "upsert", itemID: created.id, item: created });
      await client.query(`
        UPDATE supadrive_file_space_items SET origin_item_id = $2 WHERE id = $1 AND file_space_id = $3
      `, [sourceItem.id, newID, input.fileSpaceID]);
      appliedCount += 1;
    }

    for (const { targetItem } of plan.deletes) {
      revision += 1;
      await client.query(`UPDATE supadrive_file_space_items SET deleted_at = $2 WHERE id = $1`, [targetItem.id, nowISO]);
      await insertTombstone(client, input.fileSpaceID, targetBranchID, targetItem.id, nowISO, revision);
      await insertChange(client, input.fileSpaceID, { revision, operation: "delete", itemID: targetItem.id });
      appliedCount += 1;
    }

    if (revision !== initialRevision) {
      await client.query(`
        UPDATE supadrive_file_space_revisions SET revision = $2 WHERE file_space_id = $1
      `, [input.fileSpaceID, revision]);
    }
    await setBranchHead(client, input.fileSpaceID, targetBranchID, revision);
    await client.query(`
      UPDATE supadrive_branches
      SET base_revision = $3, head_revision = GREATEST(head_revision, $3)
      WHERE file_space_id = $1 AND id = $2
    `, [input.fileSpaceID, source.id, revision]);

    return {
      landed: true as const,
      revision,
      appliedCount,
      targetBranchID,
      sourceBranchID: source.id,
    };
  });
}

export async function listFileVersions(
  database: Database,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    limit?: number;
  },
): Promise<FileVersionEntry[]> {
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const readClient: Queryable = { query: database.readQuery.bind(database) };
  const activeBranches = await activeBranchesForSpace(readClient, input.fileSpaceID);
  const chain = branchAncestorChain(activeBranches, branchID);

  const lineageIDs = new Set<string>([input.itemID]);
  let currentID: string | null = input.itemID;
  const seen = new Set<string>();
  while (currentID && !seen.has(currentID)) {
    seen.add(currentID);
    const row: { origin_item_id: string | null } | undefined = (await readClient.query<{ origin_item_id: string | null }>(`
      SELECT origin_item_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [currentID, input.fileSpaceID])).rows[0];
    if (!row?.origin_item_id) break;
    lineageIDs.add(row.origin_item_id);
    currentID = row.origin_item_id;
  }

  const allVersions = (await readClient.query<FileVersionRow>(`
    SELECT ${fileVersionColumns} FROM supadrive_file_versions WHERE file_space_id = $1
  `, [input.fileSpaceID])).rows.map(fileVersionFromRow);

  const matches: FileVersionEntry[] = [];
  for (let i = 0; i < chain.length; i += 1) {
    const branch = chain[i]!;
    const isLeaf = i === chain.length - 1;
    const cutoff = isLeaf ? undefined : chain[i + 1]!.baseRevision;
    for (const v of allVersions) {
      if (v.branchID !== branch.id || !lineageIDs.has(v.itemID)) continue;
      if (cutoff !== undefined && v.revision > cutoff) continue;
      matches.push(v);
    }
  }

  return matches
    .sort((a, b) => b.version - a.version || b.revision - a.revision)
    .slice(0, limit);
}

export async function revertFileVersion(
  database: Database,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    targetVersion: number;
  },
): Promise<CommittedItemMutation> {
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  const caseSensitive = Boolean(context.fileSpace.caseSensitive);
  const versions = await listFileVersions(database, context, { ...input, branchID, limit: 500, resolvedContext: context });
  const target = versions.find((v) => v.version === input.targetVersion);
  if (!target) {
    throw new Error("version not found");
  }
  return await database.transaction(async (client) => {
    const effective = await effectiveItemsForBranch(client, input.fileSpaceID, branchID);
    const current = effective.find((candidate) => candidate.id === input.itemID || candidate.originItemID === input.itemID);
    if (!current) {
      throw new Error("item not found");
    }
    const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== branchID;
    const nextVersion = Math.max(current.version, ...versions.map((v) => v.version)) + 1;
    const revision = (await currentRevision(client, input.fileSpaceID)) + 1;
    const originItemID = isCOW ? (current.originItemID ?? current.id) : current.originItemID;
    const nextItem: FileSpaceItem = buildRevertedItem({
      target,
      current,
      id: isCOW ? prefixedID("item") : current.id,
      branchID,
      originItemID,
      nextVersion,
      nowISO: input.now.toISOString(),
    });
    await (isCOW ? insertFileSpaceItem(client, nextItem, caseSensitive) : updateStoredItem(client, nextItem, caseSensitive));
    await client.query(`UPDATE supadrive_file_space_revisions SET revision = $2 WHERE file_space_id = $1`, [input.fileSpaceID, revision]);
    await registerVersion(client, nextItem, revision, input.now);
    await setBranchHead(client, input.fileSpaceID, branchID, revision);
    await insertChange(client, input.fileSpaceID, { revision, operation: "upsert", itemID: nextItem.id, item: nextItem });
    return { status: "committed", item: nextItem, revision };
  });
}

async function landPlanWith(
  client: Queryable,
  context: StorageGrantContext,
  input: { fileSpaceID: string; sourceBranchID: string; targetBranchID?: string; strategy?: "fail" | "source_wins" },
) {
  const caseSensitive = Boolean(context.fileSpace.caseSensitive);
  const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
  const source = activeBranches.get(input.sourceBranchID);
  if (!source) {
    throw new Error("branch not found");
  }
  const targetBranchID = input.targetBranchID ?? source.parentBranchID;
  if (!targetBranchID) {
    throw new Error("cannot land main branch");
  }
  if (context.principalKind === "access_key" && context.accessKeyBranchID && context.accessKeyBranchID !== targetBranchID) {
    throw new Error("forbidden");
  }
  const target = activeBranches.get(targetBranchID);
  if (!target) {
    throw new Error("branch not found");
  }
  const baseItems = await effectiveItemsForBranch(client, input.fileSpaceID, targetBranchID, source.baseRevision);
  const targetItems = await effectiveItemsForBranch(client, input.fileSpaceID, targetBranchID);
  const sourceOverlayItems = (await client.query<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items
    WHERE file_space_id = $1 AND branch_id = $2 AND deleted_at IS NULL
  `, [input.fileSpaceID, source.id])).rows.map(fileSpaceItemFromRow);
  const tombstoneRows = (await client.query<{
    file_space_id: string;
    branch_id: string;
    item_id: string;
    deleted_at: Date | string;
    revision: number | string;
  }>(`
    SELECT file_space_id, branch_id, item_id, deleted_at, revision
    FROM supadrive_branch_tombstones
    WHERE file_space_id = $1 AND branch_id = $2
  `, [input.fileSpaceID, source.id])).rows;
  const sourceTombstones = tombstoneRows.map((row) => ({
    fileSpaceID: row.file_space_id,
    branchID: row.branch_id,
    itemID: row.item_id,
    deletedAt: iso(row.deleted_at),
    revision: Number(row.revision),
  }));
  const sourceEffectiveItems = await effectiveItemsForBranch(client, input.fileSpaceID, source.id);

  const plan = computeLandPlan({
    baseItems,
    targetItems,
    sourceOverlayItems,
    sourceTombstones,
    sourceEffectiveItems,
    caseSensitive,
    strategy: input.strategy ?? "fail",
  });
  return { source, targetBranchID, targetItems, sourceOverlayItems, plan };
}
