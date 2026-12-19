import { z } from "zod";

import { idSchema } from "./account.js";

function isAllowedEndpointURL(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "localhost"
      || host === "127.0.0.1"
      || host === "[::1]"
      || host.endsWith(".test")
      || host.endsWith(".local");
  } catch {
    return false;
  }
}

export const putTeamStorageConfigSchema = z.object({
  bucket: z.string().trim().min(1).max(255),
  region: z.string().trim().min(1).max(64),
  endpointURL: z.string().trim().url().max(2048).refine(
    isAllowedEndpointURL,
    "endpointURL must use https or a localhost/test http URL",
  ).optional(),
  prefix: z.string().trim().max(512).default("tenants"),
  accessKeyID: z.string().trim().min(1).max(512).optional(),
  secretAccessKey: z.string().trim().min(1).max(512).optional(),
  iamRoleArn: z.string().trim().min(1).max(512).optional(),
  kmsKeyArn: z.string().trim().min(1).max(512).optional(),
}).superRefine((value, context) => {
  const hasAccessKey = Boolean(value.accessKeyID);
  const hasSecretKey = Boolean(value.secretAccessKey);
  if (hasAccessKey !== hasSecretKey) {
    context.addIssue({
      code: "custom",
      path: [hasAccessKey ? "secretAccessKey" : "accessKeyID"],
      message: "accessKeyID and secretAccessKey must be provided together",
    });
  }
  if (!hasAccessKey && !hasSecretKey && !value.iamRoleArn) {
    context.addIssue({
      code: "custom",
      path: ["iamRoleArn"],
      message: "provide either accessKeyID and secretAccessKey or iamRoleArn",
    });
  }
});

export const teamStorageConfigResponseSchema = z.object({
  teamID: idSchema,
  isCustom: z.boolean(),
  bucket: z.string(),
  region: z.string(),
  endpointURL: z.string().nullable(),
  prefix: z.string(),
  iamRoleArn: z.string().nullable(),
  kmsKeyArn: z.string().nullable(),
  hasCredentials: z.boolean(),
  updatedAt: z.string().nullable(),
});

export type PutTeamStorageConfig = z.infer<typeof putTeamStorageConfigSchema>;
export type TeamStorageConfigResponse = z.infer<typeof teamStorageConfigResponseSchema>;
