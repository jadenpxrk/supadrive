import { z } from "zod";

import { branchIDSchema } from "./files.js";

const branchSlugPattern = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;

export const branchSlugSchema = z.string().trim().regex(branchSlugPattern, "invalid branch name").refine(
  (name) => !name.includes(".."),
  "invalid branch name",
);

export const createBranchSchema = z.object({
  name: branchSlugSchema,
  fromBranch: branchSlugSchema.optional(),
});

export const branchConflictsQuerySchema = z.object({
  targetBranch: branchSlugSchema.optional(),
});

export const landBranchSchema = z.object({
  targetBranch: branchSlugSchema.optional(),
  strategy: z.enum(["fail", "source_wins"]).default("fail"),
});

export const fileVersionsQuerySchema = z.object({
  path: z.string().min(1).max(4096),
  branch: branchIDSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const fileItemVersionsQuerySchema = z.object({
  branch: branchIDSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const revertFileByPathSchema = z.object({
  path: z.string().min(1).max(4096),
  version: z.number().int().positive(),
  branch: branchIDSchema.optional(),
});

export const revertFileByItemSchema = z.object({
  version: z.number().int().positive(),
  branch: branchIDSchema.optional(),
});

export type BranchSummary = {
  id: string;
  parentBranchID: string | null;
  baseRevision: number;
  headRevision: number;
  createdBy: string | null;
  createdAt: string;
};

export type FileVersionEntry = {
  id: string;
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  version: number;
  revision: number;
  name: string;
  parentItemID: string | null;
  kind: "file" | "folder" | "symlink";
  sizeBytes?: number;
  contentType?: string;
  mode?: number;
  linkTarget?: string;
  objectKey?: string;
  objectETag?: string;
  objectVersionID?: string;
  contentSha256?: string;
  encrypted?: boolean;
  encryptionIV?: string;
  dekVersion?: number;
  slabOffset?: number;
  slabLength?: number;
  chunkSizeBytes?: number;
  chunks?: Array<Record<string, unknown>>;
  createdAt: string;
};

export type BranchConflict = {
  path: string;
  itemID: string;
  reason: string;
};

export type LandBranchPreview = {
  sourceBranchID: string;
  targetBranchID: string;
  canLand: boolean;
  conflicts: BranchConflict[];
  createCount: number;
  updateCount: number;
  deleteCount: number;
};

export type LandBranchResult = {
  landed: true;
  revision: number;
  appliedCount: number;
  targetBranchID: string;
  sourceBranchID: string;
};
