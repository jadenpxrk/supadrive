import { z } from "zod";

import { grantedFileSpaceAccessSchema, idSchema } from "./account.js";
import { branchIDSchema } from "./files.js";

const maximumKeyNameLength = 255;
const maximumExpirySeconds = 10 * 365 * 24 * 60 * 60;

export const accessKeyAccessSchema = z.enum(["read", "write", "admin"]);
export const accessKeyOwnerTypeSchema = z.enum(["user", "workspace"]);

export const createAccessKeySchema = z.object({
  name: z.string().trim().min(1).max(maximumKeyNameLength),
  access: grantedFileSpaceAccessSchema,
  branchID: branchIDSchema.optional(),
  expiresInSeconds: z.number().int().min(60).max(maximumExpirySeconds).optional(),
});

export const createScopedAccessKeySchema = z.object({
  teamID: idSchema.optional(),
  workspaceID: idSchema.optional(),
  fileSpaceID: idSchema.optional(),
  name: z.string().trim().min(1).max(maximumKeyNameLength),
  access: accessKeyAccessSchema,
  ownerType: accessKeyOwnerTypeSchema.optional(),
  branchID: branchIDSchema.optional(),
  expiresInSeconds: z.number().int().min(60).max(maximumExpirySeconds).optional(),
});

export const listAccessKeysQuerySchema = z.object({
  teamID: idSchema.optional(),
  workspaceID: idSchema.optional(),
});

export const accessKeySummarySchema = z.object({
  id: idSchema,
  teamID: idSchema,
  workspaceID: idSchema,
  fileSpaceID: idSchema.nullable(),
  branchID: branchIDSchema.nullable(),
  name: z.string().min(1).max(maximumKeyNameLength),
  keyPrefix: z.string().min(1),
  access: accessKeyAccessSchema,
  ownerType: accessKeyOwnerTypeSchema,
  parentKeyID: idSchema.nullable(),
  createdBy: idSchema,
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
});

export const createdAccessKeySchema = accessKeySummarySchema.extend({
  secret: z.string().min(1),
});

export const accessKeyMeSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(maximumKeyNameLength),
  teamID: idSchema,
  workspaceID: idSchema,
  fileSpaceID: idSchema.nullable(),
  branchID: branchIDSchema.nullable(),
  access: accessKeyAccessSchema,
  ownerType: accessKeyOwnerTypeSchema,
  parentKeyID: idSchema.nullable(),
  expiresAt: z.string().nullable(),
  caseSensitive: z.boolean(),
  storage: z.object({
    bucket: z.string(),
    region: z.string(),
    endpointURL: z.string().optional(),
    objectPrefix: z.string(),
  }),
});

export type AccessKeyAccess = z.infer<typeof accessKeyAccessSchema>;
export type AccessKeyOwnerType = z.infer<typeof accessKeyOwnerTypeSchema>;
export type CreateScopedAccessKeyInput = z.infer<typeof createScopedAccessKeySchema>;
export type CreateAccessKeyInput = z.infer<typeof createAccessKeySchema>;
export type AccessKeySummary = z.infer<typeof accessKeySummarySchema>;
export type CreatedAccessKey = z.infer<typeof createdAccessKeySchema>;
export type AccessKeyMe = z.infer<typeof accessKeyMeSchema>;
