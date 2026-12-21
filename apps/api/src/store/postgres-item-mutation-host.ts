import type { FileSpaceItem } from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";
import type { StorageDefaults } from "./account-store.js";
import type { FileSpaceItemMutationHost } from "./file-space-item-mutations.js";
import { DEFAULT_BRANCH_ID, itemNameKey, type CommittedItemMutation, type PendingFileUpload, type UploadingItemMutation } from "./file-space-store.js";
import {
  fileSpaceItemColumns,
  fileSpaceItemFromRow,
  prefixedID,
  type FileSpaceItemRow,
} from "./postgres-account-rows.js";
import {
  advanceRevision,
  currentRevision,
  deleteTombstone,
  effectiveItemsForBranch,
  insertChange,
  insertFileSpaceItem,
  insertIdempotency,
  insertTombstone,
  isDescendant,
  readIdempotency,
  recordGarbageCandidates,
  refreshedUploadingReplay,
  registerVersion,
  requireItem,
  requireTeamQuota,
  setBranchHead,
  updateStoredItem,
} from "./postgres-item-storage.js";

export function postgresItemMutationHost(
  client: Queryable,
  scope: { fileSpaceID: string; teamID: string; now: Date; storage: StorageDefaults; caseSensitive: boolean },
): FileSpaceItemMutationHost {
  return {
    replay: (operation, key, fingerprint) => readIdempotency(client, scope.fileSpaceID, key, operation, fingerprint),
    saveIdempotency: (operation, key, fingerprint, result) =>
      insertIdempotency(client, scope.fileSpaceID, key, operation, fingerprint, result),
    async updateIdempotencyResult(idempotencyKey, result) {
      await client.query(`
        UPDATE supadrive_file_space_idempotency SET result = $3
        WHERE file_space_id = $1 AND idempotency_key = $2
      `, [scope.fileSpaceID, idempotencyKey, JSON.stringify(result)]);
    },
    async currentRevision(options) {
      if (options?.lock) {
        return Number((await client.query<{ revision: number | string }>(`
          SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1 FOR UPDATE
        `, [scope.fileSpaceID])).rows[0]?.revision ?? 0);
      }
      return currentRevision(client, scope.fileSpaceID);
    },
    async advanceRevision(from) {
      const revision = from + 1;
      await advanceRevision(client, scope.fileSpaceID, from, revision);
      return revision;
    },
    async requireParentFolder(parentItemID, options) {
      if (!parentItemID) {
        return;
      }
      const parent = (await client.query<{ kind: string }>(`
        SELECT kind FROM supadrive_file_space_items
        WHERE id = $1 AND file_space_id = $2 AND deleted_at IS NULL
      `, [parentItemID, scope.fileSpaceID])).rows[0];
      if (!parent) {
        throw new Error(options?.missingError ?? "parent folder not found");
      }
      if (parent.kind !== "folder") {
        throw new Error("parent folder not found");
      }
    },
    // Create/update collisions are the unique index, not a preflight 409.
    requireUniqueSiblingName: async () => {},
    async findSiblingByName(parentItemID, name, excludingItemID, branchID = DEFAULT_BRANCH_ID, nameKey) {
      const row = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND branch_id = $2 AND coalesce(parent_item_id, '') = coalesce($3, '')
          AND name_key = $4 AND deleted_at IS NULL AND ($5::text IS NULL OR id <> $5)
        LIMIT 1
        FOR UPDATE
      `, [scope.fileSpaceID, branchID, parentItemID, nameKey ?? itemNameKey(name, scope.caseSensitive), excludingItemID ?? null])).rows[0];
      return row ? fileSpaceItemFromRow(row) : null;
    },
    requireTeamQuota: (bytes) => requireTeamQuota(client, scope.teamID, bytes, scope.now, scope.storage),
    releaseQuotaHold: async () => {},
    newPrefixedID: (kind) => prefixedID(kind),
    requireItem: (itemID) => requireItem(client, scope.fileSpaceID, itemID),
    insertItem: (item, nameKey) => insertFileSpaceItem(client, item, scope.caseSensitive, nameKey),
    updateItem: (item, nameKey) => updateStoredItem(client, item, scope.caseSensitive, nameKey),
    async saveUpload(upload, mode) {
      const params = [
        upload.id,
        scope.fileSpaceID,
        JSON.stringify(upload),
        scope.teamID,
        upload.expiresAt,
        upload.reservedBytes,
        upload.item.id,
      ];
      if (mode === "insert") {
        await client.query(`
          INSERT INTO supadrive_file_space_uploads (id, file_space_id, upload, team_id, expires_at, reserved_bytes, item_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, params);
        return;
      }
      if (mode === "update") {
        await client.query(`
          UPDATE supadrive_file_space_uploads
          SET upload = $3, team_id = $4, expires_at = $5, reserved_bytes = $6, item_id = $7
          WHERE id = $1 AND file_space_id = $2
        `, params);
        return;
      }
      await client.query(`
        INSERT INTO supadrive_file_space_uploads (id, file_space_id, upload, team_id, expires_at, reserved_bytes, item_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO UPDATE SET
          upload = EXCLUDED.upload,
          team_id = EXCLUDED.team_id,
          expires_at = EXCLUDED.expires_at,
          reserved_bytes = EXCLUDED.reserved_bytes,
          item_id = EXCLUDED.item_id
      `, params);
    },
    async deleteUpload(uploadID) {
      await client.query(`DELETE FROM supadrive_file_space_uploads WHERE id = $1`, [uploadID]);
    },
    async requireUpload(uploadID) {
      const row = (await client.query<{ upload: PendingFileUpload }>(`
        SELECT upload FROM supadrive_file_space_uploads WHERE id = $1 AND file_space_id = $2
      `, [uploadID, scope.fileSpaceID])).rows[0];
      if (!row) {
        throw new Error("upload not found");
      }
      return row.upload;
    },
    appendChange: (change) => insertChange(client, scope.fileSpaceID, change),
    refreshedUploadingReplay: (result: CommittedItemMutation | UploadingItemMutation) =>
      refreshedUploadingReplay(client, scope.fileSpaceID, result),
    async clearGarbageCandidate(objectKey) {
      const candidates = (await client.query<{ claim_token: string | null; completed_at: Date | string | null; attempts: number | string }>(`
        SELECT claim_token, completed_at, attempts
        FROM supadrive_file_space_garbage_candidates
        WHERE file_space_id = $1 AND object_key = $2
        FOR UPDATE
      `, [scope.fileSpaceID, objectKey])).rows;
      if (candidates.some((candidate) => candidate.completed_at || candidate.claim_token || Number(candidate.attempts) > 0)) {
        throw new Error("upload object is no longer available");
      }
      await client.query(`
        DELETE FROM supadrive_file_space_garbage_candidates
        WHERE file_space_id = $1 AND object_key = $2 AND completed_at IS NULL AND claim_token IS NULL
      `, [scope.fileSpaceID, objectKey]);
    },
    recordGarbage: (item, reason) => recordGarbageCandidates(client, scope.fileSpaceID, item, reason, scope.now, scope.storage, scope.teamID),
    isDescendant: (parentItemID, folderID) => isDescendant(client, scope.fileSpaceID, parentItemID, folderID),
    async hasLiveChildren(itemID) {
      return Boolean((await client.query(`
        SELECT 1 FROM supadrive_file_space_items WHERE parent_item_id = $1 AND deleted_at IS NULL LIMIT 1
      `, [itemID])).rows[0]);
    },
    async trashItem(itemID, deletedAt) {
      await client.query(`UPDATE supadrive_file_space_items SET deleted_at = $2 WHERE id = $1`, [itemID, deletedAt]);
    },
    async requireTrashedItem(itemID) {
      const row = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2 AND deleted_at IS NOT NULL
        FOR UPDATE
      `, [itemID, scope.fileSpaceID])).rows[0];
      if (!row) {
        throw new Error("item not found");
      }
      return fileSpaceItemFromRow(row);
    },
    async restoreItem(item: FileSpaceItem) {
      const collision = (await client.query(`
        SELECT 1 FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND branch_id = $2 AND coalesce(parent_item_id, '') = coalesce($3, '')
          AND name_key = $4 AND deleted_at IS NULL AND id <> $5 LIMIT 1
      `, [scope.fileSpaceID, item.branchID ?? DEFAULT_BRANCH_ID, item.parentItemID, itemNameKey(item.name, scope.caseSensitive), item.id])).rows[0];
      if (collision) {
        throw new Error("resource already exists");
      }
      const result = await client.query(`UPDATE supadrive_file_space_items
        SET deleted_at = NULL, version = $2
        WHERE id = $1 AND file_space_id = $3 AND deleted_at IS NOT NULL`, [
        item.id,
        item.version,
        scope.fileSpaceID,
      ]);
      if (result.rowCount !== 1) throw new Error("item not found");
    },
    registerVersion: async (item, revision) => {
      await registerVersion(client, item, revision, scope.now);
    },
    setBranchHead: (branchID, revision) => setBranchHead(client, scope.fileSpaceID, branchID, revision),
    insertTombstone: (branchID, itemID, deletedAt, revision) =>
      insertTombstone(client, scope.fileSpaceID, branchID, itemID, deletedAt, revision),
    deleteTombstone: (branchID, itemID) => deleteTombstone(client, scope.fileSpaceID, branchID, itemID),
    effectiveItems: (branchID) => effectiveItemsForBranch(client, scope.fileSpaceID, branchID),
    async inodeSiblings(branchID, inodeID) {
      if (branchID === DEFAULT_BRANCH_ID) {
        return (await client.query<FileSpaceItemRow>(`
          SELECT ${fileSpaceItemColumns}
          FROM supadrive_file_space_items
          WHERE file_space_id = $1 AND branch_id = $2 AND inode_id = $3 AND deleted_at IS NULL
        `, [scope.fileSpaceID, branchID, inodeID])).rows.map(fileSpaceItemFromRow);
      }
      return (await effectiveItemsForBranch(client, scope.fileSpaceID, branchID))
        .filter((item) => item.inodeID === inodeID && !item.deletedAt);
    },
  };
}
