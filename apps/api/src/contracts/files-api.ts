import { z } from "zod";

import { branchIDSchema } from "./files.js";

const pathSchema = z.string().min(1).max(4096);
const modeSchema = z.number().int().min(0).max(0o177777);
const contentTypeSchema = z.string().trim().min(1).max(255);
const linkTargetSchema = z.string().min(1).max(4096);
const nameKeySchema = z.string().trim().min(1).max(255);
const sha256Schema = z.string().min(1).max(128);
const encryptionIVSchema = z.string().min(1).max(255);
const dekVersionSchema = z.number().int().positive();
const lockOwnerSchema = z.string().min(1).max(256);

export const filesTreeQuerySchema = z.object({
  path: z.string().max(4096).default("/"),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(1000),
  branch: branchIDSchema.optional(),
});

export const filesStatQuerySchema = z.object({
  path: z.string().max(4096).default("/"),
  branch: branchIDSchema.optional(),
});

export const filesContentGetQuerySchema = z.object({
  path: pathSchema,
  branch: branchIDSchema.optional(),
  redirect: z.enum(["true", "false"]).default("true"),
});

export const filesContentPutQuerySchema = z.object({
  path: pathSchema,
  branch: branchIDSchema.optional(),
  mkdirs: z.enum(["true", "false"]).default("false"),
  mode: z.coerce.number().int().min(0).max(0o177777).optional(),
  overwrite: z.enum(["true", "false"]).default("true"),
  offset: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});

export const filesStatsSchema = z.object({
  paths: z.array(z.string().max(4096)).min(1).max(64),
  branch: branchIDSchema.optional(),
});

export const filesSyncSchema = z.object({
  branch: branchIDSchema.optional(),
});

export const filesLinkSchema = z.object({
  targetPath: pathSchema,
  linkPath: pathSchema,
  branch: branchIDSchema.optional(),
});

export const filesPrepareUploadSchema = z.object({
  path: pathSchema,
  sizeBytes: z.number().int().nonnegative(),
  contentType: contentTypeSchema.optional(),
  mkdirs: z.boolean().optional(),
  mode: modeSchema.optional(),
  branch: branchIDSchema.optional(),
  encrypted: z.boolean().optional(),
  encryptionIV: encryptionIVSchema.optional(),
  dekVersion: dekVersionSchema.optional(),
  encryptedSizeBytes: z.number().int().nonnegative().optional(),
  contentSha256: sha256Schema.optional(),
  nameKey: nameKeySchema.optional(),
});

export const filesFinalizeUploadSchema = z.object({
  baseRevision: z.number().int().nonnegative().optional(),
  branch: branchIDSchema.optional(),
  encrypted: z.boolean().optional(),
  encryptionIV: encryptionIVSchema.optional(),
  dekVersion: dekVersionSchema.optional(),
  contentSha256: sha256Schema.optional(),
});

export const filesPrepareSlabSchema = z.object({
  sizeBytes: z.number().int().min(1).max(67_108_864),
  contentType: contentTypeSchema.optional(),
  branch: branchIDSchema.optional(),
});

export const filesMkdirSchema = z.object({
  path: pathSchema,
  parents: z.boolean().optional(),
  mode: modeSchema.optional(),
  branch: branchIDSchema.optional(),
  nameKey: nameKeySchema.optional(),
});

export const filesSymlinkSchema = z.object({
  path: pathSchema,
  target: linkTargetSchema,
  parents: z.boolean().optional(),
  mode: modeSchema.optional(),
  branch: branchIDSchema.optional(),
  nameKey: nameKeySchema.optional(),
});

export const filesRenameSchema = z.object({
  fromPath: pathSchema,
  toPath: pathSchema,
  replace: z.boolean().optional(),
  branch: branchIDSchema.optional(),
  nameKey: nameKeySchema.optional(),
});

export const filesDeleteQuerySchema = z.object({
  path: pathSchema,
  recursive: z.enum(["true", "false"]).default("false"),
  branch: branchIDSchema.optional(),
});

export const filesBatchOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("mkdir"),
    path: pathSchema,
    parents: z.boolean().optional(),
    mode: modeSchema.optional(),
    nameKey: nameKeySchema.optional(),
  }),
  z.object({
    op: z.literal("symlink"),
    path: pathSchema,
    target: linkTargetSchema,
    parents: z.boolean().optional(),
    mode: modeSchema.optional(),
    nameKey: nameKeySchema.optional(),
  }),
  z.object({
    op: z.literal("rename"),
    fromPath: pathSchema,
    toPath: pathSchema,
    replace: z.boolean().optional(),
    nameKey: nameKeySchema.optional(),
  }),
  z.object({
    op: z.literal("delete"),
    path: pathSchema,
    recursive: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("chmod"),
    path: pathSchema,
    mode: modeSchema,
  }),
  z.object({
    op: z.literal("put_inline"),
    path: pathSchema,
    contentBase64: z.string().max(1024 * 1024 * 2).default(""),
    contentType: contentTypeSchema.optional(),
    mkdirs: z.boolean().optional(),
    mode: modeSchema.optional(),
    nameKey: nameKeySchema.optional(),
  }),
  z.object({
    op: z.literal("put_slab_ref"),
    path: pathSchema,
    slabObjectKey: z.string().min(1).max(2048),
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
    sizeBytes: z.number().int().nonnegative(),
    contentSha256: sha256Schema.optional(),
    contentType: contentTypeSchema.optional(),
    mode: modeSchema.optional(),
    encrypted: z.boolean().optional(),
    encryptionIV: encryptionIVSchema.optional(),
    dekVersion: dekVersionSchema.optional(),
    mkdirs: z.boolean().optional(),
    nameKey: nameKeySchema.optional(),
  }),
]);

export const filesBatchSchema = z.object({
  branch: branchIDSchema.optional(),
  operations: z.array(filesBatchOperationSchema).min(1).max(200),
});

export type FilesBatchOperation = z.infer<typeof filesBatchOperationSchema>;

export const filesEncryptionKeyQuerySchema = z.object({
  version: z.coerce.number().int().positive().optional(),
});

export const fileLockTypeSchema = z.enum(["read", "write"]);

export const acquireFileLockSchema = z.object({
  path: pathSchema,
  branch: branchIDSchema.optional(),
  ownerID: lockOwnerSchema,
  lockType: fileLockTypeSchema,
  rangeStart: z.number().int().min(0).default(0),
  rangeEnd: z.number().int().min(-1).default(-1),
  ttlSeconds: z.number().int().min(1).max(300).default(30),
}).refine((input) => input.rangeEnd === -1 || input.rangeEnd >= input.rangeStart, {
  message: "rangeEnd must be -1 or at least rangeStart",
  path: ["rangeEnd"],
});

export const releaseFileLockSchema = z.object({
  path: pathSchema,
  branch: branchIDSchema.optional(),
  ownerID: lockOwnerSchema,
});

export const listFileLocksQuerySchema = z.object({
  path: pathSchema,
  branch: branchIDSchema.optional(),
});

export type FileLockType = z.infer<typeof fileLockTypeSchema>;

export type FileLockRecord = {
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  ownerID: string;
  lockType: FileLockType;
  rangeStart: number;
  rangeEnd: number;
  expiresAt: string;
  updatedAt: string;
};

export type FileLockConflict = Pick<FileLockRecord, "ownerID" | "lockType" | "rangeStart" | "rangeEnd" | "expiresAt">;

export type AcquireFileLockResult =
  | { status: "acquired"; lock: FileLockRecord }
  | { status: "conflict"; conflict: FileLockConflict };
