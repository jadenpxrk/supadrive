import { createHash } from "node:crypto";
import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { defaultRegions } from "../config.js";
import { createFileSpaceSchema, rotateFileSpaceEncryptionKeySchema, scheduleFileSpaceDeletionSchema } from "../contracts/account.js";
import { thumbnailObjectKey } from "../contracts/thumbnails.js";
import {
  chunkIndexParamSchema,
  chunkUploadGrantSchema,
  completeChunkUploadSchema,
  createFileSpaceItemLinkSchema,
  createFileSpaceItemSchema,
  deleteFileSpaceItemSchema,
  fileSpaceChangesQuerySchema,
  fileSpaceEventsQuerySchema,
  fileSpaceItemsQuerySchema,
  finalizeFileUploadSchema,
  prepareFileReplacementSchema,
  publishPrioritySchema,
  registerFileProviderPushTokenSchema,
  restoreFileSpaceItemSchema,
  updateFileSpaceItemSchema,
} from "../contracts/files.js";
import { jsonError } from "./errors.js";
import { isAccessKeyToken } from "../services/access-key.js";
import { encryptEnvelope } from "../services/envelope-crypto.js";
import { isKeyRevokedEvent } from "../services/file-space-events.js";
import { collectObjectGarbage } from "../services/object-garbage-collector.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import { progressiveChunkGeometry } from "../store/file-space-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import {
  authorizedObjectIdentity,
  bootstrapFileSpace,
  chunkCommitResponse,
  controlManifest,
  cutoverPending,
  fileSpaceScope,
  mutationFingerprint,
  progressiveUploadingResponse,
  resolveFileSpaceDek,
  resolveStorageCredentials,
  uploadingResponse,
  validatePriorityRequest,
} from "./app-helpers.js";

function matchesETag(header: string, etag: string): boolean {
  const normalize = (value: string) => value.trim().replace(/^W\//, "");
  const target = normalize(etag);
  return header.split(",").some((part) => {
    const candidate = normalize(part);
    return candidate === "*" || candidate === target;
  });
}

export function registerFileSpaceRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const {
    config,
    store,
    emailSender,
    googleAccountVerifier,
    storageGrantIssuer,
    fileSpaceObjectStore,
    readiness,
    now,
    rateLimiter,
    fileSpaceEvents,
    fileProviderPushSender,
    notifyCommittedRevision,
    loginCodeAddressLimit,
    loginCodeEmailLimit,
    loginVerifyAddressLimit,
    loginVerifyEmailLimit,
  } = ctx;
  app.on(["GET", "HEAD"], "/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/manifests/:target", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const target = context.req.param("target");
      if (target !== "control" && target !== "priority") return context.notFound();
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      context.header("Cache-Control", "private, no-store");
      const ifNoneMatch = context.req.header("if-none-match");
      if (target === "priority") {
        const body = JSON.stringify({ requests: [] });
        const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
        context.header("ETag", etag);
        if (ifNoneMatch && matchesETag(ifNoneMatch, etag)) return context.body(null, 304);
        context.header("Content-Type", "application/json");
        context.header("Content-Length", String(Buffer.byteLength(body)));
        return context.req.method === "HEAD" ? context.body(null) : context.body(body);
      }
      const state = await store.fileSpaceBootstrapState(scope);
      const scopeHash = await store.principalScopeHash(scope);
      const initialETag = `"rev-${state.revision}-${scopeHash}"`;
      if (ifNoneMatch && matchesETag(ifNoneMatch, initialETag)) {
        context.header("ETag", initialETag);
        return context.body(null, 304);
      }
      if (context.req.method === "HEAD") {
        context.header("ETag", initialETag);
        context.header("Content-Type", "application/json");
        return context.body(null);
      }
      const snapshot = await store.fileSpaceSnapshot(scope);
      const body = JSON.stringify(controlManifest(snapshot, grantContext));
      context.header("ETag", `"rev-${snapshot.revision}-${scopeHash}"`);
      context.header("Content-Type", "application/json");
      context.header("Content-Length", String(Buffer.byteLength(body)));
      return context.body(body);
    } catch (error) { return jsonError(context, error); }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const query = fileSpaceItemsQuerySchema.parse(context.req.query());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const branchScope = query.branch ? { ...scope, branchID: query.branch } : scope;
      const paginated = query.limit !== undefined || query.parentItemID !== undefined || query.cursor !== undefined;
      if (!paginated) {
        return context.json(await store.fileSpaceSnapshot(branchScope));
      }
      return context.json(await store.listFileSpaceItems({
        ...branchScope,
        ...(query.parentItemID !== undefined ? { parentItemID: query.parentItemID === "root" ? null : query.parentItemID } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        limit: query.limit ?? 1000,
      }));
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/links", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const input = createFileSpaceItemLinkSchema.parse(await context.req.json().catch(() => ({})));
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const link = await store.createFileSpaceItemLink({
        ...scope,
        itemID: context.req.param("itemID"),
        expiresAt: new Date(now().getTime() + input.expiresInSeconds * 1_000).toISOString(),
      });
      const origin = new URL(context.req.url).origin;
      return context.json({ url: `${origin}/v1/links/${link.id}`, expiresAt: link.expiresAt, path: link.path }, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/links/:linkID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const resolved = await store.resolveFileSpaceItemLink({
        linkID: context.req.param("linkID"),
        token,
        now: now(),
        storage: config.storage,
      });
      if (resolved.kind === "folder") {
        return context.json({ kind: "folder", path: resolved.path });
      }
      const grant = await storageGrantIssuer.issue({
        operation: "download",
        bucket: resolved.bucket,
        region: resolved.region,
        endpointURL: resolved.endpointURL,
        objectKey: resolved.objectKey,
        versionID: resolved.objectVersionID,
        etag: resolved.objectETag,
        expiresAt: new Date(now().getTime() + 5 * 60 * 1_000).toISOString(),
      });
      return context.redirect(grant.url, 302);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = createFileSpaceSchema.parse(await context.req.json());
      const storageClass = input.storageClass ?? "multi-zone";
      const regions = config.regions ?? defaultRegions;
      const allowed = storageClass === "high-performance" ? regions.highPerformance : regions.multiZone;
      if (input.region !== undefined && !allowed.includes(input.region)) {
        return context.json({ error: "region is not available for storage class", code: "invalid_region", effect: "None" }, 400);
      }
      let wrappedDek: string | undefined;
      const kmsKeyArn = input.kmsKeyArn ?? (input.encryptionMode === "managed_kms" ? config.kms?.defaultKeyArn : undefined);
      if (input.encryptionMode === "managed_kms") {
        const generated = await ctx.keyWrapper.generateDataKey(kmsKeyArn);
        wrappedDek = generated.wrappedDek;
      }
      const created = await store.createFileSpace({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        name: input.name,
        deviceID: input.deviceID,
        token,
        now: now(),
        storage: config.storage,
        ...(input.caseSensitive === undefined ? {} : { caseSensitive: input.caseSensitive }),
        encryptionMode: input.encryptionMode,
        ...(kmsKeyArn ? { kmsKeyArn } : {}),
        ...(wrappedDek ? { wrappedDek } : {}),
        storageClass,
        ...(input.region !== undefined ? { region: input.region } : {}),
      });
      return context.json(created);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/encryption", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const encryption = await store.fileSpaceEncryption(scope);
      return context.json({
        fileSpaceID: encryption.fileSpaceID,
        encryptionMode: encryption.encryptionMode,
        kmsKeyArn: encryption.kmsKeyArn,
        dekVersion: encryption.dekVersion,
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/encryption/rotate", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      if (isAccessKeyToken(token)) {
        return context.json({ error: "access keys cannot rotate encryption keys", code: "forbidden" }, 403);
      }
      const input = rotateFileSpaceEncryptionKeySchema.parse(await context.req.json().catch(() => ({})));
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const directory = await store.teamDirectory({ teamID: scope.teamID, token, now: scope.now });
      if (directory.currentUserRole !== "owner") {
        throw new Error("forbidden");
      }
      const current = await store.fileSpaceEncryption(scope);
      if (current.encryptionMode !== "managed_kms") {
        throw new Error("encryption key rotation requires a managed_kms filespace");
      }
      const kmsKeyArn = input.kmsKeyArn ?? current.kmsKeyArn ?? undefined;
      const generated = await ctx.keyWrapper.generateDataKey(kmsKeyArn);
      const rotated = await store.rotateFileSpaceEncryptionKey({
        ...scope,
        wrappedDek: generated.wrappedDek,
        kmsKeyArn: kmsKeyArn ?? null,
      });
      return context.json(rotated);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = scheduleFileSpaceDeletionSchema.parse(await context.req.json());
      const scheduled = await store.scheduleFileSpaceDeletion({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        token,
        now: now(),
        storage: config.storage,
        confirmationPhrase: input.confirmationPhrase,
        code: input.code,
      });
      return context.json({ ok: true, purgeAt: scheduled.purgeAt });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/cancel-deletion", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      await store.cancelFileSpaceDeletion({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = createFileSpaceItemSchema.parse(await context.req.json());
      const scope = { ...fileSpaceScope(context, token, now(), config.storage, "read"), ...(input.branchID ? { branchID: input.branchID } : {}) };
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) {
        return context.text("device not authorized", 403);
      }
      await store.assertItemWrite({ ...scope, itemID: input.parentItemID ?? null });
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const result = await store.createFileSpaceItem({
        ...scope,
        ...input,
        parentItemID: input.parentItemID ?? null,
        modifiedAt: input.modifiedAt ?? now().toISOString(),
        objectPrefix: grantContext.appConfig.objectPrefix!,
        requestFingerprint: mutationFingerprint("create-item", input.deviceID, context.req.param("fileSpaceID"), input),
        ...(input.thumbnailJPEG ? { beforePublish: async (item) => {
          const storage = grantContext.appConfig;
          const thumbKey = thumbnailObjectKey(storage.objectPrefix!, item.id, item.objectKey!);
          let body: Uint8Array = Buffer.from(input.thumbnailJPEG!, "base64");
          if (grantContext.fileSpace.encryptionMode === "managed_kms") {
            const current = await resolveFileSpaceDek(store, ctx.keyWrapper, scope);
            if (!current) throw new Error("data encryption key is unavailable");
            body = encryptEnvelope(current.dek, Buffer.from(body), `${scope.fileSpaceID}:thumb:${thumbKey}`);
          }
          await fileSpaceObjectStore.putThumbnail({
            bucket: storage.bucket!, region: storage.region!, endpointURL: storage.endpointURL,
            objectKey: thumbKey,
            body,
            ...(credentials ? { credentials } : {}),
          });
        } } : {}),
      });
      if (result.status === "uploading") {
        if (result.revision !== undefined) {
          await notifyCommittedRevision(scope, result.revision, input.deviceID);
        }
        if (result.upload.progressive && result.revision !== undefined) {
          return context.json(progressiveUploadingResponse(result), 201);
        }
        return context.json(await uploadingResponse(storageGrantIssuer, grantContext, result, credentials), 201);
      }
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(result, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/uploads", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = prepareFileReplacementSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      await store.assertItemWrite({ ...scope, itemID: context.req.param("itemID") });
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const result = await store.prepareFileReplacement({
        ...scope,
        ...input,
        itemID: context.req.param("itemID"),
        modifiedAt: input.modifiedAt ?? now().toISOString(),
        objectPrefix: grantContext.appConfig.objectPrefix!,
        requestFingerprint: mutationFingerprint("replace-file", input.deviceID, context.req.param("itemID"), input),
      });
      if (result.status === "committed") {
        await notifyCommittedRevision(scope, result.revision, input.deviceID);
        return context.json(result);
      }
      if (result.upload.progressive && result.revision !== undefined) {
        await notifyCommittedRevision(scope, result.revision, input.deviceID);
        return context.json(progressiveUploadingResponse(result), 201);
      }
      return context.json(await uploadingResponse(storageGrantIssuer, grantContext, result, credentials), 201);
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/uploads/:uploadID/chunks", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = chunkUploadGrantSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const upload = await store.pendingFileUpload({ ...scope, uploadID: context.req.param("uploadID") });
      const geometry = progressiveChunkGeometry(upload, input.index);
      const grant = await storageGrantIssuer.issue({
        operation: "upload",
        bucket: grantContext.appConfig.bucket!,
        region: grantContext.appConfig.region!,
        endpointURL: grantContext.appConfig.endpointURL,
        objectKey: geometry.key,
        contentType: upload.item.contentType,
        contentLength: geometry.length,
        expiresAt: new Date(now().getTime() + 15 * 60 * 1_000).toISOString(),
        ...(credentials ? { credentials } : {}),
      });
      return context.json({
        uploadID: upload.id,
        chunk: { index: geometry.index, offset: geometry.offset, length: geometry.length },
        method: grant.method,
        url: grant.url,
        headers: grant.headers,
        objectKey: grant.objectKey,
        expiresAt: grant.expiresAt,
      });
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/uploads/:uploadID/chunks/:chunkIndex/complete", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = completeChunkUploadSchema.parse(await context.req.json());
      const index = chunkIndexParamSchema.parse(context.req.param("chunkIndex"));
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const uploadID = context.req.param("uploadID");
      const requestFingerprint = mutationFingerprint("complete-chunk", input.deviceID, `${uploadID}/${index}`, input);
      const replay = await store.completedChunkUpload({ ...scope, idempotencyKey: input.idempotencyKey, requestFingerprint });
      if (replay) {
        await notifyCommittedRevision(scope, replay.revision, input.deviceID);
        return context.json(chunkCommitResponse(replay));
      }
      const upload = await store.pendingFileUpload({ ...scope, uploadID });
      const geometry = progressiveChunkGeometry(upload, index);
      await fileSpaceObjectStore.verifyUploadedObject({
        bucket: grantContext.appConfig.bucket!,
        region: grantContext.appConfig.region!,
        endpointURL: grantContext.appConfig.endpointURL,
        objectKey: geometry.key,
        expectedSizeBytes: geometry.length,
        ...(credentials ? { credentials } : {}),
      });
      const result = await store.completeChunkUpload({
        ...scope,
        uploadID: upload.id,
        index,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint,
      });
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(chunkCommitResponse(result));
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/uploads/:uploadID/finalize", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = finalizeFileUploadSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const requestFingerprint = mutationFingerprint("finalize-upload", input.deviceID, context.req.param("uploadID"), input);
      const replay = await store.finalizedFileUpload({ ...scope, idempotencyKey: input.idempotencyKey, requestFingerprint });
      if (replay) {
        await notifyCommittedRevision(scope, replay.revision, input.deviceID);
        return context.json(replay);
      }
      const upload = await store.pendingFileUpload({ ...scope, uploadID: context.req.param("uploadID") });
      // Progressive uploads are verified chunk-by-chunk; the store re-checks
      // that every expected chunk is present before committing the finalize.
      const identity = upload.progressive ? undefined : await fileSpaceObjectStore.verifyUploadedObject({
        bucket: grantContext.appConfig.bucket!,
        region: grantContext.appConfig.region!,
        endpointURL: grantContext.appConfig.endpointURL,
        objectKey: upload.objectKey,
        expectedSizeBytes: upload.expectedSizeBytes,
        ...(credentials ? { credentials } : {}),
      });
      const result = await store.finalizeFileUpload({
        ...scope,
        uploadID: upload.id,
        idempotencyKey: input.idempotencyKey,
        baseRevision: input.baseRevision,
        identity,
        requestFingerprint,
      });
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(result);
    } catch (error) { return jsonError(context, error); }
  });

  app.patch("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = updateFileSpaceItemSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      await store.assertItemWrite({ ...scope, itemID: context.req.param("itemID") });
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      const result = await store.updateFileSpaceItem({
        ...scope, ...input, itemID: context.req.param("itemID"), modifiedAt: now().toISOString(),
        requestFingerprint: mutationFingerprint("update-item", input.deviceID, context.req.param("itemID"), input),
      });
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(result);
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/delete", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = deleteFileSpaceItemSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      await store.assertItemWrite({ ...scope, itemID: context.req.param("itemID") });
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      const result = await store.deleteFileSpaceItem({
        ...scope, ...input, itemID: context.req.param("itemID"),
        requestFingerprint: mutationFingerprint("delete-item", input.deviceID, context.req.param("itemID"), input),
      });
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(result);
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/restore", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const input = restoreFileSpaceItemSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      await store.assertItemWrite({ ...scope, itemID: context.req.param("itemID") });
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      const result = await store.restoreFileSpaceItem({
        ...scope, ...input, itemID: context.req.param("itemID"),
        requestFingerprint: mutationFingerprint("restore-item", input.deviceID, context.req.param("itemID"), input),
      });
      await notifyCommittedRevision(scope, result.revision, input.deviceID);
      return context.json(result);
    } catch (error) { return jsonError(context, error); }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/trash", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const scope = fileSpaceScope(context, token, now(), config.storage);
      return context.json(await store.fileSpaceTrash(scope));
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/trash/empty", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const scope = fileSpaceScope(context, token, now(), config.storage);
      const result = await store.emptyFileSpaceTrash(scope);
      await collectObjectGarbage(store, fileSpaceObjectStore, scope.fileSpaceID);
      return context.json(result);
    } catch (error) { return jsonError(context, error); }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/changes", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const query = fileSpaceChangesQuerySchema.parse(context.req.query());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      const imported = await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      if (imported) {
        const snapshot = await store.fileSpaceSnapshot(scope);
        await notifyCommittedRevision(scope, snapshot.revision);
      }
      return context.json(await store.fileSpaceChanges({ ...scope, ...query }));
    } catch (error) { return jsonError(context, error); }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/events", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const query = fileSpaceEventsQuerySchema.parse(context.req.query());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, await resolveStorageCredentials(ctx, grantContext));
      const subscription = fileSpaceEvents.subscribe(scope.fileSpaceID);
      return streamSSE(context, async (stream) => {
        let lastRevision = query.after;
        stream.onAbort(() => subscription.close());
        try {
          const current = await store.fileSpaceChanges({ ...scope, after: lastRevision, limit: 1 });
          if (current.revision > lastRevision) {
            lastRevision = current.revision;
            await stream.writeSSE({
              event: "revision",
              id: String(lastRevision),
              data: JSON.stringify({ fileSpaceID: scope.fileSpaceID, revision: lastRevision, emittedAt: now().toISOString() }),
              retry: 1_000,
            });
          }
          while (!stream.aborted) {
            const event = await subscription.next(15_000);
            if (!event) {
              if (!stream.aborted) await stream.writeSSE({ event: "heartbeat", data: "{}" });
              continue;
            }
            if (isKeyRevokedEvent(event)) {
              await stream.writeSSE({ event: "key_revoked", data: JSON.stringify(event) });
              if (grantContext.accessKeyID && event.keyIDs.includes(grantContext.accessKeyID)) break;
              continue;
            }
            if (event.revision <= lastRevision) continue;
            lastRevision = event.revision;
            await stream.writeSSE({ event: "revision", id: String(event.revision), data: JSON.stringify(event), retry: 1_000 });
          }
        } finally {
          subscription.close();
        }
      });
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/push-tokens", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const input = registerFileProviderPushTokenSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      await store.registerFileProviderPushToken({ ...scope, ...input });
      return context.json({ registered: true });
    } catch (error) { return jsonError(context, error); }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/priority-requests", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (config.allowLegacyStorageUploads) return cutoverPending(context);
      const raw = await context.req.text();
      if (Buffer.byteLength(raw) > 256 * 1024) return context.json({ error: "priority manifest is too large", code: "invalid_request" }, 413);
      const input = publishPrioritySchema.parse(JSON.parse(raw));
      if (input.request.requestingDeviceID !== input.deviceID) return context.json({ error: "requesting device does not match", code: "invalid_request" }, 400);
      const scope = fileSpaceScope(context, token, now(), config.storage, "read");
      const grantContext = await store.storageGrantContext(scope);
      if (grantContext.principalKind !== "access_key" && grantContext.appConfig.deviceID !== input.deviceID) return context.text("device not authorized", 403);
      if (!grantContext.appConfig.bucket || !grantContext.appConfig.region || !grantContext.appConfig.priorityKey) throw new Error("priority storage is not configured");
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, grantContext, scope, credentials);
      const snapshot = await store.fileSpaceSnapshot(scope);
      validatePriorityRequest(snapshot.items, input.request);
      const requestFingerprint = mutationFingerprint("publish-priority", input.deviceID, scope.fileSpaceID, input);
      const claim = await store.claimPriorityPublication({ ...scope, idempotencyKey: input.idempotencyKey, requestFingerprint, request: input.request });
      if (claim.status === "new") {
        try {
          await fileSpaceObjectStore.mergePriorityRequests({
            bucket: grantContext.appConfig.bucket, region: grantContext.appConfig.region,
            endpointURL: grantContext.appConfig.endpointURL, objectKey: grantContext.appConfig.priorityKey,
            requests: claim.requests,
            ...(credentials ? { credentials } : {}),
          });
        } catch (error) {
          await store.releasePriorityPublication({ ...scope, idempotencyKey: input.idempotencyKey, requestFingerprint });
          throw error;
        }
      }
      return context.json({ status: "accepted", idempotencyKey: input.idempotencyKey, requestID: input.request.requestID }, claim.status === "new" ? 201 : 200);
    } catch (error) { return jsonError(context, error); }
  });
}
