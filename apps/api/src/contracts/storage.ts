import { z } from "zod";

import { idSchema } from "./account.js";

export const storageGrantOperationSchema = z.enum(["upload", "download", "head"]);
export const storageGrantTargetSchema = z.enum(["object", "control", "priority"]);

const storageGrantRelativePathSchema = z.string()
  .min(1)
  .max(2048)
  .refine((value) => !value.startsWith("/") && !value.includes("\\") && !value.split("/").includes(".."), {
    message: "relativePath must stay within the filespace object prefix",
  });

export const storageGrantRequestSchema = z.object({
  teamID: idSchema,
  workspaceID: idSchema,
  fileSpaceID: idSchema,
  deviceID: z.string().trim().min(1).max(512).optional(),
  target: storageGrantTargetSchema.default("object"),
  operation: storageGrantOperationSchema,
  relativePath: storageGrantRelativePathSchema.optional(),
  contentType: z.string().min(1).max(255).optional(),
  expiresInSeconds: z.number().int().min(60).max(3600).default(900),
}).superRefine((value, context) => {
  if (value.target === "object" && !value.relativePath) {
    context.addIssue({
      code: "custom",
      path: ["relativePath"],
      message: "relativePath is required for object storage grants",
    });
  }
});

export const storageGrantResponseSchema = z.object({
  method: z.enum(["GET", "HEAD", "PUT"]),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()),
  bucket: z.string(),
  objectKey: z.string(),
  expiresAt: z.string(),
});

export type StorageGrantOperation = z.infer<typeof storageGrantOperationSchema>;
export type StorageGrantTarget = z.infer<typeof storageGrantTargetSchema>;
export type StorageGrantRequest = z.infer<typeof storageGrantRequestSchema>;
export type StorageGrantResponse = z.infer<typeof storageGrantResponseSchema>;
