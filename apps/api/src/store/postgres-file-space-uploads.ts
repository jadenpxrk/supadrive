import type {
  CommittedChunkMutation,
  CommittedItemMutation,
  CreateFileSpaceItemStoreInput,
  FileSpaceScopeInput,
  PendingFileUpload,
  UploadingItemMutation,
} from "./file-space-store.js";
import * as itemMutations from "./file-space-item-mutations.js";
import { postgresItemMutationHost } from "./postgres-item-mutation-host.js";
import { readIdempotency } from "./postgres-account-rows.js";
import { PostgresAccountStoreCore } from "./postgres-account-core.js";

export class PostgresFileSpaceUploads extends PostgresAccountStoreCore {
  async createFileSpaceItem(input: CreateFileSpaceItemStoreInput & { objectPrefix: string }): Promise<CommittedItemMutation | UploadingItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.parentItemID);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.createFileSpaceItem(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    if (result.revision !== undefined) this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async prepareFileReplacement(input: FileSpaceScopeInput & {
    deviceID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    itemID: string; sizeBytes: number; chunkSizeBytes?: number; contentType?: string; contentSha256?: string; reuseObjectKey?: string; encrypted?: boolean; encryptionIV?: string; dekVersion?: number; encryptedSizeBytes?: number; slabOffset?: number; slabLength?: number; name?: string; nameKey?: string; mode?: number; parentItemID?: string | null; modifiedAt: string; objectPrefix: string;
  }): Promise<UploadingItemMutation | CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    if (context.principalKind === "access_key") {
      if (context.accessKeyAccess !== "write") throw new Error("forbidden");
    } else {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.itemID);
    }
    if (input.parentItemID !== undefined && context.principalKind !== "access_key") {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, input.parentItemID);
    }
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.prepareFileReplacement(
        postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }),
        { ...input, ...(branchID ? { branchID } : {}) },
      ),
    );
    if (result.revision !== undefined) this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async pendingFileUpload(input: FileSpaceScopeInput & { uploadID: string }): Promise<PendingFileUpload> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const row = (await this.database.query<{ upload: PendingFileUpload }>(`
      SELECT upload FROM supadrive_file_space_uploads WHERE id = $1 AND file_space_id = $2
    `, [input.uploadID, input.fileSpaceID])).rows[0];
    if (!row) throw new Error("upload not found");
    // Non-progressive creates have no live item yet, so gate on the parent.
    const exists = (await this.database.query(`
      SELECT 1 FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [row.upload.item.id, input.fileSpaceID])).rows[0];
    const startItemID = exists ? row.upload.item.id : row.upload.item.parentItemID;
    await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, startItemID);
    if (row.upload.replacementParentItemID !== undefined) {
      await this.requireWriteForContext(context, input.teamID, input.fileSpaceID, row.upload.replacementParentItemID);
    }
    this.requireBranchForContext(context, row.upload.item.branchID);
    return row.upload;
  }

  async completedChunkUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedChunkMutation | null> {
    await this.storageGrantContext(input);
    return await readIdempotency<CommittedChunkMutation>(this.database, input.fileSpaceID, input.idempotencyKey, "complete-chunk", input.requestFingerprint);
  }

  async completeChunkUpload(input: FileSpaceScopeInput & { uploadID: string; index: number; idempotencyKey: string; requestFingerprint: string }): Promise<CommittedChunkMutation> {
    const context = await this.storageGrantContext(input);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.completeChunkUpload(postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }), input),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }

  async finalizedFileUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedItemMutation | null> {
    await this.storageGrantContext(input);
    return await readIdempotency<CommittedItemMutation>(this.database, input.fileSpaceID, input.idempotencyKey, "finalize-upload", input.requestFingerprint);
  }

  async finalizeFileUpload(input: FileSpaceScopeInput & { uploadID: string; idempotencyKey: string; baseRevision: number; identity?: import("../storage/file-space-object-store.js").ObjectIdentity; contentSha256?: string; encrypted?: boolean; encryptionIV?: string; dekVersion?: number; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const replay = await this.finalizedFileUpload(input);
    if (replay) return replay;
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.pendingFileUpload(input);
    const storage = await this.storageForTeam(input.teamID, input.storage);
    const result = await this.database.transaction(async (client) =>
      itemMutations.finalizeFileUpload(postgresItemMutationHost(client, { ...input, storage, caseSensitive: Boolean(context.fileSpace.caseSensitive) }), input),
    );
    this.recordLocalRevision(input.fileSpaceID, result.revision);
    return result;
  }
}
