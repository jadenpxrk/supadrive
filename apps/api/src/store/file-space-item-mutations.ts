import type { FileSpaceItem, FileSpaceItemChunk } from "../contracts/files.js";
import { joinPrefix } from "./account-store.js";
import {
  FileSpaceConflictError,
  parseItemChunks,
  pendingUploadObjectKeys,
  progressiveChunkGeometry,
  progressiveUploadComplete,
  type CommittedChunkMutation,
  type CommittedItemMutation,
  type CreateFileSpaceItemStoreInput,
  type FileSpaceScopeInput,
  type PendingFileUpload,
  type UploadingItemMutation,
} from "./file-space-store.js";

const UPLOAD_TTL_MS = 15 * 60 * 1_000;

export function uploadExpiresAt(now: Date): string {
  return new Date(now.getTime() + UPLOAD_TTL_MS).toISOString();
}

export type FileSpaceItemMutationHost = {
  replay<T>(operation: string, idempotencyKey: string, fingerprint: string): Promise<T | null>;
  saveIdempotency(operation: string, idempotencyKey: string, fingerprint: string, result: unknown): Promise<void>;
  updateIdempotencyResult(idempotencyKey: string, result: unknown): Promise<void>;
  currentRevision(options?: { lock?: boolean }): Promise<number>;
  advanceRevision(from: number): Promise<number>;
  requireParentFolder(parentItemID: string | null, options?: { missingError?: "item not found" }): Promise<void>;
  requireUniqueSiblingName(parentItemID: string | null, name: string, excludingItemID?: string): Promise<void>;
  requireTeamQuota(bytes: number): Promise<void>;
  releaseQuotaHold(bytes: number): Promise<void>;
  newPrefixedID(kind: "item" | "upload"): string;
  requireItem(itemID: string): Promise<FileSpaceItem>;
  insertItem(item: FileSpaceItem): Promise<void>;
  updateItem(item: FileSpaceItem): Promise<void>;
  saveUpload(upload: PendingFileUpload, mode: "insert" | "update" | "upsert"): Promise<void>;
  deleteUpload(uploadID: string): Promise<void>;
  requireUpload(uploadID: string): Promise<PendingFileUpload>;
  appendChange(change: { revision: number; operation: "upsert" | "delete"; itemID: string; item?: FileSpaceItem }): Promise<void>;
  refreshedUploadingReplay(result: CommittedItemMutation | UploadingItemMutation): Promise<CommittedItemMutation | UploadingItemMutation>;
  clearGarbageCandidate(objectKey: string): Promise<void>;
  recordGarbage(item: FileSpaceItem, reason: "replaced" | "deleted"): Promise<void>;
  isDescendant(parentItemID: string | null, folderID: string): Promise<boolean>;
  hasLiveChildren(itemID: string): Promise<boolean>;
  trashItem(itemID: string, deletedAt: string): Promise<void>;
  requireTrashedItem(itemID: string): Promise<FileSpaceItem>;
  restoreItem(item: FileSpaceItem): Promise<void>;
};

async function withQuotaHold<T>(
  host: FileSpaceItemMutationHost,
  bytes: number,
  fn: () => Promise<T>,
): Promise<T> {
  await host.requireTeamQuota(bytes);
  try {
    return await fn();
  } finally {
    await host.releaseQuotaHold(bytes);
  }
}

async function replayOrRefresh(
  host: FileSpaceItemMutationHost,
  operation: string,
  input: { idempotencyKey: string; requestFingerprint: string; now: Date },
): Promise<CommittedItemMutation | UploadingItemMutation | null> {
  const replay = await host.replay<CommittedItemMutation | UploadingItemMutation>(
    operation,
    input.idempotencyKey,
    input.requestFingerprint,
  );
  if (!replay) {
    return null;
  }
  if (replay.status === "uploading" && Date.parse(replay.upload.expiresAt) <= input.now.getTime()) {
    await withQuotaHold(host, replay.upload.reservedBytes, async () => {
      for (const objectKey of pendingUploadObjectKeys(replay.upload)) {
        await host.clearGarbageCandidate(objectKey);
      }
      replay.upload.expiresAt = uploadExpiresAt(input.now);
      await host.saveUpload(replay.upload, "upsert");
      await host.updateIdempotencyResult(input.idempotencyKey, replay);
    });
  }
  return host.refreshedUploadingReplay(replay);
}

export async function createFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: CreateFileSpaceItemStoreInput & { objectPrefix: string },
): Promise<CommittedItemMutation | UploadingItemMutation> {
  const replayed = await replayOrRefresh(host, "create-item", input);
  if (replayed) {
    return replayed;
  }

  const currentRevision = await host.currentRevision();
  if (input.baseRevision !== currentRevision) {
    throw new FileSpaceConflictError(currentRevision);
  }
  await host.requireParentFolder(input.parentItemID);
  await host.requireUniqueSiblingName(input.parentItemID, input.name);

  if (input.kind === "file") {
    return await withQuotaHold(host, input.sizeBytes!, async () => {
      const uploadID = host.newPrefixedID("upload");
      const item: FileSpaceItem = {
        id: host.newPrefixedID("item"),
        fileSpaceID: input.fileSpaceID,
        parentItemID: input.parentItemID,
        kind: "file",
        name: input.name,
        version: 1,
        sizeBytes: input.sizeBytes!,
        ...(input.contentType ? { contentType: input.contentType } : {}),
        modifiedAt: input.modifiedAt,
      };
      const upload: PendingFileUpload = {
        id: uploadID,
        fileSpaceID: input.fileSpaceID,
        operation: "create",
        item,
        objectKey: joinPrefix(input.objectPrefix, "uploads", uploadID, input.name),
        expectedSizeBytes: input.sizeBytes!,
        reservedBytes: input.chunkSizeBytes === undefined ? input.sizeBytes! : 0,
        baseRevision: input.baseRevision,
        prepareIdempotencyKey: input.idempotencyKey,
        prepareRequestFingerprint: input.requestFingerprint,
        createdAt: input.now.toISOString(),
        expiresAt: uploadExpiresAt(input.now),
        ...(input.chunkSizeBytes === undefined ? {} : { progressive: { chunkSizeBytes: input.chunkSizeBytes } }),
      };
      const visibleItem: FileSpaceItem = {
        ...item,
        objectKey: upload.objectKey,
        uploadStatus: "uploading",
        chunks: [],
        ...(input.chunkSizeBytes === undefined ? {} : { chunkSizeBytes: input.chunkSizeBytes }),
      };
      upload.item = visibleItem;
      await input.beforePublish?.(visibleItem);
      await host.insertItem(visibleItem);
      const revision = await host.advanceRevision(currentRevision);
      await host.saveUpload(upload, "insert");
      const result: UploadingItemMutation = { status: "uploading", item: visibleItem, upload, revision };
      await host.appendChange({ revision, operation: "upsert", itemID: visibleItem.id, item: visibleItem });
      await host.saveIdempotency("create-item", input.idempotencyKey, input.requestFingerprint, result);
      return result;
    });
  }

  const item: FileSpaceItem = {
    id: host.newPrefixedID("item"),
    fileSpaceID: input.fileSpaceID,
    parentItemID: input.parentItemID,
    kind: "folder",
    name: input.name,
    version: 1,
    modifiedAt: input.modifiedAt,
  };
  await host.insertItem(item);
  const revision = await host.advanceRevision(currentRevision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("create-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function prepareFileReplacement(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    deviceID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
    itemID: string;
    sizeBytes: number;
    chunkSizeBytes?: number;
    reuseChunkIndexes?: number[];
    contentType?: string;
    name?: string;
    parentItemID?: string | null;
    modifiedAt: string;
    objectPrefix: string;
  },
): Promise<UploadingItemMutation | CommittedItemMutation> {
  const replayed = await replayOrRefresh(host, "replace-file", input);
  if (replayed) {
    return replayed;
  }

  const current = await host.requireItem(input.itemID);
  const activeRevision = await host.currentRevision();
  if (current.kind !== "file") {
    throw new Error("file not found");
  }
  if (current.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  if (current.uploadStatus === "uploading") {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  const reusableChunks: FileSpaceItemChunk[] = [];
  if (input.reuseChunkIndexes !== undefined) {
    const sourceChunks = new Map(parseItemChunks(current).map((chunk) => [chunk.index, chunk]));
    const seen = new Set<number>();
    if (current.chunkSizeBytes !== input.chunkSizeBytes || current.uploadStatus !== "complete") {
      throw new FileSpaceConflictError(activeRevision, current.version);
    }
    for (const index of input.reuseChunkIndexes) {
      const source = sourceChunks.get(index);
      const offset = index * input.chunkSizeBytes!;
      const length = Math.min(input.chunkSizeBytes!, input.sizeBytes - offset);
      if (seen.has(index) || !source || source.offset !== offset || source.length !== length || length <= 0) {
        throw new FileSpaceConflictError(activeRevision, current.version);
      }
      seen.add(index);
      reusableChunks.push(source);
    }
  }
  const reservedBytes = input.chunkSizeBytes === undefined ? Math.max(0, input.sizeBytes - (current.sizeBytes ?? 0)) : 0;
  return await withQuotaHold(host, Math.max(0, input.sizeBytes - (current.sizeBytes ?? 0)), async () => {
    const uploadID = host.newPrefixedID("upload");
    const item: FileSpaceItem = {
      ...current,
      sizeBytes: input.sizeBytes,
      ...(input.contentType ? { contentType: input.contentType } : {}),
      modifiedAt: input.modifiedAt,
    };
    const upload: PendingFileUpload = {
      id: uploadID,
      fileSpaceID: input.fileSpaceID,
      operation: "replace",
      item,
      objectKey: joinPrefix(input.objectPrefix, "uploads", uploadID, item.name),
      expectedSizeBytes: input.sizeBytes,
      baseRevision: input.baseRevision,
      baseVersion: input.baseVersion,
      reservedBytes,
      prepareIdempotencyKey: input.idempotencyKey,
      prepareRequestFingerprint: input.requestFingerprint,
      createdAt: input.now.toISOString(),
      expiresAt: uploadExpiresAt(input.now),
      ...(input.name !== undefined ? { replacementName: input.name } : {}),
      ...(input.parentItemID !== undefined ? { replacementParentItemID: input.parentItemID } : {}),
      ...(input.chunkSizeBytes === undefined ? {} : { progressive: { chunkSizeBytes: input.chunkSizeBytes } }),
    };
    if (input.chunkSizeBytes !== undefined) {
      const parentItemID = input.parentItemID === undefined ? current.parentItemID : input.parentItemID;
      const name = input.name ?? current.name;
      await host.requireParentFolder(parentItemID, { missingError: "item not found" });
      await host.requireUniqueSiblingName(parentItemID, name, current.id);
      const visibleItem: FileSpaceItem = {
        ...item,
        name,
        parentItemID,
        version: current.version + 1,
        objectKey: upload.objectKey,
        uploadStatus: "uploading",
        chunkSizeBytes: input.chunkSizeBytes,
        chunks: reusableChunks,
      };
      delete visibleItem.objectETag;
      delete visibleItem.objectVersionID;
      upload.item = visibleItem;
      await host.updateItem(visibleItem);
      await host.recordGarbage(current, "replaced");
      const revision = await host.advanceRevision(activeRevision);
      await host.saveUpload(upload, "insert");
      const result: UploadingItemMutation = { status: "uploading", item: visibleItem, upload, revision };
      await host.appendChange({ revision, operation: "upsert", itemID: visibleItem.id, item: visibleItem });
      await host.saveIdempotency("replace-file", input.idempotencyKey, input.requestFingerprint, result);
      return result;
    }
    await host.saveUpload(upload, "insert");
    const result: UploadingItemMutation = { status: "uploading", item, upload };
    await host.saveIdempotency("replace-file", input.idempotencyKey, input.requestFingerprint, result);
    return result;
  });
}

export async function completeChunkUpload(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    uploadID: string;
    index: number;
    idempotencyKey: string;
    requestFingerprint: string;
  },
): Promise<CommittedChunkMutation> {
  const replay = await host.replay<CommittedChunkMutation>("complete-chunk", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const activeRevision = await host.currentRevision({ lock: true });
  const upload = await host.requireUpload(input.uploadID);
  const geometry = progressiveChunkGeometry(upload, input.index);
  const current = await host.requireItem(upload.item.id);
  if (current.uploadStatus !== "uploading" || current.objectKey !== upload.objectKey || current.version !== upload.item.version) {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  const chunks = parseItemChunks(current);
  const existing = chunks.find((chunk) => chunk.index === geometry.index);
  if (existing) {
    const result: CommittedChunkMutation = { status: "committed", item: current, revision: activeRevision, chunk: existing };
    await host.saveIdempotency("complete-chunk", input.idempotencyKey, input.requestFingerprint, result);
    return result;
  }
  const chunk: FileSpaceItemChunk = {
    index: geometry.index,
    offset: geometry.offset,
    length: geometry.length,
    key: geometry.key,
    status: "available",
    uploadedAt: input.now.toISOString(),
  };
  const item: FileSpaceItem = {
    ...current,
    chunks: [...chunks, chunk].sort((left, right) => left.index - right.index),
  };
  await host.updateItem(item);
  const revision = await host.advanceRevision(activeRevision);
  upload.expiresAt = uploadExpiresAt(input.now);
  await host.saveUpload(upload, "update");
  const result: CommittedChunkMutation = { status: "committed", item, revision, chunk };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("complete-chunk", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function finalizeFileUpload(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    uploadID: string;
    idempotencyKey: string;
    baseRevision: number;
    identity?: import("../storage/file-space-object-store.js").ObjectIdentity;
    requestFingerprint: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("finalize-upload", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const upload = await host.requireUpload(input.uploadID);
  const baseRevision = await host.currentRevision();
  if (upload.progressive) {
    const current = await host.requireItem(upload.item.id);
    if (current.uploadStatus !== "uploading" || current.objectKey !== upload.objectKey || current.version !== upload.item.version) {
      throw new FileSpaceConflictError(baseRevision, current.version);
    }
    if (!progressiveUploadComplete(upload, parseItemChunks(current))) {
      throw new Error("upload is missing chunks");
    }
    const item: FileSpaceItem = { ...current, uploadStatus: "complete" };
    await host.updateItem(item);
    const revision = await host.advanceRevision(baseRevision);
    await host.deleteUpload(upload.id);
    const result: CommittedItemMutation = { status: "committed", item, revision };
    await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
    await host.saveIdempotency("finalize-upload", input.idempotencyKey, input.requestFingerprint, result);
    await host.updateIdempotencyResult(upload.prepareIdempotencyKey, result);
    return result;
  }
  if (!input.identity) {
    throw new Error("uploaded object version is unavailable");
  }
  let item: FileSpaceItem;
  if (upload.operation === "replace") {
    const current = await host.requireItem(upload.item.id);
    if (current.version !== upload.baseVersion) {
      throw new FileSpaceConflictError(baseRevision, current.version);
    }
    const parentItemID = upload.replacementParentItemID === undefined ? current.parentItemID : upload.replacementParentItemID;
    const name = upload.replacementName ?? current.name;
    await host.requireParentFolder(parentItemID, { missingError: "item not found" });
    await host.requireUniqueSiblingName(parentItemID, name, current.id);
    item = {
      ...upload.item,
      name,
      parentItemID,
      version: current.version + 1,
      objectKey: upload.objectKey,
      objectETag: input.identity.etag,
      ...(input.identity.versionID ? { objectVersionID: input.identity.versionID } : {}),
      uploadStatus: "complete",
      chunks: [],
    };
    await host.updateItem(item);
    await host.recordGarbage(current, "replaced");
  } else {
    let current: FileSpaceItem | undefined;
    try {
      current = await host.requireItem(upload.item.id);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "item not found") throw error;
      try {
        const trashed = await host.requireTrashedItem(upload.item.id);
        throw new FileSpaceConflictError(baseRevision, trashed.version);
      } catch (trashError) {
        if (!(trashError instanceof Error) || trashError.message !== "item not found") throw trashError;
      }
    }
    if (current && (current.uploadStatus !== "uploading" || current.objectKey !== upload.objectKey || current.version !== upload.item.version)) {
      throw new FileSpaceConflictError(baseRevision, current.version);
    }
    await host.requireParentFolder((current ?? upload.item).parentItemID, { missingError: "item not found" });
    await host.requireUniqueSiblingName((current ?? upload.item).parentItemID, (current ?? upload.item).name, current?.id);
    item = {
      ...(current ?? upload.item),
      objectKey: upload.objectKey,
      objectETag: input.identity.etag,
      ...(input.identity.versionID ? { objectVersionID: input.identity.versionID } : {}),
      uploadStatus: "complete",
      chunks: [],
    };
    if (current) await host.updateItem(item);
    else await host.insertItem(item);
  }
  const revision = await host.advanceRevision(baseRevision);
  await host.deleteUpload(upload.id);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("finalize-upload", input.idempotencyKey, input.requestFingerprint, result);
  await host.updateIdempotencyResult(upload.prepareIdempotencyKey, result);
  return result;
}

export async function updateFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
    name?: string;
    parentItemID?: string | null;
    modifiedAt: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("update-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const current = await host.requireItem(input.itemID);
  const activeRevision = await host.currentRevision();
  if (current.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  const parentItemID = input.parentItemID === undefined ? current.parentItemID : input.parentItemID;
  const name = input.name ?? current.name;
  if (parentItemID === current.id) {
    throw new Error("item cannot contain itself");
  }
  if (current.kind === "folder" && await host.isDescendant(parentItemID, current.id)) {
    throw new Error("folder cannot move into its descendant");
  }
  await host.requireParentFolder(parentItemID, { missingError: "item not found" });
  await host.requireUniqueSiblingName(parentItemID, name, current.id);
  const item: FileSpaceItem = {
    ...current,
    parentItemID,
    name,
    version: current.version + 1,
    modifiedAt: input.modifiedAt,
  };
  await host.updateItem(item);
  const revision = await host.advanceRevision(activeRevision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("update-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function deleteFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
  },
): Promise<{ status: "committed"; itemID: string; revision: number }> {
  type Result = { status: "committed"; itemID: string; revision: number };
  const replay = await host.replay<Result>("delete-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const item = await host.requireItem(input.itemID);
  const activeRevision = await host.currentRevision();
  if (item.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, item.version);
  }
  if (item.kind === "folder" && await host.hasLiveChildren(item.id)) {
    throw new Error("folder is not empty");
  }
  await host.trashItem(item.id, input.now.toISOString());
  const revision = await host.advanceRevision(activeRevision);
  const result: Result = { status: "committed", itemID: item.id, revision };
  await host.appendChange({ revision, operation: "delete", itemID: item.id });
  await host.saveIdempotency("delete-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function restoreFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("restore-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const trashed = await host.requireTrashedItem(input.itemID);
  const activeRevision = await host.currentRevision();
  if (trashed.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, trashed.version);
  }
  await host.requireParentFolder(trashed.parentItemID);
  await host.requireUniqueSiblingName(trashed.parentItemID, trashed.name, trashed.id);
  const item: FileSpaceItem = { ...trashed, version: trashed.version + 1 };
  delete item.deletedAt;
  const objectKeys = new Set([
    ...(item.objectKey ? [item.objectKey] : []),
    ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
  ]);
  for (const objectKey of objectKeys) {
    await host.clearGarbageCandidate(objectKey);
  }
  await host.restoreItem(item);
  const revision = await host.advanceRevision(activeRevision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("restore-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}
