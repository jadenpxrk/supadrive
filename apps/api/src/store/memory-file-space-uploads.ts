import {
  type CommittedChunkMutation,
  type CommittedItemMutation,
  type CreateFileSpaceItemStoreInput,
  type FileSpaceScopeInput,
  type PendingFileUpload,
  type UploadingItemMutation,
} from "./file-space-store.js";
import * as itemMutations from "./file-space-item-mutations.js";
import { MemoryAccountStoreCore } from "./memory-account-core.js";

export class MemoryFileSpaceUploads extends MemoryAccountStoreCore {
  async createFileSpaceItem(input: CreateFileSpaceItemStoreInput & { objectPrefix: string }): Promise<CommittedItemMutation | UploadingItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireItemWrite(context.user.id, input.fileSpaceID, input.parentItemID);
      return itemMutations.createFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input);
    });
  }

  async prepareFileReplacement(input: FileSpaceScopeInput & {
    deviceID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    itemID: string; sizeBytes: number; chunkSizeBytes?: number; contentType?: string; name?: string; parentItemID?: string | null; modifiedAt: string; objectPrefix: string;
  }): Promise<UploadingItemMutation | CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireItemWrite(context.user.id, input.fileSpaceID, input.itemID);
      if (input.parentItemID !== undefined) this.requireItemWrite(context.user.id, input.fileSpaceID, input.parentItemID);
      return itemMutations.prepareFileReplacement(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input);
    });
  }

  async pendingFileUpload(input: FileSpaceScopeInput & { uploadID: string }): Promise<PendingFileUpload> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const upload = this.fileSpaceUploads.get(input.uploadID);
    if (!upload || upload.fileSpaceID !== input.fileSpaceID) throw new Error("upload not found");
    // Non-progressive creates have no live item yet, so gate on the parent.
    const startItemID = this.fileSpaceItems.has(upload.item.id) ? upload.item.id : upload.item.parentItemID;
    this.requireItemWrite(context.user.id, input.fileSpaceID, startItemID);
    if (upload.replacementParentItemID !== undefined) {
      this.requireItemWrite(context.user.id, input.fileSpaceID, upload.replacementParentItemID);
    }
    return upload;
  }

  async completedChunkUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedChunkMutation | null> {
    await this.storageGrantContext(input);
    await this.waitForItemMutations();
    const replay = this.fileSpaceIdempotency.get(`${input.fileSpaceID}:${input.idempotencyKey}`);
    if (!replay) return null;
    if (replay.operation !== "complete-chunk" || replay.requestFingerprint !== input.requestFingerprint) throw new Error("idempotency key already used");
    return replay.result as CommittedChunkMutation;
  }

  async completeChunkUpload(input: FileSpaceScopeInput & { uploadID: string; index: number; idempotencyKey: string; requestFingerprint: string }): Promise<CommittedChunkMutation> {
    await this.storageGrantContext(input);
    return this.runItemMutation(() =>
      itemMutations.completeChunkUpload(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input),
    );
  }

  async finalizedFileUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedItemMutation | null> {
    await this.storageGrantContext(input);
    await this.waitForItemMutations();
    const replay = this.fileSpaceIdempotency.get(`${input.fileSpaceID}:${input.idempotencyKey}`);
    if (!replay) return null;
    if (replay.operation !== "finalize-upload" || replay.requestFingerprint !== input.requestFingerprint) throw new Error("idempotency key already used");
    return replay.result as CommittedItemMutation;
  }

  async finalizeFileUpload(input: FileSpaceScopeInput & { uploadID: string; idempotencyKey: string; baseRevision: number; identity?: import("../storage/file-space-object-store.js").ObjectIdentity; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const replay = await this.finalizedFileUpload(input);
    if (replay) return replay;
    await this.pendingFileUpload(input);
    return this.runItemMutation(() =>
      itemMutations.finalizeFileUpload(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input),
    );
  }
}
