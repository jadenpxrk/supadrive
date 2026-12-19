import { createHash, randomBytes } from "crypto";

import type { FileSpaceAccess } from "../contracts/account.js";
import type { BranchSummary, FileVersionEntry, LandBranchPreview, LandBranchResult } from "../contracts/branches.js";
import { branchSlugSchema } from "../contracts/branches.js";
import type {
  FileSpaceChange,
  FileSpaceItem,
  LegacyControlManifest,
} from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";
import { joinPrefix, type ResolvedFileSpaceItemLink, type StorageDefaults, type StorageGrantContext } from "./account-store.js";
import {
  branchAncestorChain,
  computeLandPlan,
  landPreview,
  isItemNeededByActiveChildBranches,
  itemFromVersion,
} from "./branch-logic.js";
import * as itemMutations from "./file-space-item-mutations.js";
import {
  BranchConflictError,
  DEFAULT_BRANCH_ID,
  countInodeLinks,
  itemNameKey,
  resolvePathsFromSnapshot,
  type CommittedItemMutation,
  type FileSpaceGarbageCandidate,
  type FileSpaceItemPage,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  type ResolvedFileSpacePaths,
} from "./file-space-store.js";
import { importLegacyItems } from "./memory-legacy-items.js";
import { postgresItemMutationHost } from "./postgres-item-mutation-host.js";
import { accessSatisfies, canManageTeam } from "./workspace-membership.js";
import {
  activeBranchesForSpace,
  adjustFileSpaceUsedBytes,
  currentRevision,
  decrementVersionBlobRefs,
  effectiveItemsForBranch,
  ensureMainBranch,
  fileSpaceItemColumns,
  fileSpaceItemFromRow,
  fileVersionColumns,
  fileVersionFromRow,
  insertChange,
  insertFileSpaceItem,
  insertIdempotency,
  insertTombstone,
  iso,
  objectKeyHasReference,
  prefixedID,
  readIdempotency,
  recordGarbageCandidates,
  registerVersion,
  requireItem,
  setBranchHead,
  sweepOrphanedVersions,
  updateStoredItem,
  type FileSpaceItemRow,
  type FileVersionRow,
} from "./postgres-account-rows.js";
import { PostgresFileSpaceUploads } from "./postgres-file-space-uploads.js";

export class PostgresFileSpaceItems extends PostgresFileSpaceUploads {
  async claimFileSpaceGarbageCandidates(input: {
    fileSpaceID?: string;
    limit?: number;
    now: Date;
    claimToken: string;
    claimExpiresAt: Date;
  }): Promise<FileSpaceGarbageCandidate[]> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
    return await this.database.transaction(async (client) => {
      const rows = (await client.query<{
        file_space_id: string;
        team_id: string;
        object_key: string;
        object_version_id: string;
        bucket: string;
        region: string;
        endpoint_url: string | null;
        storage_prefix: string;
        attempts: number | string;
        next_attempt_at: Date | string;
        claim_token: string;
        claim_expires_at: Date | string;
      }>(`
        WITH claimable AS (
          SELECT file_space_id, object_key, object_version_id
          FROM supadrive_file_space_garbage_candidates
          WHERE completed_at IS NULL
            AND team_id IS NOT NULL
            AND storage_prefix IS NOT NULL
            AND storage_prefix <> ''
            AND bucket IS NOT NULL
            AND bucket <> ''
            AND region IS NOT NULL
            AND region <> ''
            AND next_attempt_at <= $1
            AND (claim_expires_at IS NULL OR claim_expires_at <= $1)
            AND ($2::text IS NULL OR file_space_id = $2)
          ORDER BY next_attempt_at ASC, unreferenced_at ASC, object_key ASC
          LIMIT $3
          FOR UPDATE SKIP LOCKED
        )
        UPDATE supadrive_file_space_garbage_candidates AS candidate
        SET claim_token = $4, claim_expires_at = $5, attempts = candidate.attempts + 1
        FROM claimable
        WHERE candidate.file_space_id = claimable.file_space_id
          AND candidate.object_key = claimable.object_key
          AND candidate.object_version_id = claimable.object_version_id
        RETURNING candidate.file_space_id, candidate.team_id, candidate.object_key, candidate.object_version_id,
          candidate.bucket, candidate.region, candidate.endpoint_url, candidate.storage_prefix,
          candidate.attempts, candidate.next_attempt_at, candidate.claim_token, candidate.claim_expires_at
      `, [input.now.toISOString(), input.fileSpaceID ?? null, limit, input.claimToken, input.claimExpiresAt.toISOString()])).rows;
      const candidates: FileSpaceGarbageCandidate[] = [];
      for (const row of rows) {
        if (await objectKeyHasReference(client, row.file_space_id, row.object_key)) {
          await client.query(`
            DELETE FROM supadrive_file_space_garbage_candidates
            WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3 AND claim_token = $4
          `, [row.file_space_id, row.object_key, row.object_version_id, input.claimToken]);
          continue;
        }
        candidates.push(this.garbageCandidateFromRow(row));
      }
      return candidates;
    });
  }

  async retryFileSpaceGarbageCandidate(input: {
    candidate: FileSpaceGarbageCandidate;
    now: Date;
    error: string;
  }): Promise<void> {
    if (!input.candidate.claimToken) return;
    const delay = Math.min(60 * 60 * 1_000, 30 * 1_000 * 2 ** Math.min(input.candidate.attempts, 10));
    const nextAttemptAt = new Date(input.now.getTime() + delay).toISOString();
    await this.database.query(`
      UPDATE supadrive_file_space_garbage_candidates
      SET next_attempt_at = $4, last_error = $5, claim_token = NULL, claim_expires_at = NULL
      WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
        AND completed_at IS NULL AND claim_token = $6
    `, [input.candidate.fileSpaceID, input.candidate.objectKey, input.candidate.objectVersionID ?? "", nextAttemptAt, input.error.slice(0, 1_000), input.candidate.claimToken]);
  }

  async completeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    if (!input.claimToken) return;
    await this.database.query(`
      UPDATE supadrive_file_space_garbage_candidates
      SET completed_at = CURRENT_TIMESTAMP, claim_token = NULL, claim_expires_at = NULL
      WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
        AND completed_at IS NULL AND claim_token = $4
    `, [input.fileSpaceID, input.objectKey, input.objectVersionID ?? "", input.claimToken]);
  }

  async fileSpaceGarbageCandidates(input: { fileSpaceID?: string; limit?: number } = {}): Promise<FileSpaceGarbageCandidate[]> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
    const rows = (await this.database.query<{
      file_space_id: string;
      team_id: string;
      object_key: string;
      object_version_id: string;
      bucket: string;
      region: string;
      endpoint_url: string | null;
      storage_prefix: string;
      attempts: number | string;
      next_attempt_at: Date | string;
      claim_token: string | null;
      claim_expires_at: Date | string | null;
    }>(`
      SELECT file_space_id, team_id, object_key, object_version_id, bucket, region, endpoint_url,
        storage_prefix, attempts, next_attempt_at, claim_token, claim_expires_at
      FROM supadrive_file_space_garbage_candidates
      WHERE completed_at IS NULL AND team_id IS NOT NULL AND storage_prefix IS NOT NULL
        AND storage_prefix <> '' AND bucket IS NOT NULL AND bucket <> ''
        AND region IS NOT NULL AND region <> ''
        AND ($1::text IS NULL OR file_space_id = $1)
      ORDER BY next_attempt_at ASC, unreferenced_at ASC, object_key ASC
      LIMIT $2
    `, [input.fileSpaceID ?? null, limit])).rows;
    return rows.map((row) => this.garbageCandidateFromRow(row));
  }

  async removeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    await this.database.query(`
      DELETE FROM supadrive_file_space_garbage_candidates
      WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
        AND completed_at IS NULL AND claim_token IS NULL AND attempts = 0
    `, [input.fileSpaceID, input.objectKey, input.objectVersionID ?? ""]);
  }

  private garbageCandidateFromRow(row: {
    file_space_id: string;
    team_id: string;
    object_key: string;
    object_version_id: string;
    bucket: string;
    region: string;
    endpoint_url: string | null;
    storage_prefix: string;
    attempts: number | string;
    next_attempt_at: Date | string;
    claim_token?: string | null;
    claim_expires_at?: Date | string | null;
  }): FileSpaceGarbageCandidate {
    return {
      fileSpaceID: row.file_space_id,
      teamID: row.team_id,
      bucket: row.bucket,
      region: row.region,
      ...(row.endpoint_url ? { endpointURL: row.endpoint_url } : {}),
      storagePrefix: row.storage_prefix,
      objectKey: row.object_key,
      ...(row.object_version_id ? { objectVersionID: row.object_version_id } : {}),
      attempts: Number(row.attempts),
      nextAttemptAt: iso(row.next_attempt_at),
      ...(row.claim_token ? { claimToken: row.claim_token } : {}),
      ...(row.claim_expires_at ? { claimExpiresAt: iso(row.claim_expires_at) } : {}),
    };
  }

  private async queryInodeLinkCounts(client: Queryable, fileSpaceID: string, branchID: string, inodeIDs: string[]): Promise<Record<string, number>> {
    if (inodeIDs.length === 0) return {};
    const rows = (await client.query<{ inode_id: string; cnt: number | string }>(`
      SELECT inode_id, count(*) AS cnt
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND branch_id = $2 AND inode_id = ANY($3::text[]) AND deleted_at IS NULL
      GROUP BY inode_id
    `, [fileSpaceID, branchID, inodeIDs])).rows;
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.inode_id] = Number(row.cnt);
    return counts;
  }

  async bootstrapFileSpace(input: FileSpaceScopeInput & { manifest: LegacyControlManifest | null }): Promise<boolean> {
    const context = await this.storageGrantContext(input);
    const bootstrapped = await this.database.transaction(async (client) => {
      const state = (await client.query<{ revision: number | string; bootstrapped: boolean }>(`
        SELECT revision, bootstrapped FROM supadrive_file_space_revisions
        WHERE file_space_id = $1 FOR UPDATE
      `, [input.fileSpaceID])).rows[0];
      if (state?.bootstrapped) return null;
      const items = input.manifest ? importLegacyItems(input.fileSpaceID, input.manifest, () => {}) : [];
      for (const item of items) {
        await insertFileSpaceItem(client, item, Boolean(context.fileSpace.caseSensitive));
        await registerVersion(client, item, 0, input.now);
      }
      const nextRev = input.manifest?.revision ?? 0;
      await client.query(`
        UPDATE supadrive_file_space_revisions SET revision = $2, bootstrapped = true
        WHERE file_space_id = $1
      `, [input.fileSpaceID, nextRev]);
      await ensureMainBranch(client, input.fileSpaceID, context.fileSpace.createdBy, context.fileSpace.createdAt);
      await setBranchHead(client, input.fileSpaceID, DEFAULT_BRANCH_ID, nextRev);
      return nextRev;
    });
    if (bootstrapped === null) return false;
    this.recordLocalRevision(input.fileSpaceID, bootstrapped);
    return true;
  }

  async fileSpaceBootstrapState(input: FileSpaceScopeInput): Promise<{ bootstrapped: boolean; revision: number; publishedRevision: number }> {
    await this.storageGrantContext(input);
    return await this.readWithRevisionFence(input.fileSpaceID, async (db) => {
      const row = (await db.query<{ bootstrapped: boolean; revision: number | string; published_revision: number | string }>(`
        SELECT bootstrapped, revision, published_revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows[0];
      return { bootstrapped: row?.bootstrapped ?? false, revision: Number(row?.revision ?? 0), publishedRevision: Number(row?.published_revision ?? -1) };
    });
  }

  async markFileSpacePublished(input: FileSpaceScopeInput & { revision: number }): Promise<boolean> {
    await this.storageGrantContext(input);
    const result = await this.database.query(`
      UPDATE supadrive_file_space_revisions SET published_revision = $2
      WHERE file_space_id = $1 AND published_revision <= $2
    `, [input.fileSpaceID, input.revision]);
    return result.rowCount === 1;
  }

  async claimPriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string; request: import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema> }): Promise<{ status: "new" | "replay"; requests: Array<import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema>> }> {
    await this.storageGrantContext(input);
    return await this.database.transaction(async (client) => {
      const existing = await readIdempotency<{ status: string }>(client, input.fileSpaceID, input.idempotencyKey, "publish-priority", input.requestFingerprint);
      if (existing) return { status: "replay", requests: (await client.query<{ request: typeof input.request }>(`SELECT request FROM supadrive_file_space_priority_requests WHERE file_space_id = $1 ORDER BY created_at`, [input.fileSpaceID])).rows.map((row) => row.request) };
      await insertIdempotency(client, input.fileSpaceID, input.idempotencyKey, "publish-priority", input.requestFingerprint, { status: "published", idempotencyKey: input.idempotencyKey });
      await client.query(`INSERT INTO supadrive_file_space_priority_requests (file_space_id, request_id, request, created_at)
        VALUES ($1, $2, $3, $4) ON CONFLICT (file_space_id, request_id) DO UPDATE SET request = EXCLUDED.request`,
      [input.fileSpaceID, input.request.requestID, JSON.stringify(input.request), input.now.toISOString()]);
      return { status: "new", requests: (await client.query<{ request: typeof input.request }>(`SELECT request FROM supadrive_file_space_priority_requests WHERE file_space_id = $1 ORDER BY created_at`, [input.fileSpaceID])).rows.map((row) => row.request) };
    });
  }

  async releasePriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<void> {
    await this.database.query(`DELETE FROM supadrive_file_space_idempotency
      WHERE file_space_id = $1 AND idempotency_key = $2 AND operation = 'publish-priority' AND request_fingerprint = $3`,
    [input.fileSpaceID, input.idempotencyKey, input.requestFingerprint]);
  }

  async assertItemWrite(input: FileSpaceScopeInput & { itemID: string | null }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
  }

  async updateFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    name?: string; mode?: number; parentItemID?: string | null; modifiedAt: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    if (context.principalKind === "access_key") {
      if (context.accessKeyAccess !== "write") throw new Error("forbidden");
    } else {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
      if (input.parentItemID !== undefined) {
        await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.parentItemID);
      }
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.updateFileSpaceItem(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async linkFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; parentItemID: string | null; name: string; nameKey?: string;
    idempotencyKey: string; modifiedAt: string; requestFingerprint: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.parentItemID);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.linkFileSpaceItem(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async renameFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; targetParentItemID: string | null; targetName: string; replace: boolean;
    idempotencyKey: string; modifiedAt: string; requestFingerprint: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    if (context.principalKind === "access_key") {
      if (context.accessKeyAccess !== "write") throw new Error("forbidden");
    } else {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.targetParentItemID);
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.renameFileSpaceItem(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async deleteFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<{ status: "committed"; itemID: string; revision: number }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    if (context.principalKind === "access_key") {
      if (context.accessKeyAccess !== "write") throw new Error("forbidden");
    } else {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.deleteFileSpaceItem(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async restoreFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.restoreFileSpaceItem(postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }), input),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async fileSpaceTrash(input: FileSpaceScopeInput): Promise<FileSpaceSnapshot> {
    await this.storageGrantContext(input);
    return await this.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
      const revision = await currentRevision(client, input.fileSpaceID);
      const items = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND deleted_at IS NOT NULL
        ORDER BY deleted_at DESC, id
      `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
      return { revision, items };
    }));
  }

  async emptyFileSpaceTrash(input: FileSpaceScopeInput): Promise<{ removed: number }> {
    await this.storageGrantContext(input);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return await this.database.transaction(async (client) => {
      const trashed = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items WHERE file_space_id = $1 AND deleted_at IS NOT NULL
      `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
      // Children before parents: parent_item_id has no ON DELETE CASCADE.
      const trashedByID = new Map(trashed.map((item) => [item.id, item]));
      const depth = (item: FileSpaceItem): number => {
        let level = 0;
        let parentID = item.parentItemID;
        while (parentID && trashedByID.has(parentID)) {
          level += 1;
          parentID = trashedByID.get(parentID)!.parentItemID;
        }
        return level;
      };
      const ordered = [...trashed].sort((left, right) => depth(right) - depth(left));
      const deleted: FileSpaceItem[] = [];
      for (const item of ordered) {
        const result = await client.query<{ id: string }>(`
          DELETE FROM supadrive_file_space_items
          WHERE id = $1 AND file_space_id = $2 AND deleted_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM supadrive_file_space_items child
              WHERE child.file_space_id = $2 AND child.parent_item_id = $1 AND child.deleted_at IS NULL
            )
          RETURNING id
        `, [item.id, input.fileSpaceID]);
        if (result.rows[0]) deleted.push(item);
      }
      const removedBytes = deleted
        .filter((item) => item.kind === "file")
        .reduce((total, item) => total + (item.sizeBytes ?? 0), 0);
      await adjustFileSpaceUsedBytes(client, input.fileSpaceID, -removedBytes);
      const storagePrefix = joinPrefix(storage.prefix, input.teamID, input.workspaceID, input.fileSpaceID);
      const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
      const deleteRows = (await client.query<{ item_id: string; revision: number | string }>(`
        SELECT item_id, revision FROM supadrive_file_space_changes
        WHERE file_space_id = $1 AND operation = 'delete'
      `, [input.fileSpaceID])).rows;
      const deleteMaxByItem = new Map<string, number>();
      for (const row of deleteRows) {
        const rev = Number(row.revision);
        const prev = deleteMaxByItem.get(row.item_id);
        if (prev === undefined || rev > prev) deleteMaxByItem.set(row.item_id, rev);
      }
      const deletedIDs = new Set(deleted.map((item) => item.id));
      const allVersions = (await client.query<FileVersionRow>(`
        SELECT ${fileVersionColumns} FROM supadrive_file_versions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows.map(fileVersionFromRow);
      const minRevByItem = new Map<string, number>();
      for (const v of allVersions) {
        const prev = minRevByItem.get(v.itemID);
        if (prev === undefined || v.revision < prev) minRevByItem.set(v.itemID, v.revision);
      }
      const versionsToRemove = allVersions.filter((v) => {
        if (!deletedIDs.has(v.itemID)) return false;
        return !isItemNeededByActiveChildBranches({
          branches: activeBranches,
          itemBranchID: v.branchID,
          itemMinRevision: minRevByItem.get(v.itemID) ?? v.revision,
          itemDeleteRevision: deleteMaxByItem.get(v.itemID) ?? null,
        });
      });
      await decrementVersionBlobRefs(client, {
        fileSpaceID: input.fileSpaceID,
        teamID: input.teamID,
        storagePrefix,
        versionsToRemove,
        reason: "deleted",
        now: input.now,
        storage,
      });
      const remainingVersionItemIDs = new Set(
        allVersions.filter((v) => !versionsToRemove.some((r) => r.id === v.id)).map((v) => v.itemID),
      );
      const removedVersionItemIDs = new Set(versionsToRemove.map((v) => v.itemID));
      for (const item of deleted) {
        if (remainingVersionItemIDs.has(item.id) || removedVersionItemIDs.has(item.id)) continue;
        await recordGarbageCandidates(client, input.fileSpaceID, item, "deleted", input.now, storage, input.teamID);
      }
      return { removed: deleted.length };
    });
  }

  async fileSpaceChanges(input: FileSpaceScopeInput & { after: number; limit: number }): Promise<{ revision: number; changes: FileSpaceChange[]; hasMore: boolean; snapshotRequired?: boolean }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return await this.readWithRevisionFence(input.fileSpaceID, async (db) => {
      const revision = await currentRevision(db, input.fileSpaceID);
      if (!context.fullSpaceAccess) return { revision, changes: [], hasMore: false, snapshotRequired: true };
      const rows = (await db.query<{ revision: number | string; operation: "upsert" | "delete"; item_id: string; item: FileSpaceItem | null }>(`
        SELECT revision, operation, item_id, item FROM supadrive_file_space_changes
        WHERE file_space_id = $1 AND revision > $2 ORDER BY revision ASC LIMIT $3
      `, [input.fileSpaceID, input.after, input.limit + 1])).rows;
      return {
        revision,
        changes: rows.slice(0, input.limit).map((row) => ({ revision: Number(row.revision), operation: row.operation, itemID: row.item_id, ...(row.item ? { item: row.item } : {}) })),
        hasMore: rows.length > input.limit,
      };
    }, input.after);
  }

  async registerFileProviderPushToken(input: FileSpaceScopeInput & { deviceID: string; pushToken: string; environment: "sandbox" | "production" }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    if (context.appConfig.deviceID !== input.deviceID) throw new Error("device not authorized");
    await this.database.query(`
      INSERT INTO supadrive_file_provider_push_tokens (file_space_id, device_id, token, environment, updated_at)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (file_space_id, device_id)
      DO UPDATE SET token = EXCLUDED.token, environment = EXCLUDED.environment, updated_at = EXCLUDED.updated_at
    `, [input.fileSpaceID, input.deviceID, input.pushToken.toLowerCase(), input.environment, input.now.toISOString()]);
  }

  async fileProviderPushTokens(input: FileSpaceScopeInput): Promise<Array<{ deviceID: string; token: string; environment: "sandbox" | "production" }>> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return (await this.database.query<{ device_id: string; token: string; environment: "sandbox" | "production" }>(`
      SELECT device_id, token, environment
      FROM supadrive_file_provider_push_tokens
      WHERE file_space_id = $1
      ORDER BY device_id
    `, [input.fileSpaceID])).rows.map((row) => ({ deviceID: row.device_id, token: row.token, environment: row.environment }));
  }

  async fileSpaceSnapshot(input: FileSpaceScopeInput & { systemView?: boolean; branchID?: string }): Promise<FileSpaceSnapshot> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const snapshot = await this.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
      const revision = Number((await client.query<{ revision: number | string }>(`
        SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
      if (branchID !== DEFAULT_BRANCH_ID) {
        const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
        if (activeBranches.has(branchID)) {
          const items = await effectiveItemsForBranch(client, input.fileSpaceID, branchID);
          return { revision, items };
        }
      }
      const items = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND branch_id = $2 AND deleted_at IS NULL
        ORDER BY id
      `, [input.fileSpaceID, branchID])).rows.map(fileSpaceItemFromRow);
      return { revision, items };
    }));
    if (input.systemView || context.fullSpaceAccess) {
      return snapshot;
    }
    return { ...snapshot, items: await this.visibleItemsFor(context.user.id, input.teamID, input.fileSpaceID, snapshot.items) };
  }

  async listFileSpaceItems(input: FileSpaceScopeInput & {
    branchID?: string;
    parentItemID?: string | null;
    cursor?: string;
    limit: number;
  }): Promise<FileSpaceItemPage> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    if (!context.fullSpaceAccess || branchID !== DEFAULT_BRANCH_ID) {
      const snapshot = await this.fileSpaceSnapshot({ ...input, branchID, resolvedContext: context });
      const filtered = snapshot.items
        .filter((item) => input.parentItemID === undefined || item.parentItemID === input.parentItemID)
        .filter((item) => input.cursor === undefined || item.id > input.cursor);
      const hasMore = filtered.length > input.limit;
      const items = filtered.slice(0, input.limit);
      return {
        revision: snapshot.revision,
        items,
        nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
      };
    }
    return await this.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
      const revision = Number((await client.query<{ revision: number | string }>(`
        SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
      const conditions = ["file_space_id = $1", "branch_id = $2", "deleted_at IS NULL"];
      const params: unknown[] = [input.fileSpaceID, branchID];
      if (input.parentItemID === null) {
        conditions.push("parent_item_id IS NULL");
      } else if (input.parentItemID !== undefined) {
        params.push(input.parentItemID);
        conditions.push(`parent_item_id = $${params.length}`);
      }
      if (input.cursor !== undefined) {
        params.push(input.cursor);
        conditions.push(`id > $${params.length}`);
      }
      params.push(input.limit + 1);
      const rows = (await client.query<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items
        WHERE ${conditions.join(" AND ")}
        ORDER BY id ASC
        LIMIT $${params.length}
      `, params)).rows.map(fileSpaceItemFromRow);
      const hasMore = rows.length > input.limit;
      const items = rows.slice(0, input.limit);
      return {
        revision,
        items,
        nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
      };
    }));
  }

  async resolveFileSpacePaths(input: FileSpaceScopeInput & {
    branchID?: string;
    paths: string[][];
    includeLinkCounts?: boolean;
  }): Promise<ResolvedFileSpacePaths> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const caseSensitive = Boolean(context.fileSpace.caseSensitive);
    if (branchID !== DEFAULT_BRANCH_ID || !context.fullSpaceAccess) {
      const snapshot = await this.fileSpaceSnapshot({ ...input, branchID, resolvedContext: context });
      return resolvePathsFromSnapshot(snapshot, input.paths, caseSensitive, input.includeLinkCounts);
    }
    return await this.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
      const revision = Number((await client.query<{ revision: number | string }>(`
        SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
      const maxDepth = input.paths.reduce((max, segments) => Math.max(max, segments.length), 0);
      const items: Array<FileSpaceItem | null> = Array(input.paths.length).fill(null);
      let frontier = input.paths.flatMap((segments, index) => segments.length > 0 ? [{ index, parentID: "" }] : []);
      for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
        const grouped = new Map<string, Set<string>>();
        for (const entry of frontier) {
          const key = itemNameKey(input.paths[entry.index]![depth]!, caseSensitive);
          const group = grouped.get(entry.parentID) ?? new Set<string>();
          group.add(key);
          grouped.set(entry.parentID, group);
        }
        const resolved = new Map<string, FileSpaceItem>();
        for (const [parentID, keySet] of grouped) {
          const rows = (await client.query<FileSpaceItemRow>(`
            SELECT ${fileSpaceItemColumns}
            FROM supadrive_file_space_items
            WHERE file_space_id = $1 AND branch_id = $2 AND coalesce(parent_item_id, '') = $3
              AND name_key = ANY($4::text[]) AND deleted_at IS NULL
          `, [input.fileSpaceID, branchID, parentID, [...keySet]])).rows;
          for (const row of rows) {
            const item = fileSpaceItemFromRow(row);
            resolved.set(`${parentID}\0${itemNameKey(item.name, caseSensitive)}`, item);
          }
        }
        const nextFrontier: Array<{ index: number; parentID: string }> = [];
        for (const entry of frontier) {
          const segments = input.paths[entry.index]!;
          const match = resolved.get(`${entry.parentID}\0${itemNameKey(segments[depth]!, caseSensitive)}`);
          if (!match) continue;
          if (depth === segments.length - 1) {
            items[entry.index] = match;
          } else if (match.kind === "folder") {
            nextFrontier.push({ index: entry.index, parentID: match.id });
          }
        }
        frontier = nextFrontier;
      }
      const linkCounts = input.includeLinkCounts
        ? await this.queryInodeLinkCounts(client, input.fileSpaceID, branchID, [...new Set(items.flatMap((item) => item?.inodeID ? [item.inodeID] : []))])
        : {};
      return { revision, items, linkCounts };
    }));
  }

  async fileSpaceInodeLinkCounts(input: FileSpaceScopeInput & {
    branchID?: string;
    inodeIDs: string[];
  }): Promise<Record<string, number>> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const uniqueInodeIDs = [...new Set(input.inodeIDs.filter(Boolean))];
    if (uniqueInodeIDs.length === 0) return {};
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    if (branchID !== DEFAULT_BRANCH_ID || !context.fullSpaceAccess) {
      const snapshot = await this.fileSpaceSnapshot({ ...input, branchID, resolvedContext: context });
      return countInodeLinks(snapshot.items, uniqueInodeIDs);
    }
    return await this.queryInodeLinkCounts({ query: this.database.readQuery.bind(this.database) }, input.fileSpaceID, branchID, uniqueInodeIDs);
  }

  async findAuthorizedObjectIdentity(input: FileSpaceScopeInput & { objectKey: string }): Promise<{ versionID?: string; etag?: string } | null> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const authorize = async (item: FileSpaceItem, direct: boolean): Promise<{ versionID?: string; etag?: string } | null> => {
      if (context.accessKeyBranchID && (item.branchID ?? DEFAULT_BRANCH_ID) !== context.accessKeyBranchID) {
        return null;
      }
      if (!context.fullSpaceAccess && !accessSatisfies(await this.effectiveAccessFor(context.user.id, input.teamID, input.fileSpaceID, item.id), "read")) {
        return null;
      }
      return direct ? { versionID: item.objectVersionID, etag: item.objectETag } : {};
    };
    const directRows = (await this.database.readQuery<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND object_key = $2 AND deleted_at IS NULL
    `, [input.fileSpaceID, input.objectKey])).rows.map(fileSpaceItemFromRow);
    for (const item of directRows) {
      const authorized = await authorize(item, true);
      if (authorized) return authorized;
    }
    const chunkBaseMatch = /^(.*)\.chunk-\d{6}$/.exec(input.objectKey);
    if (chunkBaseMatch) {
      const parentRows = (await this.database.readQuery<FileSpaceItemRow>(`
        SELECT ${fileSpaceItemColumns}
        FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND object_key = $2 AND deleted_at IS NULL
      `, [input.fileSpaceID, chunkBaseMatch[1]])).rows.map(fileSpaceItemFromRow);
      for (const item of parentRows) {
        if (!(item.chunks ?? []).some((chunk) => chunk.key === input.objectKey)) continue;
        const authorized = await authorize(item, false);
        if (authorized) return authorized;
      }
    }
    const legacyChunkRows = (await this.database.readQuery<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND chunks IS NOT NULL AND deleted_at IS NULL
    `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
    for (const item of legacyChunkRows) {
      if (!(item.chunks ?? []).some((chunk) => chunk.key === input.objectKey)) continue;
      const authorized = await authorize(item, false);
      if (authorized) return authorized;
    }
    const readClient: Queryable = { query: this.database.readQuery.bind(this.database) };
    const activeBranches = await activeBranchesForSpace(readClient, input.fileSpaceID);
    const versionRows = (await this.database.readQuery<FileVersionRow>(`
      SELECT ${fileVersionColumns}
      FROM supadrive_file_versions
      WHERE file_space_id = $1 AND object_key = $2
    `, [input.fileSpaceID, input.objectKey])).rows.map(fileVersionFromRow);
    for (const version of versionRows) {
      if (!activeBranches.has(version.branchID)) continue;
      const itemRow = (await this.database.readQuery<{ deleted_at: Date | string | null }>(`
        SELECT deleted_at FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
      `, [version.itemID, input.fileSpaceID])).rows[0];
      if ((!itemRow || itemRow.deleted_at) && !isItemNeededByActiveChildBranches({ branches: activeBranches, itemBranchID: version.branchID, itemDeleteRevision: null })) {
        continue;
      }
      if (context.accessKeyBranchID && version.branchID !== context.accessKeyBranchID) {
        const chain = branchAncestorChain(activeBranches, context.accessKeyBranchID);
        if (!chain.some((b) => b.id === version.branchID)) continue;
      }
      if (!context.fullSpaceAccess && !accessSatisfies(await this.effectiveAccessFor(context.user.id, input.teamID, input.fileSpaceID, version.itemID), "read")) {
        continue;
      }
      return { versionID: version.objectVersionID, etag: version.objectETag };
    }
    return null;
  }

  async findBlobBySha256(input: FileSpaceScopeInput & { contentSha256: string }): Promise<{ objectKey: string; sizeBytes: number; contentSha256: string; dekVersion?: number } | null> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    const row = (await this.database.readQuery<{ object_key: string; size_bytes: number | string; content_sha256: string; dek_version: number | string | null }>(`
      SELECT object_key, size_bytes, content_sha256, dek_version
      FROM supadrive_blobs
      WHERE file_space_id = $1 AND content_sha256 = $2 AND ref_count > 0
      LIMIT 1
    `, [input.fileSpaceID, input.contentSha256])).rows[0];
    if (!row) return null;
    return {
      objectKey: row.object_key,
      sizeBytes: Number(row.size_bytes),
      contentSha256: row.content_sha256,
      ...(row.dek_version == null ? {} : { dekVersion: Number(row.dek_version) }),
    };
  }

  async createBranch(input: FileSpaceScopeInput & { name: string; fromBranchID?: string }): Promise<BranchSummary> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    if (context.principalKind === "access_key" && context.accessKeyBranchID) {
      throw new Error("forbidden");
    }
    const name = branchSlugSchema.parse(input.name);
    const parentBranchID = input.fromBranchID ?? DEFAULT_BRANCH_ID;
    return await this.database.transaction(async (client) => {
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

  async listBranches(input: FileSpaceScopeInput): Promise<BranchSummary[]> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    const readClient: Queryable = { query: this.database.readQuery.bind(this.database) };
    const active = await activeBranchesForSpace(readClient, input.fileSpaceID);
    return [...active.values()]
      .sort((a, b) => (a.id === DEFAULT_BRANCH_ID ? -1 : b.id === DEFAULT_BRANCH_ID ? 1 : a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
  }

  async deleteBranch(input: FileSpaceScopeInput & { branchID: string }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    if (context.principalKind === "access_key" && context.accessKeyBranchID && context.accessKeyBranchID !== input.branchID) {
      throw new Error("forbidden");
    }
    if (input.branchID === DEFAULT_BRANCH_ID) {
      throw new Error("cannot delete main branch");
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const storagePrefix = joinPrefix(storage.prefix, input.teamID, input.workspaceID, input.fileSpaceID);
    await this.database.transaction(async (client) => {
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
      const parentMap = new Map(branchItems.map((i) => [i.id, i.parent_item_id]));
      const depth = (id: string): number => {
        let d = 0;
        let p = parentMap.get(id) ?? null;
        const seen = new Set<string>();
        while (p && branchItemIDs.has(p) && !seen.has(p)) {
          seen.add(p);
          d += 1;
          p = parentMap.get(p) ?? null;
        }
        return d;
      };
      const orderedIDs = [...branchItemIDs].sort((a, b) => depth(b) - depth(a));
      for (const itemID of orderedIDs) {
        await client.query(`DELETE FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2`, [itemID, input.fileSpaceID]);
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

  async previewLandBranch(input: FileSpaceScopeInput & { sourceBranchID: string; targetBranchID?: string }): Promise<LandBranchPreview> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await ensureMainBranch(this.database, input.fileSpaceID, context.fileSpace.createdBy, context.fileSpace.createdAt);
    const { source, targetBranchID, plan } = await landPlanWith(this.database, context, input);
    return landPreview(source.id, targetBranchID, plan);
  }

  async landBranch(input: FileSpaceScopeInput & {
    sourceBranchID: string;
    targetBranchID?: string;
    strategy?: "fail" | "source_wins";
  }): Promise<LandBranchResult> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    const caseSensitive = Boolean(context.fileSpace.caseSensitive);
    const result = await this.database.transaction(async (client) => {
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
        const created: FileSpaceItem = {
          ...sourceItem,
          id: newID,
          branchID: targetBranchID,
          parentItemID: resolvedParent,
          version: 1,
          modifiedAt: nowISO,
        };
        delete created.originItemID;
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
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async listFileVersions(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    limit?: number;
  }): Promise<FileVersionEntry[]> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    const readClient: Queryable = { query: this.database.readQuery.bind(this.database) };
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

  async revertFileVersion(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    targetVersion: number;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const caseSensitive = Boolean(context.fileSpace.caseSensitive);
    const versions = await this.listFileVersions({ ...input, branchID, limit: 500, resolvedContext: context });
    const target = versions.find((v) => v.version === input.targetVersion);
    if (!target) {
      throw new Error("version not found");
    }
    const result: CommittedItemMutation = await this.database.transaction(async (client) => {
      const effective = await effectiveItemsForBranch(client, input.fileSpaceID, branchID);
      const current = effective.find((candidate) => candidate.id === input.itemID || candidate.originItemID === input.itemID);
      if (!current) {
        throw new Error("item not found");
      }
      const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== branchID;
      const nextVersion = Math.max(current.version, ...versions.map((v) => v.version)) + 1;
      const revision = (await currentRevision(client, input.fileSpaceID)) + 1;
      const originItemID = isCOW ? (current.originItemID ?? current.id) : current.originItemID;
      const nextItem: FileSpaceItem = {
        ...itemFromVersion(target, originItemID),
        id: isCOW ? prefixedID("item") : current.id,
        branchID,
        parentItemID: current.parentItemID,
        name: current.name,
        version: nextVersion,
        modifiedAt: input.now.toISOString(),
      };
      await (isCOW ? insertFileSpaceItem(client, nextItem, caseSensitive) : updateStoredItem(client, nextItem, caseSensitive));
      await client.query(`UPDATE supadrive_file_space_revisions SET revision = $2 WHERE file_space_id = $1`, [input.fileSpaceID, revision]);
      await registerVersion(client, nextItem, revision, input.now);
      await setBranchHead(client, input.fileSpaceID, branchID, revision);
      await insertChange(client, input.fileSpaceID, { revision, operation: "upsert", itemID: nextItem.id, item: nextItem });
      return { status: "committed", item: nextItem, revision };
    });
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async principalScopeHash(input: FileSpaceScopeInput): Promise<string> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    if (context.fullSpaceAccess) {
      return "full";
    }
    const grants = [...(await this.folderGrantsFor(input.fileSpaceID, context.user.id)).entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([folderID, access]) => `${folderID}:${access}`)
      .join(",");
    return createHash("sha256").update(`${context.user.id}|${grants}`).digest("hex").slice(0, 16);
  }

  async setFileSpaceItemGrant(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void> {
    const item = await this.requireGrantableFolder(input);
    if (input.access === "none") {
      await this.database.query(`
        DELETE FROM supadrive_folder_grants WHERE file_space_id = $1 AND folder_item_id = $2 AND user_id = $3
      `, [input.fileSpaceID, item.id, input.userID]);
      return;
    }
    await this.database.query(`
      INSERT INTO supadrive_folder_grants (file_space_id, folder_item_id, user_id, access, created_at)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (file_space_id, folder_item_id, user_id) DO UPDATE SET access = EXCLUDED.access
    `, [input.fileSpaceID, item.id, input.userID, input.access, input.now.toISOString()]);
  }

  async fileSpaceItemGrants(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
  }): Promise<Array<{ userID: string; access: "read" | "write" }>> {
    const item = await this.requireGrantableFolder({ ...input, userID: undefined });
    return (await this.database.query<{ user_id: string; access: "read" | "write" }>(`
      SELECT user_id, access FROM supadrive_folder_grants
      WHERE file_space_id = $1 AND folder_item_id = $2
      ORDER BY user_id
    `, [input.fileSpaceID, item.id])).rows.map((row) => ({ userID: row.user_id, access: row.access }));
  }

  protected async requireGrantableFolder(input: {
    teamID: string;
    fileSpaceID: string;
    itemID: string;
    userID?: string;
    token: string;
    now: Date;
  }): Promise<FileSpaceItem> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const role = await this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!fileSpace || fileSpace.teamID !== input.teamID) {
      throw new Error("filespace not found");
    }
    const item = await requireItem(this.database, input.fileSpaceID, input.itemID).catch(() => null);
    if (!item || item.kind !== "folder") {
      throw new Error("folder item not found");
    }
    if (input.userID !== undefined) {
      const targetRole = await this.teamRole(input.teamID, input.userID);
      if (!targetRole) {
        throw new Error("member not found");
      }
      if (targetRole === "owner") {
        throw new Error("cannot change owner access");
      }
    }
    return item;
  }

  async createFileSpaceItemLink(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    expiresAt: string;
  }): Promise<{ id: string; path: string; expiresAt: string }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const item = await requireItem(this.database, input.fileSpaceID, input.itemID).catch(() => null);
    if (!item) {
      throw new Error("item not found");
    }
    if (!accessSatisfies(await this.effectiveAccessFor(context.user.id, input.teamID, input.fileSpaceID, item.id), "read")) {
      throw new Error("item not found");
    }
    const linkID = `lnk_${randomBytes(24).toString("base64url")}`;
    await this.database.query(`
      INSERT INTO supadrive_file_space_item_links (id, file_space_id, item_id, created_by_user_id, expires_at, created_at)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [linkID, input.fileSpaceID, item.id, context.user.id, input.expiresAt, input.now.toISOString()]);
    return { id: linkID, path: await this.itemSpacePathFor(input.fileSpaceID, item.id), expiresAt: input.expiresAt };
  }

  async resolveFileSpaceItemLink(input: {
    linkID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedFileSpaceItemLink> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const link = (await this.database.query<{ file_space_id: string; item_id: string; expires_at: Date | string }>(`
      SELECT file_space_id, item_id, expires_at FROM supadrive_file_space_item_links WHERE id = $1
    `, [input.linkID])).rows[0];
    if (!link || Date.parse(iso(link.expires_at)) <= input.now.getTime()) {
      throw new Error("link not found");
    }
    const fileSpace = await this.fileSpaceByID(link.file_space_id);
    const item = fileSpace ? await requireItem(this.database, link.file_space_id, link.item_id).catch(() => null) : null;
    if (!fileSpace || !item) {
      throw new Error("link not found");
    }
    if (!accessSatisfies(await this.effectiveAccessFor(session.userID, fileSpace.teamID, link.file_space_id, item.id), "read")) {
      throw new Error("link not found");
    }
    const path = await this.itemSpacePathFor(link.file_space_id, item.id);
    if (item.kind === "folder") {
      return { kind: "folder", path };
    }
    if (!item.objectKey) {
      throw new Error("link not found");
    }
    const storage = await this.storageForTeam(fileSpace.teamID, input.storage);
    return {
      kind: "file",
      path,
      bucket: item.bucket ?? storage.bucket,
      region: item.region ?? storage.region,
      endpointURL: item.endpoint ?? storage.endpointURL,
      objectKey: item.objectKey,
      objectETag: item.objectETag,
      objectVersionID: item.objectVersionID,
    };
  }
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
