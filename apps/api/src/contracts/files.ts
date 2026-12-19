import { z } from "zod";

import { idSchema } from "./account.js";
import { thumbnailJPEGSchema } from "./thumbnails.js";

const revisionSchema = z.number().int().nonnegative();
const versionSchema = z.number().int().positive();
const deviceIDSchema = z.string().trim().min(1).max(512);
const idempotencyKeySchema = z.string().trim().min(1).max(200);
const contentTypeSchema = z.string().trim().min(1).max(255);
const objectKeySchema = z.string().min(1).max(2048);
const itemNameSchema = z.string().trim().min(1).max(255).refine(
  (name) => name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\"),
  "item name must be a single path component",
);
export const branchIDSchema = z.string().trim().min(1).max(255);
const modeSchema = z.number().int().min(0).max(0o177777);
const linkTargetSchema = z.string().min(1).max(4096);
const chunkSizeBytesSchema = z.number().int().min(1).max(1 << 30);
export const maxProgressiveChunkCount = 10_000;

function requireBoundedChunkCount(input: { sizeBytes?: number; chunkSizeBytes?: number }, context: z.RefinementCtx): void {
  if (input.chunkSizeBytes === undefined || input.sizeBytes === undefined) return;
  if (Math.ceil(input.sizeBytes / input.chunkSizeBytes) > maxProgressiveChunkCount) {
    context.addIssue({ code: "custom", path: ["chunkSizeBytes"], message: "progressive upload requires too many chunks" });
  }
}

export const createFileSpaceItemSchema = z.object({
  thumbnailJPEG: thumbnailJPEGSchema.optional(),
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  baseRevision: revisionSchema,
  kind: z.enum(["file", "folder", "symlink"]),
  branchID: branchIDSchema.optional(),
  parentItemID: idSchema.nullable().optional(),
  name: itemNameSchema,
  mode: modeSchema.optional(),
  linkTarget: linkTargetSchema.optional(),
  contentType: contentTypeSchema.optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  chunkSizeBytes: chunkSizeBytesSchema.optional(),
  modifiedAt: z.string().datetime().optional(),
}).superRefine((input, context) => {
  if (input.kind === "file") {
    if (input.sizeBytes === undefined) {
      context.addIssue({ code: "custom", path: ["sizeBytes"], message: "sizeBytes is required for files" });
    }
    if (input.linkTarget !== undefined) {
      context.addIssue({ code: "custom", path: ["linkTarget"], message: "files cannot have linkTarget" });
    }
  }
  if (input.kind === "folder" && (input.contentType !== undefined || input.sizeBytes !== undefined || input.chunkSizeBytes !== undefined || input.thumbnailJPEG !== undefined || input.linkTarget !== undefined)) {
    context.addIssue({ code: "custom", path: ["kind"], message: "folders cannot have file content" });
  }
  if (input.kind === "symlink") {
    if (input.linkTarget === undefined) {
      context.addIssue({ code: "custom", path: ["linkTarget"], message: "linkTarget is required for symlinks" });
    }
    if (input.contentType !== undefined || input.sizeBytes !== undefined || input.chunkSizeBytes !== undefined || input.thumbnailJPEG !== undefined) {
      context.addIssue({ code: "custom", path: ["kind"], message: "symlinks cannot have file content" });
    }
  }
  requireBoundedChunkCount(input, context);
});

export const prepareFileReplacementSchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  baseRevision: revisionSchema,
  baseVersion: versionSchema,
  contentType: contentTypeSchema.optional(),
  sizeBytes: z.number().int().nonnegative(),
  chunkSizeBytes: chunkSizeBytesSchema.optional(),
  reuseChunkIndexes: z.array(z.number().int().nonnegative()).max(maxProgressiveChunkCount).optional(),
  modifiedAt: z.string().datetime().optional(),
  name: itemNameSchema.optional(),
  parentItemID: idSchema.nullable().optional(),
}).superRefine((input, context) => {
  requireBoundedChunkCount(input, context);
  if (input.reuseChunkIndexes !== undefined && input.chunkSizeBytes === undefined) {
    context.addIssue({ code: "custom", path: ["reuseChunkIndexes"], message: "chunk reuse requires a progressive upload" });
  }
});

export const finalizeFileUploadSchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  baseRevision: revisionSchema,
});

export const chunkUploadGrantSchema = z.object({
  deviceID: deviceIDSchema,
  index: z.number().int().nonnegative(),
});

export const completeChunkUploadSchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
});

export const chunkIndexParamSchema = z.coerce.number().int().nonnegative();

export const fileSpaceItemChunkSchema = z.object({
  index: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  key: objectKeySchema,
  status: z.literal("available"),
  uploadedAt: z.string(),
});

export const updateFileSpaceItemSchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  baseRevision: revisionSchema,
  baseVersion: versionSchema,
  name: itemNameSchema.optional(),
  parentItemID: idSchema.nullable().optional(),
}).refine((input) => input.name !== undefined || input.parentItemID !== undefined, {
  message: "name or parentItemID is required",
});

export const deleteFileSpaceItemSchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  baseRevision: revisionSchema,
  baseVersion: versionSchema,
});

export const restoreFileSpaceItemSchema = deleteFileSpaceItemSchema;

export const createFileSpaceItemLinkSchema = z.object({
  expiresInSeconds: z.number().int().min(60).max(7 * 24 * 60 * 60).default(86_400),
});

export const fileSpaceItemsQuerySchema = z.object({
  parentItemID: z.string().trim().min(1).max(512).optional(),
  branch: branchIDSchema.optional(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});

export const fileSpaceChangesQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const fileSpaceEventsQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  branch: branchIDSchema.optional(),
});

export const fileSpaceRevisionEventSchema = z.object({
  fileSpaceID: idSchema,
  revision: revisionSchema,
  branchID: branchIDSchema.optional(),
  emittedAt: z.string().datetime(),
});

export const registerFileProviderPushTokenSchema = z.object({
  deviceID: deviceIDSchema,
  pushToken: z.string().max(512).regex(/^[0-9a-f]{64,}$/i),
  environment: z.enum(["sandbox", "production"]),
});

export const priorityRequestSchema = z.object({
  schemaVersion: z.number().int().optional(),
  requestID: idSchema,
  fileID: idSchema,
  path: z.string().min(1).max(4096),
  requestedOffset: z.number().int().nonnegative(),
  requestedLength: z.number().int().positive(),
  chunks: z.array(z.object({
    index: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive(),
    key: objectKeySchema,
  })).max(maxProgressiveChunkCount),
  requestingDeviceID: deviceIDSchema,
  createdAt: z.string(),
});
export const publishPrioritySchema = z.object({
  deviceID: deviceIDSchema,
  idempotencyKey: idempotencyKeySchema,
  request: priorityRequestSchema,
});

export const fileSpaceItemSchema = z.object({
  id: idSchema,
  fileSpaceID: idSchema,
  branchID: branchIDSchema.optional(),
  parentItemID: idSchema.nullable(),
  kind: z.enum(["file", "folder", "symlink"]),
  name: itemNameSchema,
  mode: modeSchema.optional(),
  linkTarget: linkTargetSchema.optional(),
  version: versionSchema,
  sizeBytes: z.number().int().nonnegative().optional(),
  contentType: contentTypeSchema.optional(),
  modifiedAt: z.string(),
  objectKey: z.string().min(1).optional(),
  objectETag: z.string().min(1).optional(),
  objectVersionID: z.string().min(1).optional(),
  contentSha256: z.string().min(1).optional(),
  originItemID: idSchema.nullable().optional(),
  inodeID: idSchema.optional(),
  nlink: z.number().int().positive().optional(),
  encrypted: z.boolean().optional(),
  encryptionIV: z.string().min(1).optional(),
  dekVersion: z.number().int().positive().optional(),
  slabOffset: z.number().int().nonnegative().optional(),
  slabLength: z.number().int().positive().optional(),
  chunkSizeBytes: z.number().int().positive().optional(),
  source: z.string().optional(),
  workspace: z.string().optional(),
  bucket: z.string().optional(),
  region: z.string().optional(),
  endpoint: z.string().optional(),
  tags: z.array(z.string()).optional(),
  uploadStatus: z.string().optional(),
  chunks: z.array(z.record(z.string(), z.unknown())).optional(),
  deletedAt: z.string().optional(),
});

export const legacyControlManifestSchema = z.object({
  revision: revisionSchema.optional(),
  files: z.array(z.object({
    fileID: z.string().optional(),
    version: versionSchema.optional(),
    path: z.string().min(1),
    logicalSizeBytes: z.number().int().nonnegative(),
    modifiedTime: z.string(),
    workspace: z.string().optional(),
    source: z.string().optional(),
    type: z.string().optional(),
    bucket: z.string().optional(),
    region: z.string().optional(),
    key: z.string().optional(),
    endpoint: z.string().optional(),
    tags: z.array(z.string()).optional(),
    uploadStatus: z.string().optional(),
    chunkSizeBytes: z.number().int().positive().optional(),
    chunks: z.array(z.record(z.string(), z.unknown())).optional(),
  })).default([]),
  directories: z.array(z.object({
    itemID: z.string().optional(),
    version: versionSchema.optional(),
    path: z.string().min(1),
    modifiedTime: z.string().optional(),
  })).optional(),
});

export const fileSpaceChangeSchema = z.object({
  revision: versionSchema,
  operation: z.enum(["upsert", "delete"]),
  itemID: idSchema,
  item: fileSpaceItemSchema.optional(),
});

export type CreateFileSpaceItem = z.infer<typeof createFileSpaceItemSchema>;
export type PrepareFileReplacement = z.infer<typeof prepareFileReplacementSchema>;
export type FinalizeFileUpload = z.infer<typeof finalizeFileUploadSchema>;
export type ChunkUploadGrant = z.infer<typeof chunkUploadGrantSchema>;
export type CompleteChunkUpload = z.infer<typeof completeChunkUploadSchema>;
export type FileSpaceItemChunk = z.infer<typeof fileSpaceItemChunkSchema>;
export type UpdateFileSpaceItem = z.infer<typeof updateFileSpaceItemSchema>;
export type DeleteFileSpaceItem = z.infer<typeof deleteFileSpaceItemSchema>;
export type RestoreFileSpaceItem = z.infer<typeof restoreFileSpaceItemSchema>;
export type FileSpaceItem = z.infer<typeof fileSpaceItemSchema>;
export type FileSpaceChange = z.infer<typeof fileSpaceChangeSchema>;
export type FileSpaceRevisionEvent = z.infer<typeof fileSpaceRevisionEventSchema>;
export type FileSpaceKeyRevokedEvent = {
  type: "key_revoked";
  fileSpaceID: string;
  keyIDs: string[];
  emittedAt: string;
};
export type FileSpaceEvent = FileSpaceRevisionEvent | FileSpaceKeyRevokedEvent;
export type RegisterFileProviderPushToken = z.infer<typeof registerFileProviderPushTokenSchema>;
export type LegacyControlManifest = z.infer<typeof legacyControlManifestSchema>;
