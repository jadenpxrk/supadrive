import type { FileSpaceItem, FileSpaceItemChunk } from "../contracts/files.js";
import { joinPrefix } from "./account-store.js";
import {
  DEFAULT_BRANCH_ID,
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
  requireUniqueSiblingName(parentItemID: string | null, name: string, excludingItemID?: string, branchID?: string, nameKey?: string): Promise<void>;
  findSiblingByName(parentItemID: string | null, name: string, excludingItemID?: string, branchID?: string, nameKey?: string): Promise<FileSpaceItem | null>;
  requireTeamQuota(bytes: number): Promise<void>;
  releaseQuotaHold(bytes: number): Promise<void>;
  newPrefixedID(kind: "item" | "upload"): string;
  requireItem(itemID: string): Promise<FileSpaceItem>;
  insertItem(item: FileSpaceItem, nameKey?: string): Promise<void>;
  updateItem(item: FileSpaceItem, nameKey?: string): Promise<void>;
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
  registerVersion(item: FileSpaceItem, revision: number): Promise<void>;
  setBranchHead(branchID: string, revision: number): Promise<void>;
  insertTombstone(branchID: string, itemID: string, deletedAt: string, revision: number): Promise<void>;
  deleteTombstone(branchID: string, itemID: string): Promise<void>;
  effectiveItems(branchID: string): Promise<FileSpaceItem[]>;
  inodeSiblings(branchID: string, inodeID: string): Promise<FileSpaceItem[]>;
};

async function requireEffectiveItem(
  host: FileSpaceItemMutationHost,
  itemID: string,
  branchID: string | undefined,
): Promise<FileSpaceItem> {
  if (branchID && branchID !== DEFAULT_BRANCH_ID) {
    const effective = await host.effectiveItems(branchID);
    const match = effective.find((candidate) => candidate.id === itemID || candidate.originItemID === itemID);
    if (match) return match;
  }
  return host.requireItem(itemID);
}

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

async function propagateInodeContent(
  host: FileSpaceItemMutationHost,
  item: FileSpaceItem,
  itemRevision: number,
): Promise<number> {
  let revision = itemRevision;
  if (!item.inodeID || item.kind !== "file") return revision;
  const branchID = item.branchID ?? DEFAULT_BRANCH_ID;
  for (const sibling of await host.inodeSiblings(branchID, item.inodeID)) {
    if (
      sibling.id === item.id
      || sibling.inodeID !== item.inodeID
      || sibling.deletedAt
      || (sibling.branchID ?? DEFAULT_BRANCH_ID) !== branchID
    ) continue;
    const next: FileSpaceItem = {
      ...sibling,
      version: Math.max(sibling.version + 1, item.version),
      modifiedAt: item.modifiedAt,
      uploadStatus: "complete",
      chunks: item.chunks ?? [],
    };
    for (const field of inodeContentFields) {
      if (item[field] === undefined) delete next[field];
      else Object.assign(next, { [field]: item[field] });
    }
    await host.updateItem(next);
    revision = await host.advanceRevision(revision);
    await host.registerVersion(next, revision);
    await host.appendChange({ revision, operation: "upsert", itemID: next.id, item: next });
  }
  return revision;
}

const inodeContentFields = [
  "objectKey",
  "objectETag",
  "objectVersionID",
  "sizeBytes",
  "contentType",
  "contentSha256",
  "slabOffset",
  "slabLength",
  "encrypted",
  "encryptionIV",
  "dekVersion",
  "mode",
  "chunkSizeBytes",
] as const satisfies ReadonlyArray<keyof FileSpaceItem>;

export async function linkFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    itemID: string;
    parentItemID: string | null;
    name: string;
    nameKey?: string;
    idempotencyKey: string;
    modifiedAt: string;
    requestFingerprint: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("link-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const branchID = input.branchID ?? DEFAULT_BRANCH_ID;
  const target = await requireEffectiveItem(host, input.itemID, branchID);
  const activeRevision = await host.currentRevision({ lock: true });
  if (target.kind !== "file" || !target.objectKey || target.uploadStatus === "uploading") {
    throw new Error("item is not a file");
  }
  if (branchID !== DEFAULT_BRANCH_ID) {
    if (input.parentItemID !== null) {
      const effective = await host.effectiveItems(branchID);
      const parent = effective.find((item) => item.id === input.parentItemID || item.originItemID === input.parentItemID);
      if (!parent || parent.kind !== "folder") {
        throw new Error("parent folder not found");
      }
    }
  } else {
    await host.requireParentFolder(input.parentItemID);
  }
  await host.requireUniqueSiblingName(input.parentItemID, input.name, undefined, branchID, input.nameKey);
  const inodeID = target.inodeID ?? target.originItemID ?? target.id;
  let revision = activeRevision;
  if (!target.inodeID) {
    revision = await host.advanceRevision(revision);
    const isCOW = (target.branchID ?? DEFAULT_BRANCH_ID) !== branchID;
    const updatedTarget: FileSpaceItem = {
      ...target,
      id: isCOW ? host.newPrefixedID("item") : target.id,
      branchID,
      ...(isCOW ? { originItemID: target.originItemID ?? target.id } : {}),
      inodeID,
      version: target.version + 1,
    };
    await (isCOW ? host.insertItem(updatedTarget) : host.updateItem(updatedTarget));
    await host.registerVersion(updatedTarget, revision);
    await host.appendChange({ revision, operation: "upsert", itemID: updatedTarget.id, item: updatedTarget });
  }
  const link: FileSpaceItem = {
    id: host.newPrefixedID("item"),
    fileSpaceID: input.fileSpaceID,
    branchID,
    parentItemID: input.parentItemID,
    kind: "file",
    name: input.name,
    version: 1,
    inodeID,
    uploadStatus: "complete",
    chunks: target.chunks ?? [],
    modifiedAt: target.modifiedAt,
  };
  for (const field of inodeContentFields) {
    if (target[field] !== undefined) Object.assign(link, { [field]: target[field] });
  }
  await host.insertItem(link, input.nameKey);
  revision = await host.advanceRevision(revision);
  await host.registerVersion(link, revision);
  await host.setBranchHead(branchID, revision);
  await host.appendChange({ revision, operation: "upsert", itemID: link.id, item: link });
  const result: CommittedItemMutation = { status: "committed", item: link, revision };
  await host.saveIdempotency("link-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function createFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: CreateFileSpaceItemStoreInput & { objectPrefix: string },
): Promise<CommittedItemMutation | UploadingItemMutation> {
  const replayed = await replayOrRefresh(host, "create-item", input);
  if (replayed) {
    return replayed;
  }

  const currentRevision = await host.currentRevision({ lock: true });
  if (!input.ignoreBaseRevision && input.baseRevision !== currentRevision) {
    throw new FileSpaceConflictError(currentRevision);
  }
  const branchID = input.branchID ?? DEFAULT_BRANCH_ID;
  if (branchID !== DEFAULT_BRANCH_ID) {
    const effective = await host.effectiveItems(branchID);
    if (input.parentItemID !== null) {
      const parent = effective.find((item) => item.id === input.parentItemID || item.originItemID === input.parentItemID);
      if (!parent || parent.kind !== "folder") {
        throw new Error("parent folder not found");
      }
    }
    const lowerTarget = input.name.toLowerCase();
    if (effective.some((item) =>
      (item.parentItemID === input.parentItemID)
      && (item.name === input.name || item.name.toLowerCase() === lowerTarget)
      && item.branchID === branchID
    )) {
      await host.requireUniqueSiblingName(input.parentItemID, input.name, undefined, branchID, input.nameKey);
    }
  } else {
    await host.requireParentFolder(input.parentItemID);
    await host.requireUniqueSiblingName(input.parentItemID, input.name, undefined, branchID, input.nameKey);
  }

  if (input.kind === "file") {
    if (input.reuseObjectKey) {
      return await withQuotaHold(host, input.sizeBytes!, async () => {
        const item: FileSpaceItem = {
          id: host.newPrefixedID("item"),
          fileSpaceID: input.fileSpaceID,
          branchID,
          parentItemID: input.parentItemID,
          kind: "file",
          name: input.name,
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          version: 1,
          sizeBytes: input.sizeBytes!,
          ...(input.contentType ? { contentType: input.contentType } : {}),
          objectKey: input.reuseObjectKey,
          ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
          ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
          ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
          ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
          ...(input.slabOffset === undefined ? {} : { slabOffset: input.slabOffset }),
          ...(input.slabLength === undefined ? {} : { slabLength: input.slabLength }),
          uploadStatus: "complete",
          chunks: [],
          modifiedAt: input.modifiedAt,
        };
        await host.insertItem(item, input.nameKey);
        const revision = await host.advanceRevision(currentRevision);
        await host.registerVersion(item, revision);
        await host.setBranchHead(branchID, revision);
        const result: CommittedItemMutation = { status: "committed", item, revision };
        await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
        await host.saveIdempotency("create-item", input.idempotencyKey, input.requestFingerprint, result);
        return result;
      });
    }
    return await withQuotaHold(host, input.sizeBytes!, async () => {
      const uploadID = host.newPrefixedID("upload");
      const item: FileSpaceItem = {
        id: host.newPrefixedID("item"),
        fileSpaceID: input.fileSpaceID,
        branchID,
        parentItemID: input.parentItemID,
        kind: "file",
        name: input.name,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        version: 1,
        sizeBytes: input.sizeBytes!,
        ...(input.contentType ? { contentType: input.contentType } : {}),
        ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
        ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
        ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
        ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
        modifiedAt: input.modifiedAt,
      };
      const upload: PendingFileUpload = {
        id: uploadID,
        fileSpaceID: input.fileSpaceID,
        operation: "create",
        item,
        objectKey: joinPrefix(input.objectPrefix, "uploads", uploadID, input.name),
        expectedSizeBytes: input.encryptedSizeBytes ?? input.sizeBytes!,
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
      await host.insertItem(visibleItem, input.nameKey);
      const revision = await host.advanceRevision(currentRevision);
      await host.setBranchHead(branchID, revision);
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
    branchID,
    parentItemID: input.parentItemID,
    kind: input.kind,
    name: input.name,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(input.kind === "symlink" && input.linkTarget !== undefined ? { linkTarget: input.linkTarget } : {}),
    version: 1,
    modifiedAt: input.modifiedAt,
  };
  await host.insertItem(item, input.nameKey);
  const revision = await host.advanceRevision(currentRevision);
  await host.registerVersion(item, revision);
  await host.setBranchHead(branchID, revision);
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
    contentSha256?: string;
    reuseObjectKey?: string;
    encrypted?: boolean;
    encryptionIV?: string;
    dekVersion?: number;
    encryptedSizeBytes?: number;
    slabOffset?: number;
    slabLength?: number;
    name?: string;
    nameKey?: string;
    mode?: number;
    parentItemID?: string | null;
    modifiedAt: string;
    objectPrefix: string;
  },
): Promise<UploadingItemMutation | CommittedItemMutation> {
  const replayed = await replayOrRefresh(host, "replace-file", input);
  if (replayed) {
    return replayed;
  }

  const current = await requireEffectiveItem(host, input.itemID, input.branchID);
  const targetBranchID = input.branchID ?? current.branchID ?? DEFAULT_BRANCH_ID;
  const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
  const activeRevision = await host.currentRevision({ lock: true });
  if (current.kind !== "file") {
    throw new Error("file not found");
  }
  if (current.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  if (current.uploadStatus === "uploading") {
    throw new FileSpaceConflictError(activeRevision, current.version);
  }
  if (input.reuseObjectKey) {
    return await withQuotaHold(host, Math.max(0, input.sizeBytes - (current.sizeBytes ?? 0)), async () => {
      const parentItemID = input.parentItemID === undefined ? current.parentItemID : input.parentItemID;
      const name = input.name ?? current.name;
      if (!isCOW) {
        await host.requireParentFolder(parentItemID, { missingError: "item not found" });
        await host.requireUniqueSiblingName(parentItemID, name, current.id, targetBranchID, input.nameKey);
      }
      const nextItem: FileSpaceItem = {
        ...current,
        id: isCOW ? host.newPrefixedID("item") : current.id,
        branchID: targetBranchID,
        ...(isCOW ? { originItemID: current.originItemID ?? current.id } : {}),
        name,
        parentItemID,
        version: current.version + 1,
        sizeBytes: input.sizeBytes,
        ...(input.contentType ? { contentType: input.contentType } : {}),
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        objectKey: input.reuseObjectKey,
        ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
        ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
        ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
        ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
        ...(input.slabOffset === undefined ? {} : { slabOffset: input.slabOffset }),
        ...(input.slabLength === undefined ? {} : { slabLength: input.slabLength }),
        uploadStatus: "complete",
        chunks: [],
        modifiedAt: input.modifiedAt,
      };
      delete nextItem.objectETag;
      delete nextItem.objectVersionID;
      if (input.slabOffset === undefined) {
        delete nextItem.slabOffset;
        delete nextItem.slabLength;
      }
      if (input.encrypted === undefined) delete nextItem.encrypted;
      if (input.encryptionIV === undefined) delete nextItem.encryptionIV;
      if (input.dekVersion === undefined) delete nextItem.dekVersion;
      await (isCOW ? host.insertItem(nextItem, input.nameKey) : host.updateItem(nextItem, input.nameKey));
      const itemRevision = await host.advanceRevision(activeRevision);
      await host.registerVersion(nextItem, itemRevision);
      await host.appendChange({ revision: itemRevision, operation: "upsert", itemID: nextItem.id, item: nextItem });
      const revision = await propagateInodeContent(host, nextItem, itemRevision);
      await host.setBranchHead(targetBranchID, revision);
      const result: CommittedItemMutation = { status: "committed", item: nextItem, revision };
      await host.saveIdempotency("replace-file", input.idempotencyKey, input.requestFingerprint, result);
      return result;
    });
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
      branchID: targetBranchID,
      ...(isCOW ? { originItemID: current.originItemID ?? current.id } : {}),
      sizeBytes: input.sizeBytes,
      ...(input.contentType ? { contentType: input.contentType } : {}),
      ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
      ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
      ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
      ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      modifiedAt: input.modifiedAt,
    };
    const upload: PendingFileUpload = {
      id: uploadID,
      fileSpaceID: input.fileSpaceID,
      operation: "replace",
      item,
      objectKey: joinPrefix(input.objectPrefix, "uploads", uploadID, item.name),
      expectedSizeBytes: input.encryptedSizeBytes ?? input.sizeBytes,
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
      if (!isCOW) {
        await host.requireParentFolder(parentItemID, { missingError: "item not found" });
        await host.requireUniqueSiblingName(parentItemID, name, current.id, targetBranchID);
      }
      const visibleItem: FileSpaceItem = {
        ...item,
        id: isCOW ? host.newPrefixedID("item") : current.id,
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
      await (isCOW ? host.insertItem(visibleItem) : host.updateItem(visibleItem));
      const revision = await host.advanceRevision(activeRevision);
      await host.setBranchHead(targetBranchID, revision);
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
    contentSha256?: string;
    encrypted?: boolean;
    encryptionIV?: string;
    dekVersion?: number;
    requestFingerprint: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("finalize-upload", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const upload = await host.requireUpload(input.uploadID);
  const baseRevision = await host.currentRevision({ lock: true });
  if (upload.progressive) {
    const current = await host.requireItem(upload.item.id);
    if (current.uploadStatus !== "uploading" || current.objectKey !== upload.objectKey || current.version !== upload.item.version) {
      throw new FileSpaceConflictError(baseRevision, current.version);
    }
    if (!progressiveUploadComplete(upload, parseItemChunks(current))) {
      throw new Error("upload is missing chunks");
    }
    const item: FileSpaceItem = {
      ...current,
      ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
      uploadStatus: "complete",
    };
    await host.updateItem(item);
    const itemRevision = await host.advanceRevision(baseRevision);
    await host.registerVersion(item, itemRevision);
    await host.appendChange({ revision: itemRevision, operation: "upsert", itemID: item.id, item });
    const revision = await propagateInodeContent(host, item, itemRevision);
    await host.setBranchHead(item.branchID ?? DEFAULT_BRANCH_ID, revision);
    await host.deleteUpload(upload.id);
    const result: CommittedItemMutation = { status: "committed", item, revision };
    await host.saveIdempotency("finalize-upload", input.idempotencyKey, input.requestFingerprint, result);
    await host.updateIdempotencyResult(upload.prepareIdempotencyKey, result);
    return result;
  }
  if (!input.identity) {
    throw new Error("uploaded object version is unavailable");
  }
  let item: FileSpaceItem;
  if (upload.operation === "replace") {
    const targetBranchID = upload.item.branchID ?? DEFAULT_BRANCH_ID;
    const current = await requireEffectiveItem(host, upload.item.id, targetBranchID);
    const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
    if (current.version !== upload.baseVersion) {
      throw new FileSpaceConflictError(baseRevision, current.version);
    }
    const parentItemID = upload.replacementParentItemID === undefined ? current.parentItemID : upload.replacementParentItemID;
    const name = upload.replacementName ?? current.name;
    if (!isCOW) {
      await host.requireParentFolder(parentItemID, { missingError: "item not found" });
      await host.requireUniqueSiblingName(parentItemID, name, current.id, targetBranchID);
    }
    item = {
      ...upload.item,
      id: isCOW ? host.newPrefixedID("item") : current.id,
      branchID: targetBranchID,
      ...(isCOW ? { originItemID: current.originItemID ?? current.id } : {}),
      name,
      parentItemID,
      version: current.version + 1,
      objectKey: upload.objectKey,
      objectETag: input.identity.etag,
      ...(input.identity.versionID ? { objectVersionID: input.identity.versionID } : {}),
      ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
      ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
      ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
      ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
      uploadStatus: "complete",
      chunks: [],
    };
    delete item.slabOffset;
    delete item.slabLength;
    await (isCOW ? host.insertItem(item) : host.updateItem(item));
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
    const targetBranchID = (current ?? upload.item).branchID ?? DEFAULT_BRANCH_ID;
    if (targetBranchID === DEFAULT_BRANCH_ID) {
      await host.requireParentFolder((current ?? upload.item).parentItemID, { missingError: "item not found" });
      await host.requireUniqueSiblingName((current ?? upload.item).parentItemID, (current ?? upload.item).name, current?.id, targetBranchID);
    }
    item = {
      ...(current ?? upload.item),
      objectKey: upload.objectKey,
      objectETag: input.identity.etag,
      ...(input.identity.versionID ? { objectVersionID: input.identity.versionID } : {}),
      ...(input.contentSha256 ? { contentSha256: input.contentSha256 } : {}),
      ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
      ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
      ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
      uploadStatus: "complete",
      chunks: [],
    };
    delete item.slabOffset;
    delete item.slabLength;
    if (current) await host.updateItem(item);
    else await host.insertItem(item);
  }
  const itemRevision = await host.advanceRevision(baseRevision);
  await host.registerVersion(item, itemRevision);
  await host.appendChange({ revision: itemRevision, operation: "upsert", itemID: item.id, item });
  const revision = await propagateInodeContent(host, item, itemRevision);
  await host.setBranchHead(item.branchID ?? DEFAULT_BRANCH_ID, revision);
  await host.deleteUpload(upload.id);
  const result: CommittedItemMutation = { status: "committed", item, revision };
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
    mode?: number;
    parentItemID?: string | null;
    modifiedAt: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("update-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const current = await requireEffectiveItem(host, input.itemID, input.branchID);
  const targetBranchID = input.branchID ?? current.branchID ?? DEFAULT_BRANCH_ID;
  const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
  const activeRevision = await host.currentRevision({ lock: true });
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
  if (!isCOW) {
    await host.requireParentFolder(parentItemID, { missingError: "item not found" });
    await host.requireUniqueSiblingName(parentItemID, name, current.id, targetBranchID);
  }
  const item: FileSpaceItem = {
    ...current,
    id: isCOW ? host.newPrefixedID("item") : current.id,
    branchID: targetBranchID,
    ...(isCOW ? { originItemID: current.originItemID ?? current.id } : {}),
    parentItemID,
    name,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    version: current.version + 1,
    modifiedAt: input.modifiedAt,
  };
  await (isCOW ? host.insertItem(item) : host.updateItem(item));
  const itemRevision = await host.advanceRevision(activeRevision);
  await host.registerVersion(item, itemRevision);
  await host.appendChange({ revision: itemRevision, operation: "upsert", itemID: item.id, item });
  const revision = await propagateInodeContent(host, item, itemRevision);
  await host.setBranchHead(targetBranchID, revision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.saveIdempotency("update-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}

export async function renameFileSpaceItem(
  host: FileSpaceItemMutationHost,
  input: FileSpaceScopeInput & {
    itemID: string;
    targetParentItemID: string | null;
    targetName: string;
    nameKey?: string;
    replace: boolean;
    idempotencyKey: string;
    modifiedAt: string;
    requestFingerprint: string;
  },
): Promise<CommittedItemMutation> {
  const replay = await host.replay<CommittedItemMutation>("rename-item", input.idempotencyKey, input.requestFingerprint);
  if (replay) {
    return replay;
  }
  const current = await requireEffectiveItem(host, input.itemID, input.branchID);
  const targetBranchID = input.branchID ?? current.branchID ?? DEFAULT_BRANCH_ID;
  const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
  let activeRevision = await host.currentRevision({ lock: true });
  if (input.targetParentItemID === current.id) {
    throw new Error("item cannot contain itself");
  }
  if (current.kind === "folder" && await host.isDescendant(input.targetParentItemID, current.id)) {
    throw new Error("folder cannot move into its descendant");
  }
  if (targetBranchID === DEFAULT_BRANCH_ID) {
    await host.requireParentFolder(input.targetParentItemID, { missingError: "item not found" });
  }
  let existing: FileSpaceItem | null;
  if (targetBranchID !== DEFAULT_BRANCH_ID) {
    const effective = await host.effectiveItems(targetBranchID);
    const lowerTarget = input.targetName.toLowerCase();
    existing = effective.find((candidate) =>
      candidate.parentItemID === input.targetParentItemID
      && candidate.id !== current.id
      && candidate.id !== current.originItemID
      && candidate.name.toLowerCase() === lowerTarget,
    ) ?? null;
  } else {
    existing = await host.findSiblingByName(input.targetParentItemID, input.targetName, current.id, targetBranchID, input.nameKey);
  }
  if (existing) {
    if (!input.replace) {
      throw new Error("resource already exists");
    }
    if (current.kind === "folder" && existing.kind !== "folder") {
      throw new Error("cannot replace non-directory with directory");
    }
    if (current.kind !== "folder" && existing.kind === "folder") {
      throw new Error("cannot replace directory with non-directory");
    }
    if (existing.kind === "folder" && await host.hasLiveChildren(existing.id)) {
      throw new Error("folder is not empty");
    }
    const existingIsCOW = (existing.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
    activeRevision = await host.advanceRevision(activeRevision);
    if (existingIsCOW) {
      await host.insertTombstone(targetBranchID, existing.originItemID ?? existing.id, input.now.toISOString(), activeRevision);
    } else {
      await host.trashItem(existing.id, input.now.toISOString());
      await host.insertTombstone(targetBranchID, existing.id, input.now.toISOString(), activeRevision);
      if (existing.originItemID) {
        await host.insertTombstone(targetBranchID, existing.originItemID, input.now.toISOString(), activeRevision);
      }
    }
    await host.setBranchHead(targetBranchID, activeRevision);
    await host.appendChange({ revision: activeRevision, operation: "delete", itemID: existing.id });
  }
  const item: FileSpaceItem = {
    ...current,
    id: isCOW ? host.newPrefixedID("item") : current.id,
    branchID: targetBranchID,
    ...(isCOW ? { originItemID: current.originItemID ?? current.id } : {}),
    parentItemID: input.targetParentItemID,
    name: input.targetName,
    version: current.version + 1,
    modifiedAt: input.modifiedAt,
  };
  await (isCOW ? host.insertItem(item, input.nameKey) : host.updateItem(item, input.nameKey));
  const revision = await host.advanceRevision(activeRevision);
  await host.registerVersion(item, revision);
  await host.setBranchHead(targetBranchID, revision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("rename-item", input.idempotencyKey, input.requestFingerprint, result);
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
  const item = await requireEffectiveItem(host, input.itemID, input.branchID);
  const targetBranchID = input.branchID ?? item.branchID ?? DEFAULT_BRANCH_ID;
  const isCOW = (item.branchID ?? DEFAULT_BRANCH_ID) !== targetBranchID;
  const activeRevision = await host.currentRevision({ lock: true });
  if (item.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, item.version);
  }
  if (item.kind === "folder") {
    if (targetBranchID !== DEFAULT_BRANCH_ID) {
      const effective = await host.effectiveItems(targetBranchID);
      if (effective.some((candidate) => candidate.parentItemID === item.id || (item.originItemID && candidate.parentItemID === item.originItemID))) {
        throw new Error("folder is not empty");
      }
    } else if (await host.hasLiveChildren(item.id)) {
      throw new Error("folder is not empty");
    }
  }
  const revision = await host.advanceRevision(activeRevision);
  const deletedAt = input.now.toISOString();
  if (isCOW) {
    await host.insertTombstone(targetBranchID, item.originItemID ?? item.id, deletedAt, revision);
  } else {
    await host.trashItem(item.id, deletedAt);
    await host.insertTombstone(targetBranchID, item.id, deletedAt, revision);
    if (item.originItemID) {
      await host.insertTombstone(targetBranchID, item.originItemID, deletedAt, revision);
    }
  }
  await host.setBranchHead(targetBranchID, revision);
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
  const activeRevision = await host.currentRevision({ lock: true });
  if (trashed.version !== input.baseVersion) {
    throw new FileSpaceConflictError(activeRevision, trashed.version);
  }
  await host.requireParentFolder(trashed.parentItemID);
  await host.requireUniqueSiblingName(trashed.parentItemID, trashed.name, trashed.id, trashed.branchID ?? DEFAULT_BRANCH_ID);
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
  const branchID = item.branchID ?? DEFAULT_BRANCH_ID;
  await host.deleteTombstone(branchID, item.id);
  await host.registerVersion(item, revision);
  await host.setBranchHead(branchID, revision);
  const result: CommittedItemMutation = { status: "committed", item, revision };
  await host.appendChange({ revision, operation: "upsert", itemID: item.id, item });
  await host.saveIdempotency("restore-item", input.idempotencyKey, input.requestFingerprint, result);
  return result;
}
