import { createHash } from "node:crypto";
import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { isIP } from "node:net";

import type { ApiConfig } from "../config.js";
import { legacyControlManifestSchema, type priorityRequestSchema } from "../contracts/files.js";
import { type StorageGrantRequest } from "../contracts/storage.js";
import type { RateLimiter, RateLimitPolicy } from "../security/rate-limiter.js";
import { decryptEnvelope, decryptSecretString, type KeyWrapper } from "../services/envelope-crypto.js";
import { joinPrefix, type AccountStore, type StorageDefaults, type StorageGrantContext } from "../store/account-store.js";
import type { ObjectStoreCredentials } from "../storage/object-store-client.js";
import {
  parseItemChunks,
  progressiveChunkCount,
  progressiveChunkObjectKey,
  type UploadingItemMutation,
} from "../store/file-space-store.js";
import type { FileSpaceObjectStore } from "../storage/file-space-object-store.js";
import type { StorageGrantIssuer } from "../storage/storage-grant-issuer.js";
import type { SupadriveRouteContext } from "./app-context.js";

export const publicationQueue = new Map<string, Promise<void>>();

export function validatePriorityRequest(items: Awaited<ReturnType<AccountStore["fileSpaceSnapshot"]>>["items"], request: import("zod").infer<typeof priorityRequestSchema>): void {
  const item = items.find((candidate) => candidate.id === request.fileID && candidate.kind === "file");
  if (!item) throw new Error("item not found");
  const paths = itemPaths(items);
  // FSKit clients request absolute volume paths ("/Media/clip.mov") while the
  // control surface stores relative paths; compare with slashes normalized.
  if (normalizedPriorityPath(paths.get(item.id) ?? "") !== normalizedPriorityPath(request.path)) {
    throw new Error("priority request does not match current file");
  }
  for (const requested of request.chunks) {
    const known = (item.chunks ?? []).find((chunk) => chunk.index === requested.index);
    if (known) {
      if (known.offset !== requested.offset || known.length !== requested.length || known.key !== requested.key) throw new Error("priority request chunk is invalid");
      continue;
    }
    if (!item.chunkSizeBytes || !item.objectKey || item.sizeBytes === undefined) throw new Error("priority request chunk is invalid");
    const offset = requested.index * item.chunkSizeBytes;
    const length = Math.min(item.chunkSizeBytes, item.sizeBytes - offset);
    const key = progressiveChunkObjectKey(item.objectKey, requested.index);
    if (length <= 0 || requested.offset !== offset || requested.length !== length || requested.key !== key) throw new Error("priority request chunk is invalid");
  }
}

export function normalizedPriorityPath(path: string): string {
  return path.replace(/^\/+/, "");
}

export function progressiveUploadingResponse(result: UploadingItemMutation) {
  const chunkSizeBytes = result.upload.progressive!.chunkSizeBytes;
  return {
    status: result.status,
    revision: result.revision,
    item: result.item,
    upload: {
      id: result.upload.id,
      objectKey: result.upload.objectKey,
      expectedSizeBytes: result.upload.expectedSizeBytes,
      chunkSizeBytes,
      chunkCount: progressiveChunkCount(result.upload.expectedSizeBytes, chunkSizeBytes),
      expiresAt: result.upload.expiresAt,
    },
  };
}

export function chunkCommitResponse(result: Awaited<ReturnType<AccountStore["completeChunkUpload"]>>) {
  const chunks = parseItemChunks(result.item);
  return {
    status: result.status,
    revision: result.revision,
    item: result.item,
    chunk: result.chunk,
    progress: {
      chunkCount: result.item.sizeBytes !== undefined && result.item.chunkSizeBytes
        ? progressiveChunkCount(result.item.sizeBytes, result.item.chunkSizeBytes)
        : chunks.length,
      availableChunkCount: chunks.length,
      availableBytes: chunks.reduce((total, chunk) => total + chunk.length, 0),
    },
  };
}

export async function resolveStorageCredentials(
  ctx: Pick<SupadriveRouteContext, "masterKey" | "stsCredentialProvider">,
  grantContext: StorageGrantContext,
): Promise<ObjectStoreCredentials | undefined> {
  const auth = grantContext.storageAuth;
  if (!auth?.isCustom) {
    return undefined;
  }
  if (auth.iamRoleArn) {
    if (!ctx.stsCredentialProvider) {
      throw new Error("AWS STS is not configured for iamRoleArn");
    }
    const assumed = await ctx.stsCredentialProvider.assumeRole({
      roleArn: auth.iamRoleArn,
      externalId: grantContext.team.id,
      ...(grantContext.appConfig.region ? { region: grantContext.appConfig.region } : {}),
    });
    return { accessKeyId: assumed.accessKeyId, secretAccessKey: assumed.secretAccessKey, sessionToken: assumed.sessionToken };
  }
  if (!auth.accessKeyIDEnc || !auth.secretAccessKeyEnc) {
    return undefined;
  }
  if (!ctx.masterKey) {
    throw new Error("encryption master key is not configured");
  }
  return {
    accessKeyId: decryptSecretString(ctx.masterKey, auth.accessKeyIDEnc),
    secretAccessKey: decryptSecretString(ctx.masterKey, auth.secretAccessKeyEnc),
  };
}

export async function resolveFileSpaceDek(
  store: AccountStore,
  keyWrapper: KeyWrapper,
  scope: { teamID: string; workspaceID: string; fileSpaceID: string; token: string; now: Date; storage: StorageDefaults },
  dekVersion?: number,
): Promise<{ dek: Buffer; dekVersion: number } | null> {
  const encryption = await store.fileSpaceEncryptionKeyVersion({ ...scope, ...(dekVersion === undefined ? {} : { dekVersion }) });
  if (encryption.encryptionMode !== "managed_kms" || !encryption.wrappedDek) {
    return null;
  }
  return {
    dek: await keyWrapper.decryptDataKey(encryption.wrappedDek, encryption.kmsKeyArn ?? undefined),
    dekVersion: encryption.dekVersion,
  };
}

export type FileSpaceDekResolver = (dekVersion?: number) => Promise<{ dek: Buffer; dekVersion: number } | null>;

export function fileSpaceDekResolver(
  store: AccountStore,
  keyWrapper: KeyWrapper,
  scope: { teamID: string; workspaceID: string; fileSpaceID: string; token: string; now: Date; storage: StorageDefaults },
): FileSpaceDekResolver {
  const cache = new Map<number | undefined, Promise<{ dek: Buffer; dekVersion: number } | null>>();
  return (dekVersion) => {
    let pending = cache.get(dekVersion);
    if (!pending) {
      pending = resolveFileSpaceDek(store, keyWrapper, scope, dekVersion);
      cache.set(dekVersion, pending);
    }
    return pending;
  };
}

export async function decryptThumbnail(
  resolveDek: FileSpaceDekResolver,
  payload: Buffer,
  aad: string,
  fileDekVersion: number,
): Promise<Buffer> {
  const primary = await resolveDek(fileDekVersion);
  if (!primary) throw new Error("data encryption key is unavailable");
  try {
    return decryptEnvelope(primary.dek, payload, aad);
  } catch (error) {
    const current = await resolveDek();
    if (!current || current.dekVersion === primary.dekVersion) throw error;
    return decryptEnvelope(current.dek, payload, aad);
  }
}

export async function authorizedObjectIdentity(
  objectStore: FileSpaceObjectStore,
  store: AccountStore,
  context: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
  scope: Parameters<AccountStore["fileSpaceSnapshot"]>[0],
  objectKey: string,
  credentials?: ObjectStoreCredentials,
): Promise<{ versionID?: string; etag?: string }> {
  const state = await store.fileSpaceBootstrapState(scope);
  if (state.bootstrapped) {
    const match = await store.findAuthorizedObjectIdentity({ ...scope, objectKey });
    if (match) return match;
  } else if (context.fullSpaceAccess) {
    const appConfig = context.appConfig;
    const stored = await objectStore.getControlManifest({
      bucket: appConfig.bucket!, region: appConfig.region!, endpointURL: appConfig.endpointURL, objectKey: appConfig.controlKey!,
      ...(credentials ? { credentials } : {}),
    });
    if (stored) {
      const manifest = legacyControlManifestSchema.parse(JSON.parse(stored.body));
      for (const file of manifest.files) {
        if (file.key === objectKey || (file.chunks ?? []).some((chunk) => chunk.key === objectKey)) return {};
      }
    }
  }
  throw new Error("object download is not authorized");
}

export function mutationFingerprint(operation: string, deviceID: string, resourceID: string | undefined, payload: unknown): string {
  return createHash("sha256").update(JSON.stringify({ operation, deviceID, resourceID, payload })).digest("hex");
}

export function fileSpaceScope(context: Context, token: string, currentTime: Date, storage: ApiConfig["storage"], minAccess: "read" | "write" = "write") {
  return {
    teamID: context.req.param("teamID")!,
    workspaceID: context.req.param("workspaceID")!,
    fileSpaceID: context.req.param("fileSpaceID")!,
    token,
    now: currentTime,
    storage,
    minAccess,
  };
}

export function cutoverPending(context: Context): Response {
  return context.json({
    error: "authoritative filespace mutations are unavailable during storage cutover",
    code: "cutover_pending",
  }, 503);
}

export async function uploadingResponse(
  issuer: StorageGrantIssuer,
  grantContext: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
  result: Extract<Awaited<ReturnType<AccountStore["prepareFileReplacement"]>>, { status: "uploading" }>,
  credentials?: ObjectStoreCredentials,
) {
  const expiresAt = result.upload.expiresAt;
  const grant = await issuer.issue({
    operation: "upload",
    bucket: grantContext.appConfig.bucket!,
    region: grantContext.appConfig.region!,
    endpointURL: grantContext.appConfig.endpointURL,
    objectKey: result.upload.objectKey,
    contentType: result.item.contentType,
    contentLength: result.upload.expectedSizeBytes,
    expiresAt,
    ...(credentials ? { credentials } : {}),
  });
  return {
    status: result.status,
    item: result.item,
    ...(result.revision === undefined ? {} : { revision: result.revision }),
    upload: {
      id: result.upload.id,
      method: grant.method,
      url: grant.url,
      headers: grant.headers,
      objectKey: grant.objectKey,
      expiresAt: grant.expiresAt,
    },
  };
}

export async function bootstrapFileSpace(
  objectStore: FileSpaceObjectStore,
  store: AccountStore,
  context: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
  scope: Parameters<AccountStore["fileSpaceSnapshot"]>[0],
  credentials?: ObjectStoreCredentials,
): Promise<boolean> {
  const { appConfig } = context;
  if (!appConfig.bucket || !appConfig.region || !appConfig.controlKey) {
    throw new Error("filespace object store is not configured");
  }
  const state = await store.fileSpaceBootstrapState(scope);
  if (state.bootstrapped) return false;
  const stored = await objectStore.getControlManifest({
    bucket: appConfig.bucket,
    region: appConfig.region,
    endpointURL: appConfig.endpointURL,
    objectKey: appConfig.controlKey,
    ...(credentials ? { credentials } : {}),
  });
  if (stored === null) {
    const emptyBody = JSON.stringify({ schemaVersion: 1, workspace: context.workspace.name, revision: 0, files: [], directories: [] }, null, 2) + "\n";
    const initialized = await objectStore.initializeControlManifest({
      bucket: appConfig.bucket, region: appConfig.region, endpointURL: appConfig.endpointURL,
      objectKey: appConfig.controlKey, body: emptyBody,
      ...(credentials ? { credentials } : {}),
    });
    if (initialized) return await store.bootstrapFileSpace({ ...scope, manifest: legacyControlManifestSchema.parse(JSON.parse(emptyBody)) });
    return await bootstrapFileSpace(objectStore, store, context, scope, credentials);
  }
  if (!stored.etag) throw new Error("legacy control manifest cannot be fenced");
  const manifest = legacyControlManifestSchema.parse(JSON.parse(stored.body));
  const fencedBody = JSON.stringify({ ...JSON.parse(stored.body) as Record<string, unknown>, revision: manifest.revision ?? 0 }, null, 2) + "\n";
  await objectStore.claimControlManifest({
    bucket: appConfig.bucket, region: appConfig.region, endpointURL: appConfig.endpointURL,
    objectKey: appConfig.controlKey, body: fencedBody, expectedETag: stored.etag,
    ...(credentials ? { credentials } : {}),
  });
  return await store.bootstrapFileSpace({ ...scope, manifest });
}

export async function publishControlManifest(
  objectStore: FileSpaceObjectStore,
  store: AccountStore,
  context: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
  scope: Parameters<AccountStore["fileSpaceSnapshot"]>[0],
): Promise<void> {
  const key = scope.fileSpaceID;
  const prior = publicationQueue.get(key) ?? Promise.resolve();
  const publication = prior.catch(() => {}).then(async () => {
    await publishControlManifestNow(objectStore, store, context, scope);
  });
  publicationQueue.set(key, publication);
  try {
    await publication;
  } finally {
    if (publicationQueue.get(key) === publication) publicationQueue.delete(key);
  }
}

export async function publishControlManifestNow(
  objectStore: FileSpaceObjectStore,
  store: AccountStore,
  context: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
  scope: Parameters<AccountStore["fileSpaceSnapshot"]>[0],
): Promise<void> {
  const snapshot = await store.fileSpaceSnapshot({ ...scope, systemView: true });
  const state = await store.fileSpaceBootstrapState(scope);
  if (snapshot.revision < state.publishedRevision) return;
  const { appConfig } = context;
  if (!appConfig.bucket || !appConfig.region || !appConfig.controlKey) {
    throw new Error("filespace object store is not configured");
  }
  const body = JSON.stringify({ ...controlManifest(snapshot, context), publishedAt: new Date().toISOString() }, null, 2) + "\n";
  await objectStore.putControlManifest({
    bucket: appConfig.bucket,
    region: appConfig.region,
    endpointURL: appConfig.endpointURL,
    objectKey: appConfig.controlKey,
    body,
    revision: snapshot.revision,
  });
  await store.markFileSpacePublished({ ...scope, revision: snapshot.revision });
}

export function controlManifest(
  snapshot: Awaited<ReturnType<AccountStore["fileSpaceSnapshot"]>>,
  context: Awaited<ReturnType<AccountStore["storageGrantContext"]>>,
) {
  const { appConfig } = context;
  const paths = itemPaths(snapshot.items);
  return {
    schemaVersion: 1,
    workspace: context.workspace.name,
    publisherDeviceID: appConfig.deviceID,
    revision: snapshot.revision,
    files: snapshot.items.filter((item) =>
      item.kind === "file" && (item.uploadStatus !== "uploading" || item.chunkSizeBytes !== undefined)
    ).map((item) => ({
      fileID: item.id,
      version: item.version,
      path: paths.get(item.id),
      logicalSizeBytes: item.sizeBytes,
      modifiedTime: item.modifiedAt,
      workspace: context.workspace.name,
      source: item.source ?? "supadrive-api",
      type: item.contentType,
      bucket: item.bucket ?? appConfig.bucket,
      region: item.region ?? appConfig.region,
      key: item.objectKey,
      ...(item.objectETag ? { objectETag: item.objectETag } : {}),
      ...(item.objectVersionID ? { objectVersionID: item.objectVersionID } : {}),
      ...(item.endpoint ?? appConfig.endpointURL ? { endpoint: item.endpoint ?? appConfig.endpointURL } : {}),
      ...(item.tags ? { tags: item.tags } : {}),
      uploadStatus: item.uploadStatus ?? "complete",
      ...(item.chunkSizeBytes ? { chunkSizeBytes: item.chunkSizeBytes } : {}),
      chunks: item.chunks ?? [],
    })),
    directories: snapshot.items.filter((item) => item.kind === "folder").map((item) => ({
      itemID: item.id,
      version: item.version,
      path: paths.get(item.id),
      modifiedTime: item.modifiedAt,
    })),
  };
}

export function itemPaths(items: Awaited<ReturnType<AccountStore["fileSpaceSnapshot"]>>["items"]): Map<string, string> {
  const byID = new Map(items.map((item) => [item.id, item]));
  const paths = new Map<string, string>();
  const resolve = (itemID: string, visited = new Set<string>()): string => {
    const cached = paths.get(itemID);
    if (cached) {
      return cached;
    }
    if (visited.has(itemID)) {
      throw new Error("filespace item hierarchy is invalid");
    }
    visited.add(itemID);
    const item = byID.get(itemID);
    if (!item) {
      throw new Error("filespace item not found");
    }
    const path = item.parentItemID ? `${resolve(item.parentItemID, visited)}/${item.name}` : item.name;
    paths.set(itemID, path);
    return path;
  };
  for (const item of items) {
    resolve(item.id);
  }
  return paths;
}

export async function rateLimit(
  context: Context,
  limiter: RateLimiter,
  key: string,
  policy: RateLimitPolicy,
): Promise<Response | null> {
  const result = await limiter.consume(key, policy);
  if (result.allowed) {
    return null;
  }
  context.header("Retry-After", String(result.retryAfterSeconds));
  return context.json({ error: "too many requests" }, 429);
}

export function clientAddress(context: Context): string {
  if (!context.env?.incoming && !context.env?.server?.incoming) return "unknown";
  const remote = getConnInfo(context).remote.address ?? "unknown";
  // The deployed Caddy proxy connects over loopback and replaces this header.
  if (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") {
    const forwarded = context.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return remote;
}

export function loginAllowed(config: ApiConfig, email: string): boolean {
  return config.allowedLoginEmails.length === 0 || config.allowedLoginEmails.includes(email.toLowerCase());
}

export function loginNotAllowed(context: Context): Response {
  return context.json({ error: "sign-in is not available for this account" }, 403);
}

export function storageGrantObjectKey(
  appConfig: {
    controlKey?: string;
    priorityKey?: string;
    objectPrefix?: string;
  },
  input: StorageGrantRequest,
): string {
  switch (input.target) {
  case "control":
    if (!appConfig.controlKey) {
      throw new Error("control storage is not configured");
    }
    return appConfig.controlKey;
  case "priority":
    if (!appConfig.priorityKey) {
      throw new Error("priority storage is not configured");
    }
    return appConfig.priorityKey;
  case "object":
    if (!appConfig.objectPrefix || !input.relativePath) {
      throw new Error("object storage is not configured");
    }
    return joinPrefix(appConfig.objectPrefix, input.relativePath);
  }
}
