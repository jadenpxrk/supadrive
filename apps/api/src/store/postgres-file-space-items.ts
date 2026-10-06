import { randomBytes } from "crypto";

import type { FileSpaceAccess } from "../contracts/account.js";
import type {
  FileSpaceChange,
  FileSpaceItem,
  LegacyControlManifest,
} from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";
import { type ResolvedFileSpaceItemLink, type StorageDefaults } from "./account-store.js";
import * as itemMutations from "./file-space-item-mutations.js";
import {
  type CommittedItemMutation,
  type FileSpaceGarbageCandidate,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  pendingUploadObjectKeys,
  type PendingFileUpload,
} from "./file-space-store.js";
import { importLegacyItems } from "./memory-legacy-items.js";
import { postgresItemMutationHost } from "./postgres-item-mutation-host.js";
import { accessSatisfies, canManageTeam } from "./workspace-membership.js";
import {
  currentRevision,
  fileSpaceItemFromRow,
  insertFileSpaceItem,
  insertIdempotency,
  iso,
  readIdempotency,
  recordGarbageCandidates,
  requireItem,
  type FileSpaceItemRow,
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
        if (await this.garbageCandidateHasReference(client, row.file_space_id, row.object_key)) {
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

  private async garbageCandidateHasReference(client: Queryable, fileSpaceID: string, objectKey: string): Promise<boolean> {
    const items = (await client.query<{ object_key: string | null; chunks: Array<Record<string, unknown>> | null }>(`
      SELECT object_key, chunks FROM supadrive_file_space_items
      WHERE file_space_id = $1
    `, [fileSpaceID])).rows;
    if (items.some((item) => item.object_key === objectKey
      || (item.chunks ?? []).some((chunk) => chunk.key === objectKey))) {
      return true;
    }
    const uploads = (await client.query<{ upload: PendingFileUpload }>(`
      SELECT upload FROM supadrive_file_space_uploads WHERE file_space_id = $1
    `, [fileSpaceID])).rows;
    return uploads.some(({ upload }) => pendingUploadObjectKeys(upload).includes(objectKey));
  }

  async bootstrapFileSpace(input: FileSpaceScopeInput & { manifest: LegacyControlManifest | null }): Promise<boolean> {
    await this.storageGrantContext(input);
    return await this.database.transaction(async (client) => {
      const state = (await client.query<{ revision: number | string; bootstrapped: boolean }>(`
        SELECT revision, bootstrapped FROM supadrive_file_space_revisions
        WHERE file_space_id = $1 FOR UPDATE
      `, [input.fileSpaceID])).rows[0];
      if (state?.bootstrapped) return false;
      const items = input.manifest ? importLegacyItems(input.fileSpaceID, input.manifest, () => {}) : [];
      for (const item of items) {
        await insertFileSpaceItem(client, item);
      }
      await client.query(`
        UPDATE supadrive_file_space_revisions SET revision = $2, bootstrapped = true
        WHERE file_space_id = $1
      `, [input.fileSpaceID, input.manifest?.revision ?? 0]);
      return true;
    });
  }

  async fileSpaceBootstrapState(input: FileSpaceScopeInput): Promise<{ bootstrapped: boolean; revision: number; publishedRevision: number }> {
    await this.storageGrantContext(input);
    const row = (await this.database.query<{ bootstrapped: boolean; revision: number | string; published_revision: number | string }>(`
      SELECT bootstrapped, revision, published_revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
    `, [input.fileSpaceID])).rows[0];
    return { bootstrapped: row?.bootstrapped ?? false, revision: Number(row?.revision ?? 0), publishedRevision: Number(row?.published_revision ?? -1) };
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
    await this.requireItemWrite(context.user.id, input.teamID, input.fileSpaceID, input.itemID);
  }

  async updateFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    name?: string; parentItemID?: string | null; modifiedAt: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.requireItemWrite(context.user.id, input.teamID, input.fileSpaceID, input.itemID);
    if (input.parentItemID !== undefined) {
      await this.requireItemWrite(context.user.id, input.teamID, input.fileSpaceID, input.parentItemID);
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return await this.database.transaction(async (client) =>
      itemMutations.updateFileSpaceItem(postgresItemMutationHost(client, { ...input, storage }), input),
    );
  }

  async deleteFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<{ status: "committed"; itemID: string; revision: number }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.requireItemWrite(context.user.id, input.teamID, input.fileSpaceID, input.itemID);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return await this.database.transaction(async (client) =>
      itemMutations.deleteFileSpaceItem(postgresItemMutationHost(client, { ...input, storage }), input),
    );
  }

  async restoreFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.requireItemWrite(context.user.id, input.teamID, input.fileSpaceID, input.itemID);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return await this.database.transaction(async (client) =>
      itemMutations.restoreFileSpaceItem(postgresItemMutationHost(client, { ...input, storage }), input),
    );
  }

  async fileSpaceTrash(input: FileSpaceScopeInput): Promise<FileSpaceSnapshot> {
    await this.storageGrantContext(input);
    const revision = await currentRevision(this.database, input.fileSpaceID);
    const items = (await this.database.query<FileSpaceItemRow>(`
      SELECT id, file_space_id, parent_item_id, kind, name, version,
        size_bytes, content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace,
        bucket, region, endpoint, tags, upload_status, chunks, deleted_at
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND deleted_at IS NOT NULL
      ORDER BY deleted_at DESC, id
    `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
    return { revision, items };
  }

  async emptyFileSpaceTrash(input: FileSpaceScopeInput): Promise<{ removed: number }> {
    await this.storageGrantContext(input);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    return await this.database.transaction(async (client) => {
      const trashed = (await client.query<FileSpaceItemRow>(`
        SELECT id, file_space_id, parent_item_id, kind, name, version, size_bytes,
          content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace, bucket, region,
          endpoint, tags, upload_status, chunks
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
      for (const item of deleted) {
        await recordGarbageCandidates(client, input.fileSpaceID, item, "deleted", input.now, storage, input.teamID);
      }
      return { removed: deleted.length };
    });
  }

  async fileSpaceChanges(input: FileSpaceScopeInput & { after: number; limit: number }): Promise<{ revision: number; changes: FileSpaceChange[]; hasMore: boolean; snapshotRequired?: boolean }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const revision = await currentRevision(this.database, input.fileSpaceID);
    if (!context.fullSpaceAccess) return { revision, changes: [], hasMore: false, snapshotRequired: true };
    const rows = (await this.database.query<{ revision: number | string; operation: "upsert" | "delete"; item_id: string; item: FileSpaceItem | null }>(`
      SELECT revision, operation, item_id, item FROM supadrive_file_space_changes
      WHERE file_space_id = $1 AND revision > $2 ORDER BY revision ASC LIMIT $3
    `, [input.fileSpaceID, input.after, input.limit + 1])).rows;
    return {
      revision,
      changes: rows.slice(0, input.limit).map((row) => ({ revision: Number(row.revision), operation: row.operation, itemID: row.item_id, ...(row.item ? { item: row.item } : {}) })),
      hasMore: rows.length > input.limit,
    };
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

  async fileSpaceSnapshot(input: FileSpaceScopeInput & { systemView?: boolean }): Promise<FileSpaceSnapshot> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const snapshot = await this.database.transaction(async (client) => {
      const revision = Number((await client.query<{ revision: number | string }>(`
        SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1 FOR SHARE
      `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
      const items = (await client.query<FileSpaceItemRow>(`
        SELECT id, file_space_id, parent_item_id, kind, name, version,
        size_bytes, content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace,
          bucket, region, endpoint, tags, upload_status, chunks
        FROM supadrive_file_space_items
        WHERE file_space_id = $1 AND deleted_at IS NULL
        ORDER BY id
      `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
      return { revision, items };
    });
    if (input.systemView) {
      return snapshot;
    }
    return { ...snapshot, items: await this.visibleItemsFor(context.user.id, input.teamID, input.fileSpaceID, snapshot.items) };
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
