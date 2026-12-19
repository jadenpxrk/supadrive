import { z } from "zod";

import { grantedFileSpaceAccessSchema } from "./account.js";

const fingerprintSchema = z.string().trim().min(1).max(512);
const keyMaterialSchema = z.string().trim().min(1).max(16 * 1024);

export const e2eeDeviceStatusSchema = z.enum(["pending", "granted", "revoked"]);

export const e2eeInitSchema = z.object({
  ownerFingerprint: fingerprintSchema,
  signingPublicKey: keyMaterialSchema,
});

export const e2eeDeviceRequestSchema = z.object({
  deviceFingerprint: fingerprintSchema,
  publicKeyBase64: keyMaterialSchema,
  access: grantedFileSpaceAccessSchema.optional(),
});

export const e2eeDeviceListQuerySchema = z.object({
  status: e2eeDeviceStatusSchema.optional(),
});

export const e2eeGrantSchema = z.object({
  deviceFingerprint: fingerprintSchema,
  wrappedDriveKey: keyMaterialSchema,
  access: grantedFileSpaceAccessSchema,
});

export const e2eeRotateSigningSchema = z.object({
  signingPublicKey: keyMaterialSchema,
  rewrappedGrants: z.array(z.object({
    deviceFingerprint: fingerprintSchema,
    wrappedDriveKey: keyMaterialSchema,
  })).max(1_000).optional(),
});

export type E2eeDeviceStatus = z.infer<typeof e2eeDeviceStatusSchema>;

export type E2eeOwnerState = {
  fileSpaceID: string;
  ownerFingerprint: string | null;
  signingPublicKey: string | null;
  signingGeneration: number;
};

export type E2eeDeviceRecord = {
  fileSpaceID: string;
  deviceFingerprint: string;
  publicKeyBase64: string;
  wrappedDriveKey: string | null;
  status: E2eeDeviceStatus;
  access: "read" | "write";
  signingGeneration: number;
  requestedBy: string | null;
  grantedBy: string | null;
  createdAt: string;
  updatedAt: string;
};
