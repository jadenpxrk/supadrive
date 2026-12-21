import { randomUUID } from "node:crypto";
import type { Hono } from "hono";

import {
  filesFinalizeUploadSchema,
  filesPrepareSlabSchema,
  filesPrepareUploadSchema,
} from "../contracts/files-api.js";
import { joinPrefix } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, mutationFingerprint, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";
import { encryptedDekVersion, parseSpacePath, resolveFilesTarget } from "./files-api-helpers.js";
import { upsertFileItem } from "./files-api-mutations.js";

export function registerFilesApiUploadRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, storageGrantIssuer, fileSpaceObjectStore, now, notifyCommittedRevision } = ctx;

  app.post("/v1/files/slabs/prepare", async (context) => {
    try {
      const input = filesPrepareSlabSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      const storage = resolved.grantContext.appConfig;
      if (!storage.bucket || !storage.region || !storage.objectPrefix) {
        throw new Error("storage grant issuer is not configured");
      }
      const credentials = await resolveStorageCredentials(ctx, resolved.grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, credentials);
      const slabID = randomUUID();
      const objectKey = joinPrefix(storage.objectPrefix, "slabs", `${slabID}.slab`);
      const expiresAt = new Date(now().getTime() + 15 * 60 * 1_000).toISOString();
      const grant = await storageGrantIssuer.issue({
        operation: "upload",
        bucket: storage.bucket,
        region: storage.region,
        endpointURL: storage.endpointURL,
        objectKey,
        contentType: input.contentType ?? "application/octet-stream",
        contentLength: input.sizeBytes,
        expiresAt,
        ...(credentials ? { credentials } : {}),
      });
      return context.json({
        slabID,
        objectKey: grant.objectKey,
        method: grant.method,
        url: grant.url,
        headers: grant.headers,
        expiresAt: grant.expiresAt,
      }, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/uploads/prepare", async (context) => {
    try {
      const input = filesPrepareUploadSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      const storage = resolved.grantContext.appConfig;
      if (!storage.bucket || !storage.region || !storage.objectPrefix) {
        throw new Error("storage grant issuer is not configured");
      }
      const credentials = await resolveStorageCredentials(ctx, resolved.grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, credentials);
      const { prepared } = await upsertFileItem(ctx, resolved, {
        segments: parseSpacePath(input.path),
        mkdirs: Boolean(input.mkdirs),
        idempotencyKey: `files-api-prepare-${randomUUID()}`,
        sizeBytes: input.sizeBytes,
        contentType: input.contentType,
        contentSha256: input.contentSha256,
        encrypted: input.encrypted,
        encryptionIV: input.encryptionIV,
        dekVersion: await encryptedDekVersion(ctx, resolved, input.encrypted, input.dekVersion),
        encryptedSizeBytes: input.encryptedSizeBytes,
        mode: input.mode,
        nameKey: input.nameKey,
        objectPrefix: storage.objectPrefix,
        fingerprintPayload: input,
      });
      if (prepared.status !== "uploading") {
        throw new Error("unexpected upload state");
      }
      const grant = await storageGrantIssuer.issue({
        operation: "upload",
        bucket: storage.bucket,
        region: storage.region,
        endpointURL: storage.endpointURL,
        objectKey: prepared.upload.objectKey,
        contentType: prepared.item.contentType,
        contentLength: prepared.upload.expectedSizeBytes,
        expiresAt: prepared.upload.expiresAt,
        ...(credentials ? { credentials } : {}),
      });
      return context.json({
        uploadID: prepared.upload.id,
        method: grant.method,
        url: grant.url,
        headers: grant.headers,
        objectKey: grant.objectKey,
        expiresAt: grant.expiresAt,
        item: prepared.item,
      }, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/uploads/:uploadID/finalize", async (context) => {
    try {
      const input = filesFinalizeUploadSchema.parse(await context.req.json().catch(() => ({})));
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      const uploadID = context.req.param("uploadID");
      const storage = resolved.grantContext.appConfig;
      if (!storage.bucket || !storage.region) {
        throw new Error("filespace object store is not configured");
      }
      const credentials = await resolveStorageCredentials(ctx, resolved.grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, credentials);
      const upload = await store.pendingFileUpload({ ...resolved.scope, uploadID });
      const identity = await fileSpaceObjectStore.verifyUploadedObject({
        bucket: storage.bucket,
        region: storage.region,
        endpointURL: storage.endpointURL,
        objectKey: upload.objectKey,
        expectedSizeBytes: upload.expectedSizeBytes,
        ...(credentials ? { credentials } : {}),
      });
      const baseRevision = input.baseRevision ?? (await store.fileSpaceBootstrapState(resolved.scope)).revision;
      const result = await store.finalizeFileUpload({
        ...resolved.scope,
        uploadID: upload.id,
        idempotencyKey: `files-api-finalize-${randomUUID()}`,
        baseRevision,
        identity,
        ...(input.contentSha256 === undefined ? {} : { contentSha256: input.contentSha256 }),
        ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
        ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
        ...(input.encrypted || input.dekVersion !== undefined
          ? { dekVersion: await encryptedDekVersion(ctx, resolved, true, input.dekVersion ?? upload.item.dekVersion) }
          : {}),
        requestFingerprint: mutationFingerprint("finalize-upload", resolved.deviceID, upload.id, input),
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
