import { randomBytes } from "crypto";

import type { FileSpaceAccess } from "../contracts/account.js";
import type { BranchSummary, FileVersionEntry, LandBranchPreview, LandBranchResult } from "../contracts/branches.js";
import type {
  FileSpaceChange,
  FileSpaceItem,
  LegacyControlManifest,
} from "../contracts/files.js";
import { joinPrefix, type ResolvedFileSpaceItemLink, type StorageDefaults } from "./account-store.js";
import { selectVersionsToRemove } from "./branch-logic.js";
import * as itemMutations from "./file-space-item-mutations.js";
import {
  DEFAULT_BRANCH_ID,
  type CommittedItemMutation,
  type FileSpaceGarbageCandidate,
  type FileSpaceItemPage,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  type ResolvedFileSpacePaths,
} from "./file-space-store.js";
import { importLegacyItems } from "./memory-legacy-items.js";
import { postgresItemMutationHost } from "./postgres-item-mutation-host.js";
import { principalScopeHashValue, sortByTreeDepthDesc } from "./store-helpers.js";
import { accessSatisfies, canManageTeam } from "./workspace-membership.js";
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
  deleteMaxByItemForSpace,
  ensureMainBranch,
  insertFileSpaceItem,
  insertIdempotency,
  readIdempotency,
  recordGarbageCandidates,
  registerVersion,
  requireItem,
  setBranchHead,
} from "./postgres-item-storage.js";
import * as branchStore from "./postgres-file-space-branches.js";
import * as garbageStore from "./postgres-file-space-garbage.js";
import * as queryStore from "./postgres-file-space-queries.js";
import { PostgresFileSpaceUploads } from "./postgres-file-space-uploads.js";

export class PostgresFileSpaceItems extends PostgresFileSpaceUploads {
  async claimFileSpaceGarbageCandidates(input: {
    fileSpaceID?: string;
    limit?: number;
    now: Date;
    claimToken: string;
    claimExpiresAt: Date;
  }): Promise<FileSpaceGarbageCandidate[]> {
    return garbageStore.claimFileSpaceGarbageCandidates(this.database, input);
  }

  async retryFileSpaceGarbageCandidate(input: {
    candidate: FileSpaceGarbageCandidate;
    now: Date;
    error: string;
  }): Promise<void> {
    return garbageStore.retryFileSpaceGarbageCandidate(this.database, input);
  }

  async completeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    return garbageStore.completeFileSpaceGarbageCandidate(this.database, input);
  }

  async fileSpaceGarbageCandidates(input: { fileSpaceID?: string; limit?: number } = {}): Promise<FileSpaceGarbageCandidate[]> {
    return garbageStore.fileSpaceGarbageCandidates(this.database, input);
  }

  async removeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    return garbageStore.removeFileSpaceGarbageCandidate(this.database, input);
  }

  private queryHost(): queryStore.FileSpaceQueryHost {
    return {
      database: this.database,
      readWithRevisionFence: (fileSpaceID, run, minRevision) => this.readWithRevisionFence(fileSpaceID, run, minRevision),
      visibleItemsFor: (userID, teamID, fileSpaceID, items) => this.visibleItemsFor(userID, teamID, fileSpaceID, items),
      effectiveAccessFor: (userID, teamID, fileSpaceID, itemID) => this.effectiveAccessFor(userID, teamID, fileSpaceID, itemID),
    };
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
      const ordered = sortByTreeDepthDesc(trashed);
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
      const deleteMaxByItem = await deleteMaxByItemForSpace(client, input.fileSpaceID);
      const deletedIDs = new Set(deleted.map((item) => item.id));
      const allVersions = (await client.query<FileVersionRow>(`
        SELECT ${fileVersionColumns} FROM supadrive_file_versions WHERE file_space_id = $1
      `, [input.fileSpaceID])).rows.map(fileVersionFromRow);
      const versionsToRemove = selectVersionsToRemove({
        allVersions,
        activeBranches,
        deleteMaxByItem,
        shouldConsider: (itemID) => deletedIDs.has(itemID),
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
    return queryStore.fileSpaceSnapshot(this.queryHost(), context, input);
  }

  async listFileSpaceItems(input: FileSpaceScopeInput & {
    branchID?: string;
    parentItemID?: string | null;
    cursor?: string;
    limit: number;
  }): Promise<FileSpaceItemPage> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return queryStore.listFileSpaceItems(this.queryHost(), context, input);
  }

  async resolveFileSpacePaths(input: FileSpaceScopeInput & {
    branchID?: string;
    paths: string[][];
    includeLinkCounts?: boolean;
  }): Promise<ResolvedFileSpacePaths> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return queryStore.resolveFileSpacePaths(this.queryHost(), context, input);
  }

  async fileSpaceInodeLinkCounts(input: FileSpaceScopeInput & {
    branchID?: string;
    inodeIDs: string[];
  }): Promise<Record<string, number>> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return queryStore.fileSpaceInodeLinkCounts(this.queryHost(), context, input);
  }

  async findAuthorizedObjectIdentity(input: FileSpaceScopeInput & { objectKey: string }): Promise<{ versionID?: string; etag?: string } | null> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return queryStore.findAuthorizedObjectIdentity(this.queryHost(), context, input);
  }

  async findBlobBySha256(input: FileSpaceScopeInput & { contentSha256: string }): Promise<{ objectKey: string; sizeBytes: number; contentSha256: string; dekVersion?: number } | null> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return queryStore.findBlobBySha256(this.database, input);
  }

  async createBranch(input: FileSpaceScopeInput & { name: string; fromBranchID?: string }): Promise<BranchSummary> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    return branchStore.createBranch(this.database, context, input);
  }

  async listBranches(input: FileSpaceScopeInput): Promise<BranchSummary[]> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return branchStore.listBranches(this.database, input);
  }

  async deleteBranch(input: FileSpaceScopeInput & { branchID: string }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return branchStore.deleteBranch(this.database, context, storage, input);
  }

  async previewLandBranch(input: FileSpaceScopeInput & { sourceBranchID: string; targetBranchID?: string }): Promise<LandBranchPreview> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return branchStore.previewLandBranch(this.database, context, input);
  }

  async landBranch(input: FileSpaceScopeInput & {
    sourceBranchID: string;
    targetBranchID?: string;
    strategy?: "fail" | "source_wins";
  }): Promise<LandBranchResult> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    const result = await branchStore.landBranch(this.database, context, input);
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async listFileVersions(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    limit?: number;
  }): Promise<FileVersionEntry[]> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return branchStore.listFileVersions(this.database, context, input);
  }

  async revertFileVersion(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    targetVersion: number;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    this.requireBranchForContext(context, input.branchID);
    const result = await branchStore.revertFileVersion(this.database, context, input);
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async principalScopeHash(input: FileSpaceScopeInput): Promise<string> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    if (context.fullSpaceAccess) {
      return "full";
    }
    return principalScopeHashValue(context.user.id, await this.folderGrantsFor(input.fileSpaceID, context.user.id));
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
