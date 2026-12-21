import type { BranchSummary, FileVersionEntry } from "../contracts/branches.js";
import type { FileLockRecord } from "../contracts/files-api.js";
import type { FileSpaceChange, FileSpaceItem } from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";
import { joinPrefix, type StorageDefaults } from "./account-store.js";
import {
  branchAncestorChain,
  buildVersionEntry,
  collectItemObjectKeys,
  resolveEffectiveItems,
  selectVersionsToRemove,
  type BranchTombstone,
} from "./branch-logic.js";
import {
  DEFAULT_BRANCH_ID,
  FileSpaceConflictError,
  isWholeFileCreateUpload,
  itemNameKey,
  pendingUploadObjectKeys,
  type CommittedItemMutation,
  type PendingFileUpload,
  type UploadingItemMutation,
} from "./file-space-store.js";
import { isObjectKeyUnderPrefix, itemObjectReferences, prefixedID } from "./store-helpers.js";
import {
  branchFromRow,
  fileLockColumns,
  fileLockFromRow,
  fileSpaceItemColumns,
  fileSpaceItemFromRow,
  fileVersionColumns,
  fileVersionFromRow,
  iso,
  type BranchRow,
  type FileLockRow,
  type FileSpaceItemRow,
  type FileVersionRow,
} from "./postgres-account-rows.js";

export async function adjustFileSpaceUsedBytes(client: Queryable, fileSpaceID: string, delta: number): Promise<void> {
  if (delta === 0) return;
  await client.query(`
    UPDATE supadrive_file_spaces SET used_bytes = GREATEST(0, used_bytes + $2) WHERE id = $1
  `, [fileSpaceID, delta]);
}

export async function insertFileSpaceItem(client: Queryable, item: FileSpaceItem, caseSensitive = false, nameKey?: string): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_items (
      id, file_space_id, branch_id, parent_item_id, kind, name, name_key, mode, link_target, version, size_bytes,
      content_type, modified_at, object_key, object_etag, object_version_id, content_sha256, origin_item_id,
      encrypted, encryption_iv, slab_offset, slab_length, chunk_size_bytes, source, workspace, bucket, region, endpoint, tags, upload_status, chunks, dek_version, inode_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
  `, [
    item.id, item.fileSpaceID, item.branchID ?? DEFAULT_BRANCH_ID, item.parentItemID, item.kind, item.name,
    nameKey ?? itemNameKey(item.name, caseSensitive), item.mode ?? null, item.linkTarget ?? null, item.version,
    item.sizeBytes ?? null, item.contentType ?? null, item.modifiedAt, item.objectKey ?? null,
    item.objectETag ?? null, item.objectVersionID ?? null, item.contentSha256 ?? null, item.originItemID ?? null,
    item.encrypted ?? false, item.encryptionIV ?? null, item.slabOffset ?? null, item.slabLength ?? null,
    item.chunkSizeBytes ?? null, item.source ?? null, item.workspace ?? null, item.bucket ?? null, item.region ?? null,
    item.endpoint ?? null, item.tags ? JSON.stringify(item.tags) : null,
    item.uploadStatus ?? null, item.chunks ? JSON.stringify(item.chunks) : null,
    item.dekVersion ?? null, item.inodeID ?? null,
  ]);
  if (item.kind === "file" && (item.sizeBytes ?? 0) > 0) {
    await adjustFileSpaceUsedBytes(client, item.fileSpaceID, item.sizeBytes!);
  }
}

export async function updateStoredItem(client: Queryable, item: FileSpaceItem, caseSensitive = false, nameKey?: string): Promise<void> {
  let previousSizeBytes = 0;
  if (item.kind === "file") {
    const previous = (await client.query<{ size_bytes: number | string | null }>(`
      SELECT size_bytes FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [item.id, item.fileSpaceID])).rows[0];
    previousSizeBytes = Number(previous?.size_bytes ?? 0);
  }
  const updated = await client.query(`
    UPDATE supadrive_file_space_items SET parent_item_id = $3, name = $4,
      name_key = CASE WHEN $30::text IS NOT NULL THEN $30::text WHEN name = $4 THEN name_key ELSE $5 END,
      mode = $6, link_target = $7, version = $8,
      size_bytes = $9, content_type = $10, modified_at = $11, object_key = $12,
      object_etag = $13, object_version_id = $14, content_sha256 = $15, origin_item_id = $16,
      encrypted = $17, encryption_iv = $18, slab_offset = $28, slab_length = $29,
      chunk_size_bytes = $19, source = $20, workspace = $21, bucket = $22, region = $23, endpoint = $24,
      tags = $25, upload_status = $26, chunks = $27, dek_version = $31, inode_id = $32
    WHERE id = $1 AND file_space_id = $2
  `, [
    item.id, item.fileSpaceID, item.parentItemID, item.name, itemNameKey(item.name, caseSensitive),
    item.mode ?? null, item.linkTarget ?? null, item.version, item.sizeBytes ?? null,
    item.contentType ?? null, item.modifiedAt, item.objectKey ?? null, item.objectETag ?? null, item.objectVersionID ?? null,
    item.contentSha256 ?? null, item.originItemID ?? null, item.encrypted ?? false, item.encryptionIV ?? null,
    item.chunkSizeBytes ?? null, item.source ?? null,
    item.workspace ?? null, item.bucket ?? null, item.region ?? null, item.endpoint ?? null,
    item.tags ? JSON.stringify(item.tags) : null, item.uploadStatus ?? null,
    item.chunks ? JSON.stringify(item.chunks) : null,
    item.slabOffset ?? null, item.slabLength ?? null,
    nameKey ?? null,
    item.dekVersion ?? null,
    item.inodeID ?? null,
  ]);
  if (updated.rowCount !== 1) throw new Error("item not found");
  if (item.kind === "file") {
    await adjustFileSpaceUsedBytes(client, item.fileSpaceID, (item.sizeBytes ?? 0) - previousSizeBytes);
  }
}

export async function ensureMainBranch(
  client: Queryable,
  fileSpaceID: string,
  createdBy: string | null = null,
  createdAt?: string,
): Promise<void> {
  const rev = await currentRevision(client, fileSpaceID);
  await client.query(`
    INSERT INTO supadrive_branches (file_space_id, id, parent_branch_id, base_revision, head_revision, created_by, created_at)
    VALUES ($1, $2, NULL, 0, $3, $4, $5)
    ON CONFLICT (file_space_id, id) DO NOTHING
  `, [fileSpaceID, DEFAULT_BRANCH_ID, rev, createdBy, createdAt ?? new Date().toISOString()]);
}

export async function activeBranchesForSpace(client: Queryable, fileSpaceID: string): Promise<Map<string, BranchSummary>> {
  const rows = (await client.query<BranchRow>(`
    SELECT file_space_id, id, parent_branch_id, base_revision, head_revision, created_by, created_at, deleted_at
    FROM supadrive_branches
    WHERE file_space_id = $1 AND deleted_at IS NULL
  `, [fileSpaceID])).rows;
  const map = new Map<string, BranchSummary>();
  for (const row of rows) {
    map.set(row.id, branchFromRow(row));
  }
  if (!map.has(DEFAULT_BRANCH_ID)) {
    const rev = await currentRevision(client, fileSpaceID);
    map.set(DEFAULT_BRANCH_ID, {
      id: DEFAULT_BRANCH_ID,
      parentBranchID: null,
      baseRevision: 0,
      headRevision: rev,
      createdBy: null,
      createdAt: new Date(0).toISOString(),
    });
  }
  return map;
}

export async function registerVersion(
  client: Queryable,
  item: FileSpaceItem,
  revision: number,
  now: Date,
): Promise<FileVersionEntry> {
  const entry = buildVersionEntry(prefixedID("ver"), item, revision, now);
  await client.query(`
    INSERT INTO supadrive_file_versions (
      id, file_space_id, branch_id, item_id, version, revision, name, parent_item_id, kind,
      size_bytes, content_type, mode, link_target, object_key, object_etag, object_version_id,
      content_sha256, encrypted, encryption_iv, slab_offset, slab_length, chunk_size_bytes, chunks, created_at, dek_version
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
  `, [
    entry.id,
    entry.fileSpaceID,
    entry.branchID,
    entry.itemID,
    entry.version,
    entry.revision,
    entry.name,
    entry.parentItemID,
    entry.kind,
    entry.sizeBytes ?? null,
    entry.contentType ?? null,
    entry.mode ?? null,
    entry.linkTarget ?? null,
    entry.objectKey ?? null,
    entry.objectETag ?? null,
    entry.objectVersionID ?? null,
    entry.contentSha256 ?? null,
    entry.encrypted ?? false,
    entry.encryptionIV ?? null,
    entry.slabOffset ?? null,
    entry.slabLength ?? null,
    entry.chunkSizeBytes ?? null,
    entry.chunks ? JSON.stringify(entry.chunks) : null,
    entry.createdAt,
    entry.dekVersion ?? null,
  ]);
  for (const { key, sizeBytes } of collectItemObjectKeys(item)) {
    const sha = item.objectKey === key && item.slabOffset === undefined ? (item.contentSha256 ?? null) : null;
    await client.query(`
      INSERT INTO supadrive_blobs (file_space_id, object_key, content_sha256, size_bytes, ref_count, created_at, dek_version)
      VALUES ($1, $2, $3, $4, 1, $5, $6)
      ON CONFLICT (file_space_id, object_key) DO UPDATE SET
        ref_count = supadrive_blobs.ref_count + 1,
        content_sha256 = COALESCE(supadrive_blobs.content_sha256, EXCLUDED.content_sha256),
        dek_version = COALESCE(supadrive_blobs.dek_version, EXCLUDED.dek_version)
    `, [item.fileSpaceID, key, sha, sizeBytes, now.toISOString(), item.dekVersion ?? null]);
  }
  return entry;
}

export async function setBranchHead(client: Queryable, fileSpaceID: string, branchID: string, revision: number): Promise<void> {
  await ensureMainBranch(client, fileSpaceID);
  await client.query(`
    UPDATE supadrive_branches
    SET head_revision = GREATEST(head_revision, $3)
    WHERE file_space_id = $1 AND id = $2 AND deleted_at IS NULL
  `, [fileSpaceID, branchID, revision]);
}

export async function insertTombstone(
  client: Queryable,
  fileSpaceID: string,
  branchID: string,
  itemID: string,
  deletedAt: string,
  revision: number,
): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_branch_tombstones (file_space_id, branch_id, item_id, deleted_at, revision)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (file_space_id, branch_id, item_id) DO UPDATE SET
      deleted_at = EXCLUDED.deleted_at,
      revision = EXCLUDED.revision
  `, [fileSpaceID, branchID, itemID, deletedAt, revision]);
}

export async function deleteTombstone(client: Queryable, fileSpaceID: string, branchID: string, itemID: string): Promise<void> {
  await client.query(`
    DELETE FROM supadrive_branch_tombstones
    WHERE file_space_id = $1 AND branch_id = $2 AND item_id = $3
  `, [fileSpaceID, branchID, itemID]);
}

export async function deleteMaxByItemForSpace(client: Queryable, fileSpaceID: string): Promise<Map<string, number>> {
  const deleteRows = (await client.query<{ item_id: string; revision: number | string }>(`
    SELECT item_id, revision FROM supadrive_file_space_changes
    WHERE file_space_id = $1 AND operation = 'delete'
  `, [fileSpaceID])).rows;
  const deleteMaxByItem = new Map<string, number>();
  for (const row of deleteRows) {
    const rev = Number(row.revision);
    const prev = deleteMaxByItem.get(row.item_id);
    if (prev === undefined || rev > prev) deleteMaxByItem.set(row.item_id, rev);
  }
  return deleteMaxByItem;
}

export async function effectiveItemsForBranch(
  client: Queryable,
  fileSpaceID: string,
  branchID: string,
  leafOverrideCutoff?: number,
): Promise<FileSpaceItem[]> {
  const activeBranches = await activeBranchesForSpace(client, fileSpaceID);
  if (!activeBranches.has(branchID)) {
    return (await client.query<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND branch_id = $2 AND deleted_at IS NULL
      ORDER BY id
    `, [fileSpaceID, branchID])).rows.map(fileSpaceItemFromRow);
  }
  const chain = branchAncestorChain(activeBranches, branchID);
  const versionRows = (await client.query<FileVersionRow>(`
    SELECT ${fileVersionColumns}
    FROM supadrive_file_versions
    WHERE file_space_id = $1
  `, [fileSpaceID])).rows.map(fileVersionFromRow);
  const versionsByBranch = new Map<string, FileVersionEntry[]>();
  for (const v of versionRows) {
    const list = versionsByBranch.get(v.branchID) ?? [];
    list.push(v);
    versionsByBranch.set(v.branchID, list);
  }
  const tombstoneRows = (await client.query<{
    file_space_id: string;
    branch_id: string;
    item_id: string;
    deleted_at: Date | string;
    revision: number | string;
  }>(`
    SELECT file_space_id, branch_id, item_id, deleted_at, revision
    FROM supadrive_branch_tombstones
    WHERE file_space_id = $1
  `, [fileSpaceID])).rows;
  const tombstonesByBranch = new Map<string, BranchTombstone[]>();
  for (const row of tombstoneRows) {
    const t: BranchTombstone = {
      fileSpaceID: row.file_space_id,
      branchID: row.branch_id,
      itemID: row.item_id,
      deletedAt: iso(row.deleted_at),
      revision: Number(row.revision),
    };
    const list = tombstonesByBranch.get(t.branchID) ?? [];
    list.push(t);
    tombstonesByBranch.set(t.branchID, list);
  }
  const deleteRows = (await client.query<{ item_id: string; revision: number | string }>(`
    SELECT item_id, revision FROM supadrive_file_space_changes
    WHERE file_space_id = $1 AND operation = 'delete'
  `, [fileSpaceID])).rows;
  const deleteRevisionsByItem = new Map<string, number[]>();
  for (const row of deleteRows) {
    const list = deleteRevisionsByItem.get(row.item_id) ?? [];
    list.push(Number(row.revision));
    deleteRevisionsByItem.set(row.item_id, list);
  }
  const originRows = (await client.query<{ id: string; origin_item_id: string | null }>(`
    SELECT id, origin_item_id FROM supadrive_file_space_items WHERE file_space_id = $1
  `, [fileSpaceID])).rows;
  const originByItemID = new Map<string, string | null>();
  for (const row of originRows) {
    originByItemID.set(row.id, row.origin_item_id);
  }
  const liveItemsForLeaf = (await client.query<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items
    WHERE file_space_id = $1 AND branch_id = $2 AND deleted_at IS NULL
  `, [fileSpaceID, branchID])).rows.map(fileSpaceItemFromRow);

  return resolveEffectiveItems({
    chain,
    ...(leafOverrideCutoff === undefined ? {} : { leafOverrideCutoff }),
    versionsByBranch,
    liveItemsForLeaf,
    tombstonesByBranch,
    deleteRevisionsByItem,
    originByItemID,
  });
}

export async function decrementVersionBlobRefs(
  client: Queryable,
  input: {
    fileSpaceID: string;
    teamID: string;
    storagePrefix: string;
    versionsToRemove: FileVersionEntry[];
    reason: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<void> {
  if (input.versionsToRemove.length === 0) return;
  const decrements = new Map<string, number>();
  const versionIDByKey = new Map<string, string | undefined>();
  for (const v of input.versionsToRemove) {
    await client.query(`DELETE FROM supadrive_file_versions WHERE id = $1`, [v.id]);
    for (const { key } of collectItemObjectKeys(v)) {
      decrements.set(key, (decrements.get(key) ?? 0) + 1);
      if (v.objectKey === key && v.objectVersionID) versionIDByKey.set(key, v.objectVersionID);
    }
  }
  const unreferenced: Array<{ key: string; versionID?: string }> = [];
  for (const [key, count] of decrements) {
    const existing = (await client.query<{ ref_count: number | string }>(`
      SELECT ref_count FROM supadrive_blobs WHERE file_space_id = $1 AND object_key = $2
    `, [input.fileSpaceID, key])).rows[0];
    if (existing) {
      const nextCount = Math.max(0, Number(existing.ref_count) - count);
      if (nextCount === 0) {
        await client.query(`DELETE FROM supadrive_blobs WHERE file_space_id = $1 AND object_key = $2`, [input.fileSpaceID, key]);
        unreferenced.push({ key, versionID: versionIDByKey.get(key) });
      } else {
        await client.query(`
          UPDATE supadrive_blobs SET ref_count = $3 WHERE file_space_id = $1 AND object_key = $2
        `, [input.fileSpaceID, key, nextCount]);
      }
    } else {
      unreferenced.push({ key, versionID: versionIDByKey.get(key) });
    }
  }
  if (unreferenced.length > 0) {
    await recordGarbageObjectKeys(client, {
      fileSpaceID: input.fileSpaceID,
      teamID: input.teamID,
      storagePrefix: input.storagePrefix,
      references: unreferenced,
      reason: input.reason,
      now: input.now,
      storage: input.storage,
    });
  }
}

export async function sweepOrphanedVersions(
  client: Queryable,
  input: {
    fileSpaceID: string;
    teamID: string;
    storagePrefix: string;
    reason: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<void> {
  const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
  const existingItems = new Set((await client.query<{ id: string }>(`
    SELECT id FROM supadrive_file_space_items WHERE file_space_id = $1
  `, [input.fileSpaceID])).rows.map((r) => r.id));
  const deleteMaxByItem = await deleteMaxByItemForSpace(client, input.fileSpaceID);
  const allVersions = (await client.query<FileVersionRow>(`
    SELECT ${fileVersionColumns}
    FROM supadrive_file_versions
    WHERE file_space_id = $1
  `, [input.fileSpaceID])).rows.map(fileVersionFromRow);
  const versionsToRemove = selectVersionsToRemove({
    allVersions,
    activeBranches,
    deleteMaxByItem,
    shouldConsider: (itemID) => !existingItems.has(itemID),
  });
  await decrementVersionBlobRefs(client, { ...input, versionsToRemove });
}

export async function refreshedUploadingReplay(
  client: Queryable,
  fileSpaceID: string,
  result: CommittedItemMutation | UploadingItemMutation,
): Promise<CommittedItemMutation | UploadingItemMutation> {
  if (result.status !== "uploading" || !result.upload.progressive) return result;
  const row = (await client.query<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
  `, [result.item.id, fileSpaceID])).rows[0];
  if (!row) return result;
  return { ...result, item: fileSpaceItemFromRow(row) };
}

export async function requireItem(client: Queryable, fileSpaceID: string, itemID: string): Promise<FileSpaceItem> {
  const row = (await client.query<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2 AND deleted_at IS NULL
  `, [itemID, fileSpaceID])).rows[0];
  if (!row) throw new Error("item not found");
  return fileSpaceItemFromRow(row);
}

export async function currentRevision(client: Queryable, fileSpaceID: string): Promise<number> {
  return Number((await client.query<{ revision: number | string }>(`
    SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
  `, [fileSpaceID])).rows[0]?.revision ?? 0);
}

export async function requireRevision(client: Queryable, fileSpaceID: string, baseRevision: number): Promise<void> {
  const revision = await currentRevision(client, fileSpaceID);
  if (revision !== baseRevision) throw new FileSpaceConflictError(revision);
}

export async function advanceRevision(client: Queryable, fileSpaceID: string, baseRevision: number, revision: number): Promise<void> {
  const result = await client.query(`
    UPDATE supadrive_file_space_revisions SET revision = $3
    WHERE file_space_id = $1 AND revision = $2
  `, [fileSpaceID, baseRevision, revision]);
  if (result.rowCount !== 1) throw new FileSpaceConflictError(await currentRevision(client, fileSpaceID));
}

export async function readIdempotency<T>(client: Queryable, fileSpaceID: string, key: string, operation: string, fingerprint: string): Promise<T | null> {
  const row = (await client.query<{ operation: string; request_fingerprint: string; result: T }>(`
    SELECT operation, request_fingerprint, result FROM supadrive_file_space_idempotency
    WHERE file_space_id = $1 AND idempotency_key = $2
  `, [fileSpaceID, key])).rows[0];
  if (!row) return null;
  if (row.operation !== operation || row.request_fingerprint !== fingerprint) throw new Error("idempotency key already used");
  return row.result;
}

export async function insertIdempotency(client: Queryable, fileSpaceID: string, key: string, operation: string, fingerprint: string, result: unknown): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_idempotency (file_space_id, idempotency_key, operation, request_fingerprint, result)
    VALUES ($1, $2, $3, $4, $5)
  `, [fileSpaceID, key, operation, fingerprint, JSON.stringify(result)]);
}

export async function insertChange(client: Queryable, fileSpaceID: string, change: FileSpaceChange): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_changes (file_space_id, revision, operation, item_id, item)
    VALUES ($1, $2, $3, $4, $5)
  `, [fileSpaceID, change.revision, change.operation, change.itemID, change.item ? JSON.stringify(change.item) : null]);
}

export async function isDescendant(client: Queryable, fileSpaceID: string, itemID: string | null, ancestorID: string): Promise<boolean> {
  let currentID = itemID;
  while (currentID) {
    if (currentID === ancestorID) return true;
    const row = (await client.query<{ parent_item_id: string | null }>(`
      SELECT parent_item_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [currentID, fileSpaceID])).rows[0];
    if (!row) return false;
    currentID = row.parent_item_id;
  }
  return false;
}

export async function recordGarbageCandidates(
  client: Queryable,
  fileSpaceID: string,
  item: FileSpaceItem,
  reason: string,
  now: Date,
  storage: StorageDefaults,
  teamID?: string,
): Promise<void> {
  const location = (await client.query<{ team_id: string; workspace_id: string }>(`
    SELECT team_id, workspace_id FROM supadrive_file_spaces WHERE id = $1
  `, [fileSpaceID])).rows[0];
  if (!location || (teamID !== undefined && location.team_id !== teamID)) return;
  await recordGarbageObjectKeys(client, {
    fileSpaceID,
    teamID: location.team_id,
    storagePrefix: joinPrefix(storage.prefix, location.team_id, location.workspace_id, fileSpaceID),
    references: itemObjectReferences(item),
    reason,
    now,
    storage,
  });
}

export async function objectKeyHasReference(client: Queryable, fileSpaceID: string, objectKey: string): Promise<boolean> {
  if ((await client.query(`
    SELECT 1 FROM supadrive_file_space_items WHERE file_space_id = $1 AND object_key = $2 LIMIT 1
  `, [fileSpaceID, objectKey])).rows[0]) {
    return true;
  }
  if ((await client.query(`
    SELECT 1 FROM supadrive_file_versions WHERE file_space_id = $1 AND object_key = $2 LIMIT 1
  `, [fileSpaceID, objectKey])).rows[0]) {
    return true;
  }
  if ((await client.query(`
    SELECT 1 FROM supadrive_blobs WHERE file_space_id = $1 AND object_key = $2 AND ref_count > 0 LIMIT 1
  `, [fileSpaceID, objectKey])).rows[0]) {
    return true;
  }
  const uploads = (await client.query<{ upload: PendingFileUpload }>(`
    SELECT upload FROM supadrive_file_space_uploads WHERE file_space_id = $1
  `, [fileSpaceID])).rows;
  if (uploads.some(({ upload }) => pendingUploadObjectKeys(upload).includes(objectKey))) {
    return true;
  }
  if (/\.chunk-\d{6}$/.test(objectKey)) {
    const chunkedItems = (await client.query<{ chunks: Array<Record<string, unknown>> | null }>(`
      SELECT chunks FROM supadrive_file_space_items WHERE file_space_id = $1 AND chunk_size_bytes IS NOT NULL
    `, [fileSpaceID])).rows;
    if (chunkedItems.some((item) => (item.chunks ?? []).some((chunk) => chunk.key === objectKey))) {
      return true;
    }
    const chunkedVersions = (await client.query<{ chunks: Array<Record<string, unknown>> | null }>(`
      SELECT chunks FROM supadrive_file_versions WHERE file_space_id = $1 AND chunks IS NOT NULL
    `, [fileSpaceID])).rows;
    if (chunkedVersions.some((version) => (version.chunks ?? []).some((chunk) => chunk.key === objectKey))) {
      return true;
    }
  }
  return false;
}

export async function recordGarbageObjectKeys(
  client: Queryable,
  input: {
    fileSpaceID: string;
    teamID: string;
    storagePrefix: string;
    references: Array<{ key: string; versionID?: string }>;
    reason: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<void> {
  for (const reference of input.references) {
    if (!isObjectKeyUnderPrefix(reference.key, input.storagePrefix)) continue;
    if (await objectKeyHasReference(client, input.fileSpaceID, reference.key)) continue;
    await client.query(`
      INSERT INTO supadrive_file_space_garbage_candidates (
        file_space_id, team_id, object_key, object_version_id, reason, unreferenced_at,
        bucket, region, endpoint_url, storage_prefix, attempts, next_attempt_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $6)
      ON CONFLICT (file_space_id, object_key, object_version_id) DO NOTHING
    `, [
      input.fileSpaceID,
      input.teamID,
      reference.key,
      reference.versionID ?? "",
      input.reason,
      input.now.toISOString(),
      input.storage.bucket,
      input.storage.region,
      input.storage.endpointURL ?? null,
      input.storagePrefix,
    ]);
  }
}

async function computeTeamUsage(client: Queryable, teamID: string): Promise<number> {
  const usedRow = (await client.query<{ bytes: number | string }>(`
    SELECT coalesce(sum(used_bytes), 0) AS bytes FROM supadrive_file_spaces WHERE team_id = $1
  `, [teamID])).rows[0];
  let committed = Number(usedRow?.bytes ?? 0);
  const uploads = (await client.query<{ item_id: string | null; reserved_bytes: number | string }>(`
    SELECT item_id, reserved_bytes FROM supadrive_file_space_uploads
    WHERE team_id = $1 AND reserved_bytes > 0
  `, [teamID])).rows;
  if (uploads.length > 0) {
    const reservedItemIDs = uploads.map((row) => row.item_id).filter((id): id is string => id !== null);
    if (reservedItemIDs.length > 0) {
      const reservedRow = (await client.query<{ bytes: number | string }>(`
        SELECT coalesce(sum(size_bytes), 0) AS bytes
        FROM supadrive_file_space_items
        WHERE id = ANY($1::text[]) AND kind = 'file'
      `, [reservedItemIDs])).rows[0];
      committed -= Number(reservedRow?.bytes ?? 0);
    }
    const pending = uploads.reduce((total, row) => total + Number(row.reserved_bytes), 0);
    return committed + pending;
  }
  return committed;
}

export async function requireTeamQuota(client: Queryable, teamID: string, reservationBytes: number, now: Date, storage: StorageDefaults): Promise<void> {
  const expired = (await client.query<{ id: string; file_space_id: string; upload: PendingFileUpload }>(`
    SELECT id, file_space_id, upload FROM supadrive_file_space_uploads
    WHERE team_id = $1 AND expires_at <= $2
  `, [teamID, now.toISOString()])).rows;
  for (const row of expired) {
    const deletedUpload = await client.query(`DELETE FROM supadrive_file_space_uploads WHERE id = $1 RETURNING id`, [row.id]);
    if (deletedUpload.rowCount !== 1) continue;
    const fileSpace = (await client.query<{ team_id: string; workspace_id: string }>(`
      SELECT team_id, workspace_id FROM supadrive_file_spaces WHERE id = $1
    `, [row.file_space_id])).rows[0];
    if (fileSpace?.team_id === teamID) {
      const references = pendingUploadObjectKeys(row.upload).map((key) => ({ key }));
      await recordGarbageObjectKeys(client, {
        fileSpaceID: row.file_space_id,
        teamID,
        storagePrefix: joinPrefix(storage.prefix, teamID, fileSpace.workspace_id, row.file_space_id),
        references,
        reason: "abandoned",
        now,
        storage,
      });
    }
    if (isWholeFileCreateUpload(row.upload)) {
      const deleted = (await client.query<{ size_bytes: number | string | null }>(`
        DELETE FROM supadrive_file_space_items
        WHERE id = $1 AND file_space_id = $2 AND upload_status = 'uploading' AND deleted_at IS NULL
        RETURNING size_bytes
      `, [row.upload.item.id, row.file_space_id])).rows;
      const removedBytes = deleted.reduce((total, item) => total + Number(item.size_bytes ?? 0), 0);
      await adjustFileSpaceUsedBytes(client, row.file_space_id, -removedBytes);
    }
  }
  const team = (await client.query<{ quota_bytes: number | string }>(`
    SELECT quota_bytes FROM supadrive_teams WHERE id = $1
  `, [teamID])).rows[0];
  if (!team) throw new Error("team not found");
  const quotaBytes = Number(team.quota_bytes);
  let used = await computeTeamUsage(client, teamID);
  if (used + reservationBytes * 2 > quotaBytes * 0.9) {
    const locked = (await client.query<{ quota_bytes: number | string }>(`
      SELECT quota_bytes FROM supadrive_teams WHERE id = $1 FOR UPDATE
    `, [teamID])).rows[0];
    if (!locked) throw new Error("team not found");
    used = await computeTeamUsage(client, teamID);
    if (used + reservationBytes > Number(locked.quota_bytes)) {
      throw new Error("team storage quota exceeded");
    }
  }
}

export async function activeFileLocks(
  client: Queryable,
  scope: { fileSpaceID: string; branchID: string; itemID: string; now: Date },
): Promise<FileLockRecord[]> {
  await client.query(`
    DELETE FROM supadrive_file_locks
    WHERE file_space_id = $1 AND branch_id = $2 AND item_id = $3 AND expires_at <= $4
  `, [scope.fileSpaceID, scope.branchID, scope.itemID, scope.now.toISOString()]);
  const rows = (await client.query<FileLockRow>(`
    SELECT ${fileLockColumns}
    FROM supadrive_file_locks
    WHERE file_space_id = $1 AND branch_id = $2 AND item_id = $3
    ORDER BY range_start ASC, owner_id ASC
  `, [scope.fileSpaceID, scope.branchID, scope.itemID])).rows;
  return rows.map(fileLockFromRow);
}
