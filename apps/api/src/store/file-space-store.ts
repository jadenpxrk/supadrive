import type { BranchConflict, BranchSummary, FileVersionEntry, LandBranchPreview, LandBranchResult } from "../contracts/branches.js";
import { maxProgressiveChunkCount, type FileSpaceChange, type FileSpaceItem, type FileSpaceItemChunk, type LegacyControlManifest } from "../contracts/files.js";
import type { z } from "zod";
import type { priorityRequestSchema } from "../contracts/files.js";
import type { StorageDefaults, StorageGrantContext } from "./account-store.js";
import type { ObjectIdentity } from "../storage/file-space-object-store.js";

export type FileSpaceScopeInput = {
  teamID: string;
  workspaceID: string;
  fileSpaceID: string;
  token: string;
  now: Date;
  storage: StorageDefaults;
  minAccess?: "read" | "write";
  branchID?: string;
  resolvedContext?: StorageGrantContext;
};

export const DEFAULT_BRANCH_ID = "main";

export function itemNameKey(name: string, caseSensitive: boolean): string {
  return caseSensitive ? name : name.toLowerCase();
}

export type CreateFileSpaceItemStoreInput = FileSpaceScopeInput & {
  beforePublish?: (item: FileSpaceItem) => Promise<void>;
  deviceID: string;
  idempotencyKey: string;
  baseRevision: number;
  ignoreBaseRevision?: boolean;
  kind: "file" | "folder" | "symlink";
  branchID?: string;
  parentItemID: string | null;
  name: string;
  mode?: number;
  linkTarget?: string;
  contentType?: string;
  sizeBytes?: number;
  chunkSizeBytes?: number;
  contentSha256?: string;
  reuseObjectKey?: string;
  originItemID?: string | null;
  encrypted?: boolean;
  encryptionIV?: string;
  dekVersion?: number;
  encryptedSizeBytes?: number;
  slabOffset?: number;
  slabLength?: number;
  nameKey?: string;
  modifiedAt: string;
  requestFingerprint: string;
};

export type CommittedItemMutation = {
  status: "committed";
  item: FileSpaceItem;
  revision: number;
};

export type PendingFileUpload = {
  id: string;
  fileSpaceID: string;
  operation: "create" | "replace";
  item: FileSpaceItem;
  objectKey: string;
  expectedSizeBytes: number;
  reservedBytes: number;
  baseRevision: number;
  baseVersion?: number;
  prepareIdempotencyKey: string;
  prepareRequestFingerprint: string;
  createdAt: string;
  expiresAt: string;
  replacementName?: string;
  replacementParentItemID?: string | null;
  progressive?: { chunkSizeBytes: number };
};

export function isWholeFileCreateUpload(upload: PendingFileUpload): boolean {
  return upload.operation === "create" && upload.progressive === undefined;
}

export type UploadingItemMutation = {
  status: "uploading";
  item: FileSpaceItem;
  upload: PendingFileUpload;
  revision?: number;
};

export type CommittedChunkMutation = {
  status: "committed";
  item: FileSpaceItem;
  revision: number;
  chunk: FileSpaceItemChunk;
};

export type FileSpaceSnapshot = {
  revision: number;
  items: FileSpaceItem[];
};

export type FileSpaceItemPage = {
  revision: number;
  items: FileSpaceItem[];
  nextCursor: string | null;
};

export type ResolvedFileSpacePaths = {
  revision: number;
  items: Array<FileSpaceItem | null>;
  linkCounts: Record<string, number>;
};

export type FileSpaceGarbageCandidate = {
  fileSpaceID: string;
  teamID: string;
  bucket: string;
  region: string;
  endpointURL?: string;
  storagePrefix: string;
  objectKey: string;
  objectVersionID?: string;
  attempts: number;
  nextAttemptAt: string;
  claimToken?: string;
  claimExpiresAt?: string;
};

export type FileSpaceBootstrapState = { bootstrapped: boolean; revision: number; publishedRevision: number };

export type FileSpaceStore = {
  claimFileSpaceGarbageCandidates(input: {
    fileSpaceID?: string;
    limit?: number;
    now: Date;
    claimToken: string;
    claimExpiresAt: Date;
  }): Promise<FileSpaceGarbageCandidate[]>;
  retryFileSpaceGarbageCandidate(input: {
    candidate: FileSpaceGarbageCandidate;
    now: Date;
    error: string;
  }): Promise<void>;
  completeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void>;
  fileSpaceGarbageCandidates(input?: { fileSpaceID?: string; limit?: number }): Promise<FileSpaceGarbageCandidate[]>;
  removeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void>;
  registerFileProviderPushToken(input: FileSpaceScopeInput & { deviceID: string; pushToken: string; environment: "sandbox" | "production" }): Promise<void>;
  fileProviderPushTokens(input: FileSpaceScopeInput): Promise<Array<{ deviceID: string; token: string; environment: "sandbox" | "production" }>>;
  bootstrapFileSpace(input: FileSpaceScopeInput & { manifest: LegacyControlManifest | null }): Promise<boolean>;
  fileSpaceBootstrapState(input: FileSpaceScopeInput): Promise<FileSpaceBootstrapState>;
  markFileSpacePublished(input: FileSpaceScopeInput & { revision: number }): Promise<boolean>;
  claimPriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string; request: z.infer<typeof priorityRequestSchema> }): Promise<{ status: "new" | "replay"; requests: Array<z.infer<typeof priorityRequestSchema>> }>;
  releasePriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<void>;
  assertItemWrite(input: FileSpaceScopeInput & { itemID: string | null }): Promise<void>;
  createFileSpaceItem(input: CreateFileSpaceItemStoreInput & { objectPrefix: string }): Promise<CommittedItemMutation | UploadingItemMutation>;
  prepareFileReplacement(input: FileSpaceScopeInput & {
    deviceID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    itemID: string;
    sizeBytes: number;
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
    requestFingerprint: string;
  }): Promise<UploadingItemMutation | CommittedItemMutation>;
  pendingFileUpload(input: FileSpaceScopeInput & { uploadID: string }): Promise<PendingFileUpload>;
  completedChunkUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedChunkMutation | null>;
  completeChunkUpload(input: FileSpaceScopeInput & {
    uploadID: string;
    index: number;
    idempotencyKey: string;
    requestFingerprint: string;
  }): Promise<CommittedChunkMutation>;
  finalizedFileUpload(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<CommittedItemMutation | null>;
  finalizeFileUpload(input: FileSpaceScopeInput & {
    uploadID: string;
    idempotencyKey: string;
    baseRevision: number;
    identity?: ObjectIdentity;
    contentSha256?: string;
    encrypted?: boolean;
    encryptionIV?: string;
    dekVersion?: number;
    requestFingerprint: string;
  }): Promise<CommittedItemMutation>;
  updateFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    name?: string;
    mode?: number;
    parentItemID?: string | null;
    modifiedAt: string;
    requestFingerprint: string;
  }): Promise<CommittedItemMutation>;
  renameFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string;
    targetParentItemID: string | null;
    targetName: string;
    nameKey?: string;
    replace: boolean;
    idempotencyKey: string;
    modifiedAt: string;
    requestFingerprint: string;
  }): Promise<CommittedItemMutation>;
  linkFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string;
    parentItemID: string | null;
    name: string;
    nameKey?: string;
    idempotencyKey: string;
    modifiedAt: string;
    requestFingerprint: string;
  }): Promise<CommittedItemMutation>;
  deleteFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
  }): Promise<{ status: "committed"; itemID: string; revision: number }>;
  restoreFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string;
    idempotencyKey: string;
    baseRevision: number;
    baseVersion: number;
    requestFingerprint: string;
  }): Promise<CommittedItemMutation>;
  fileSpaceTrash(input: FileSpaceScopeInput): Promise<FileSpaceSnapshot>;
  emptyFileSpaceTrash(input: FileSpaceScopeInput): Promise<{ removed: number }>;
  fileSpaceChanges(input: FileSpaceScopeInput & { after: number; limit: number }): Promise<{
    revision: number;
    changes: FileSpaceChange[];
    hasMore: boolean;
    snapshotRequired?: boolean;
  }>;
  // systemView returns every live item regardless of the caller's folder
  // grants; it exists for control-manifest publication, never for responses.
  fileSpaceSnapshot(input: FileSpaceScopeInput & { systemView?: boolean; branchID?: string }): Promise<FileSpaceSnapshot>;
  listFileSpaceItems(input: FileSpaceScopeInput & {
    branchID?: string;
    parentItemID?: string | null;
    cursor?: string;
    limit: number;
  }): Promise<FileSpaceItemPage>;
  resolveFileSpacePaths(input: FileSpaceScopeInput & {
    branchID?: string;
    paths: string[][];
    includeLinkCounts?: boolean;
  }): Promise<ResolvedFileSpacePaths>;
  fileSpaceInodeLinkCounts(input: FileSpaceScopeInput & {
    branchID?: string;
    inodeIDs: string[];
  }): Promise<Record<string, number>>;
  findAuthorizedObjectIdentity(input: FileSpaceScopeInput & { objectKey: string }): Promise<{ versionID?: string; etag?: string } | null>;
  principalScopeHash(input: FileSpaceScopeInput): Promise<string>;
  findBlobBySha256(input: FileSpaceScopeInput & { contentSha256: string }): Promise<{ objectKey: string; sizeBytes: number; contentSha256: string; dekVersion?: number } | null>;
  createBranch(input: FileSpaceScopeInput & { name: string; fromBranchID?: string }): Promise<BranchSummary>;
  listBranches(input: FileSpaceScopeInput): Promise<BranchSummary[]>;
  deleteBranch(input: FileSpaceScopeInput & { branchID: string }): Promise<void>;
  previewLandBranch(input: FileSpaceScopeInput & { sourceBranchID: string; targetBranchID?: string }): Promise<LandBranchPreview>;
  landBranch(input: FileSpaceScopeInput & {
    sourceBranchID: string;
    targetBranchID?: string;
    strategy?: "fail" | "source_wins";
  }): Promise<LandBranchResult>;
  listFileVersions(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    limit?: number;
  }): Promise<FileVersionEntry[]>;
  revertFileVersion(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    targetVersion: number;
  }): Promise<CommittedItemMutation>;
};

export class BranchConflictError extends Error {
  constructor(readonly conflicts: BranchConflict[]) {
    super("branch conflict");
  }
}

export class FileSpaceConflictError extends Error {
  constructor(
    readonly currentRevision: number,
    readonly currentVersion?: number,
  ) {
    super("filespace version conflict");
  }
}

export type FileSpaceIdempotencyRecord = {
  operation: string;
  requestFingerprint: string;
  result: unknown;
};

export type FileSpaceChangeRecord = FileSpaceChange;

export type ProgressiveChunkGeometry = {
  index: number;
  offset: number;
  length: number;
  key: string;
};

export function progressiveChunkCount(expectedSizeBytes: number, chunkSizeBytes: number): number {
  if (chunkSizeBytes <= 0) throw new Error("chunk size is invalid");
  return Math.ceil(Math.max(0, expectedSizeBytes) / chunkSizeBytes);
}

export function progressiveChunkObjectKey(baseObjectKey: string, index: number): string {
  return `${baseObjectKey}.chunk-${String(index).padStart(6, "0")}`;
}

/**
 * Progressive chunk POSTs publish their object before the completion mutation
 * records the chunk in the item, so cleanup must use the upload geometry too.
 */
export function pendingUploadObjectKeys(upload: PendingFileUpload): string[] {
  const keys = new Set<string>([
    upload.objectKey,
    ...(upload.item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
  ]);
  if (!upload.progressive) return [...keys];

  const count = progressiveChunkCount(upload.expectedSizeBytes, upload.progressive.chunkSizeBytes);
  if (!Number.isSafeInteger(count) || count < 0 || count > maxProgressiveChunkCount) return [...keys];
  for (let index = 0; index < count; index += 1) {
    keys.add(progressiveChunkObjectKey(upload.objectKey, index));
  }
  return [...keys];
}

export function progressiveChunkGeometry(upload: PendingFileUpload, index: number): ProgressiveChunkGeometry {
  if (!upload.progressive) throw new Error("upload chunk is invalid: upload is not progressive");
  const chunkSizeBytes = upload.progressive.chunkSizeBytes;
  const count = progressiveChunkCount(upload.expectedSizeBytes, chunkSizeBytes);
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new Error("upload chunk is invalid: chunk index is out of range");
  }
  const offset = index * chunkSizeBytes;
  return {
    index,
    offset,
    length: Math.min(chunkSizeBytes, upload.expectedSizeBytes - offset),
    key: progressiveChunkObjectKey(upload.objectKey, index),
  };
}

export function progressiveUploadComplete(upload: PendingFileUpload, chunks: FileSpaceItemChunk[]): boolean {
  if (!upload.progressive) return false;
  const count = progressiveChunkCount(upload.expectedSizeBytes, upload.progressive.chunkSizeBytes);
  const seen = new Set<number>();
  let availableBytes = 0;
  for (const chunk of chunks) {
    if (seen.has(chunk.index)) continue;
    seen.add(chunk.index);
    if (chunk.index < 0 || chunk.index >= count) return false;
    availableBytes += chunk.length;
  }
  return seen.size === count && availableBytes === upload.expectedSizeBytes;
}

export function parseItemChunks(item: FileSpaceItem): FileSpaceItemChunk[] {
  return (item.chunks ?? []).flatMap((chunk) => {
    const index = chunk.index;
    const offset = chunk.offset;
    const length = chunk.length;
    const key = chunk.key;
    if (typeof index !== "number" || typeof offset !== "number" || typeof length !== "number" || typeof key !== "string") return [];
    return [{
      index, offset, length, key,
      status: "available" as const,
      uploadedAt: typeof chunk.uploadedAt === "string" ? chunk.uploadedAt : "",
    }];
  });
}

export function countInodeLinks(items: FileSpaceItem[], inodeIDs: Iterable<string>): Record<string, number> {
  const needed = new Set(inodeIDs);
  const counts: Record<string, number> = {};
  if (needed.size === 0) return counts;
  for (const item of items) {
    if (item.inodeID && needed.has(item.inodeID)) {
      counts[item.inodeID] = (counts[item.inodeID] ?? 0) + 1;
    }
  }
  return counts;
}

export function resolvePathsFromSnapshot(
  snapshot: FileSpaceSnapshot,
  paths: string[][],
  caseSensitive: boolean,
  includeLinkCounts?: boolean,
): ResolvedFileSpacePaths {
  const byParentAndName = new Map<string, FileSpaceItem>();
  for (const item of snapshot.items) {
    byParentAndName.set(`${item.parentItemID ?? ""}\0${itemNameKey(item.name, caseSensitive)}`, item);
  }
  const items: Array<FileSpaceItem | null> = paths.map((segments) => {
    if (segments.length === 0) return null;
    let currentParentID = "";
    let current: FileSpaceItem | null = null;
    for (let i = 0; i < segments.length; i += 1) {
      const match = byParentAndName.get(`${currentParentID}\0${itemNameKey(segments[i]!, caseSensitive)}`) ?? null;
      if (!match || (i < segments.length - 1 && match.kind !== "folder")) return null;
      current = match;
      currentParentID = match.id;
    }
    return current;
  });
  const linkCounts = includeLinkCounts
    ? countInodeLinks(snapshot.items, items.flatMap((item) => item?.inodeID ? [item.inodeID] : []))
    : {};
  return { revision: snapshot.revision, items, linkCounts };
}
