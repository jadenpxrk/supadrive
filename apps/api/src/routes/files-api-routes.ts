import { createHash, randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";

import {
  filesBatchSchema,
  filesContentGetQuerySchema,
  filesContentPutQuerySchema,
  filesDeleteQuerySchema,
  filesFinalizeUploadSchema,
  filesMkdirSchema,
  filesPrepareSlabSchema,
  filesPrepareUploadSchema,
  filesRenameSchema,
  filesStatQuerySchema,
  filesSymlinkSchema,
  filesEncryptionKeyQuerySchema,
  filesLinkSchema,
  filesStatsSchema,
  filesSyncSchema,
  filesTreeQuerySchema,
  listFileLocksQuerySchema,
  releaseFileLockSchema,
  acquireFileLockSchema,
  type FilesBatchOperation,
} from "../contracts/files-api.js";
import { fileSpaceEventsQuerySchema, type FileSpaceItem } from "../contracts/files.js";
import { isAccessKeyToken } from "../services/access-key.js";
import { decryptEnvelope, encryptEnvelope } from "../services/envelope-crypto.js";
import { isKeyRevokedEvent } from "../services/file-space-events.js";
import { accessTokenFromAuthorization, joinPrefix, type StorageGrantContext } from "../store/account-store.js";
import { DEFAULT_BRANCH_ID, FileSpaceConflictError, itemNameKey } from "../store/file-space-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, fileSpaceScope, mutationFingerprint, resolveFileSpaceDek, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";

export type FilesTarget = {
  scope: ReturnType<typeof fileSpaceScope> & { branchID: string; resolvedContext?: StorageGrantContext };
  branchID: string;
  grantContext: StorageGrantContext;
  deviceID: string;
};

export function parseSpacePath(rawPath: string): string[] {
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new Error("invalid path");
  }
  const trimmed = rawPath.trim();
  if (trimmed === "" || trimmed === "/") {
    return [];
  }
  const segments = trimmed.split("/").filter(Boolean);
  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.length > 255) {
      throw new Error("invalid path");
    }
  }
  return segments;
}

function formatSpacePath(segments: string[]): string {
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

export function buildChildIndex(items: FileSpaceItem[], caseSensitive: boolean): Map<string, FileSpaceItem> {
  const index = new Map<string, FileSpaceItem>();
  for (const item of items) {
    const parent = item.parentItemID ?? "";
    index.set(`${parent}\0${itemNameKey(item.name, caseSensitive)}`, item);
  }
  return index;
}

export function resolvePathFromIndex(
  index: Map<string, FileSpaceItem>,
  segments: string[],
  caseSensitive: boolean,
): FileSpaceItem | null {
  let parentID = "";
  let current: FileSpaceItem | null = null;
  for (const segment of segments) {
    const next = index.get(`${parentID}\0${itemNameKey(segment, caseSensitive)}`);
    if (!next) {
      return null;
    }
    current = next;
    parentID = next.id;
  }
  return current;
}

function syntheticRootItem(target: FilesTarget): FileSpaceItem {
  return {
    id: "root",
    fileSpaceID: target.scope.fileSpaceID,
    branchID: target.branchID,
    parentItemID: null,
    kind: "folder",
    name: "/",
    version: 1,
    modifiedAt: target.grantContext.fileSpace.createdAt,
  };
}

function sanitizeContentType(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const clean = raw.split(";", 1)[0]?.trim();
  return clean && clean.length <= 255 ? clean : undefined;
}

export async function resolveFilesTarget(
  context: Context,
  ctx: SupadriveRouteContext,
  minAccess: "read" | "write",
  requestedBranch?: string,
  explicitScope?: { teamID: string; workspaceID: string; fileSpaceID: string },
): Promise<FilesTarget | Response> {
  const token = accessTokenFromAuthorization(context.req.header("authorization"));
  if (!token) {
    return context.text("missing session token", 401);
  }
  const currentTime = ctx.now();
  let headerTeamID = explicitScope?.teamID ?? context.req.header("x-supadrive-team-id") ?? context.req.query("teamID");
  const headerWorkspaceID = explicitScope?.workspaceID
    ?? context.req.header("x-supadrive-workspace-id")
    ?? context.req.header("x-space-workspace-id")
    ?? context.req.query("workspaceID");
  const headerFileSpaceID = explicitScope?.fileSpaceID
    ?? context.req.header("x-supadrive-file-space-id")
    ?? context.req.header("x-space-drive-id")
    ?? context.req.query("fileSpaceID");

  let teamID: string;
  let workspaceID: string;
  let fileSpaceID: string;
  let branchID: string | undefined;

  if (isAccessKeyToken(token)) {
    if (headerTeamID && headerWorkspaceID && headerFileSpaceID) {
      teamID = headerTeamID;
      workspaceID = headerWorkspaceID;
      fileSpaceID = headerFileSpaceID;
      branchID = requestedBranch;
    } else {
      const key = await ctx.store.resolveAccessKey({ token, now: currentTime, storage: ctx.config.storage });
      if (
        (headerTeamID && headerTeamID !== key.teamID)
        || (headerWorkspaceID && headerWorkspaceID !== key.workspaceID)
        || (headerFileSpaceID && key.fileSpaceID !== null && headerFileSpaceID !== key.fileSpaceID)
      ) {
        throw new Error("forbidden");
      }
      const keyFileSpaceID = key.fileSpaceID ?? headerFileSpaceID;
      if (!keyFileSpaceID) {
        return context.json({ error: "missing filespace scope", code: "missing_scope", effect: "None" }, 400);
      }
      if (requestedBranch !== undefined && key.branchID !== null && requestedBranch !== key.branchID) {
        throw new Error("forbidden");
      }
      if (minAccess === "write" && key.access !== "write") {
        throw new Error("forbidden");
      }
      teamID = key.teamID;
      workspaceID = key.workspaceID;
      fileSpaceID = keyFileSpaceID;
      branchID = requestedBranch ?? key.branchID ?? DEFAULT_BRANCH_ID;
    }
  } else {
    if (!headerTeamID && headerWorkspaceID) {
      headerTeamID = (await ctx.store.workspaceByIDRecord(headerWorkspaceID))?.teamID;
    }
    if (!headerTeamID || !headerWorkspaceID || !headerFileSpaceID) {
      return context.json({ error: "missing team, workspace, or filespace scope", effect: "None" }, 400);
    }
    teamID = headerTeamID;
    workspaceID = headerWorkspaceID;
    fileSpaceID = headerFileSpaceID;
    branchID = requestedBranch ?? DEFAULT_BRANCH_ID;
  }

  const scope: FilesTarget["scope"] = {
    teamID,
    workspaceID,
    fileSpaceID,
    token,
    now: currentTime,
    storage: ctx.config.storage,
    minAccess,
    branchID: branchID ?? DEFAULT_BRANCH_ID,
  };
  const grantContext = await ctx.store.storageGrantContext(
    branchID === undefined ? { ...scope, branchID: undefined } : scope,
  );
  if (grantContext.fileSpace.purgeAt) {
    throw new Error("filespace not found");
  }
  const resolvedBranchID = branchID ?? grantContext.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  scope.branchID = resolvedBranchID;
  scope.resolvedContext = grantContext;
  return {
    scope,
    branchID: resolvedBranchID,
    grantContext,
    deviceID: grantContext.appConfig.deviceID ?? "files-api",
  };
}

async function ensureFolders(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  segments: string[],
  options: { parents: boolean; mode?: number; createLeaf: boolean; nameKey?: string },
): Promise<{ folderID: string | null; item: FileSpaceItem | null; leafItem: FileSpaceItem | null; revision: number; created: boolean }> {
  const limit = options.createLeaf ? segments.length : Math.max(0, segments.length - 1);
  const paths: string[][] = [];
  for (let i = 1; i <= limit; i += 1) {
    paths.push(segments.slice(0, i));
  }
  const includeLeaf = !options.createLeaf && segments.length > 0;
  if (includeLeaf) {
    paths.push(segments);
  }
  if (paths.length === 0) {
    const state = await ctx.store.fileSpaceBootstrapState(target.scope);
    return { folderID: null, item: null, leafItem: null, revision: state.revision, created: false };
  }
  const resolved = await ctx.store.resolveFileSpacePaths({
    ...target.scope,
    branchID: target.branchID,
    paths,
  });
  let revision = resolved.revision;
  let parentID: string | null = null;
  let lastItem: FileSpaceItem | null = null;
  let created = false;

  for (let i = 0; i < limit; i += 1) {
    const segment = segments[i]!;
    const isLeaf = options.createLeaf && i === segments.length - 1;
    const existing = resolved.items[i] ?? null;
    if (existing) {
      if (existing.kind !== "folder") {
        throw new Error(isLeaf ? "resource already exists" : "path is not a directory");
      }
      if (isLeaf && !options.parents) {
        throw new Error("resource already exists");
      }
      parentID = existing.id;
      lastItem = existing;
      continue;
    }
    if (!isLeaf && !options.parents) {
      throw new Error("parent folder not found");
    }
    const idempotencyKey = `files-api-mkdir-${randomUUID()}`;
    const payload = { branchID: target.branchID, parentItemID: parentID, name: segment, mode: isLeaf ? options.mode : undefined };
    try {
      const result = await ctx.store.createFileSpaceItem({
        ...target.scope,
        deviceID: target.deviceID,
        idempotencyKey,
        baseRevision: revision,
        ignoreBaseRevision: true,
        kind: "folder",
        branchID: target.branchID,
        parentItemID: parentID,
        name: segment,
        ...(isLeaf && options.nameKey !== undefined ? { nameKey: options.nameKey } : {}),
        ...(isLeaf && options.mode !== undefined ? { mode: options.mode } : {}),
        modifiedAt: ctx.now().toISOString(),
        objectPrefix: target.grantContext.appConfig.objectPrefix!,
        requestFingerprint: mutationFingerprint("create-item", target.deviceID, target.scope.fileSpaceID, payload),
      });
      if (result.status !== "committed") {
        throw new Error("unexpected upload state");
      }
      revision = result.revision;
      parentID = result.item.id;
      lastItem = result.item;
      created = true;
    } catch (error) {
      const isConflict = (error instanceof Error && error.message.includes("already exists"))
        || (typeof error === "object" && error !== null && "code" in error && error.code === "23505");
      if (!options.parents || !isConflict) {
        throw error;
      }
      const raced = await ctx.store.resolveFileSpacePaths({
        ...target.scope,
        branchID: target.branchID,
        paths: [segments.slice(0, i + 1)],
      });
      const winner = raced.items[0];
      if (!winner) {
        throw error;
      }
      if (winner.kind !== "folder") {
        throw new Error(isLeaf ? "resource already exists" : "path is not a directory");
      }
      revision = raced.revision;
      parentID = winner.id;
      lastItem = winner;
    }
  }

  const leafItem = includeLeaf && !created ? (resolved.items[limit] ?? null) : null;
  return { folderID: parentID, item: lastItem, leafItem, revision, created };
}

async function upsertFileItem(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: {
    segments: string[];
    mkdirs: boolean;
    idempotencyKey: string;
    sizeBytes: number;
    contentType?: string;
    contentSha256?: string;
    reuseObjectKey?: string;
    encrypted?: boolean;
    encryptionIV?: string;
    dekVersion?: number;
    encryptedSizeBytes?: number;
    slabOffset?: number;
    slabLength?: number;
    mode?: number;
    nameKey?: string;
    objectPrefix: string;
    fingerprintPayload: unknown;
    createOnly?: boolean;
  },
) {
  if (input.segments.length === 0) {
    throw new Error("invalid path");
  }
  const { folderID: parentItemID, revision: parentRevision, leafItem: existing } = await ensureFolders(ctx, target, input.segments, {
    parents: input.mkdirs,
    createLeaf: false,
  });
  const name = input.segments[input.segments.length - 1]!;
  if (existing && input.createOnly) {
    throw new Error("resource already exists");
  }
  if (existing && existing.kind !== "file") {
    throw new Error("cannot overwrite directory");
  }
  const shared = {
    ...target.scope,
    deviceID: target.deviceID,
    idempotencyKey: input.idempotencyKey,
    sizeBytes: input.sizeBytes,
    ...(input.contentType ? { contentType: input.contentType } : {}),
    ...(input.contentSha256 === undefined ? {} : { contentSha256: input.contentSha256 }),
    ...(input.reuseObjectKey ? { reuseObjectKey: input.reuseObjectKey } : {}),
    ...(input.encrypted === undefined ? {} : { encrypted: input.encrypted }),
    ...(input.encryptionIV === undefined ? {} : { encryptionIV: input.encryptionIV }),
    ...(input.dekVersion === undefined ? {} : { dekVersion: input.dekVersion }),
    ...(input.encryptedSizeBytes === undefined ? {} : { encryptedSizeBytes: input.encryptedSizeBytes }),
    ...(input.slabOffset === undefined ? {} : { slabOffset: input.slabOffset }),
    ...(input.slabLength === undefined ? {} : { slabLength: input.slabLength }),
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(input.nameKey === undefined ? {} : { nameKey: input.nameKey }),
    modifiedAt: ctx.now().toISOString(),
    objectPrefix: input.objectPrefix,
  };
  const prepared = existing
    ? await ctx.store.prepareFileReplacement({
      ...shared,
      baseRevision: parentRevision,
      baseVersion: existing.version,
      itemID: existing.id,
      requestFingerprint: mutationFingerprint("replace-file", target.deviceID, existing.id, input.fingerprintPayload),
    })
    : await ctx.store.createFileSpaceItem({
      ...shared,
      baseRevision: parentRevision,
      ignoreBaseRevision: true,
      kind: "file",
      branchID: target.branchID,
      parentItemID,
      name,
      requestFingerprint: mutationFingerprint("create-item", target.deviceID, target.scope.fileSpaceID, input.fingerprintPayload),
    });
  return { prepared, created: !existing, snapshotRevision: parentRevision };
}

async function commitInlineFile(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: {
    segments: string[];
    bytes: Uint8Array;
    contentType?: string;
    mkdirs: boolean;
    mode?: number;
    nameKey?: string;
    createOnly?: boolean;
  },
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem; created: boolean }> {
  if (target.grantContext.fileSpace.encryptionMode === "client_e2ee") {
    throw new Error("forbidden: server-side plaintext content access is disabled on client_e2ee drives");
  }
  const storage = target.grantContext.appConfig;
  if (!storage.bucket || !storage.region || !storage.objectPrefix) {
    throw new Error("filespace object store is not configured");
  }
  const credentials = await resolveStorageCredentials(ctx, target.grantContext);
  const isManagedEncrypted = target.grantContext.fileSpace.encryptionMode === "managed_kms";
  const contentType = input.contentType ?? "application/octet-stream";
  const contentSha256 = createHash("sha256").update(input.bytes).digest("hex");
  const existingBlob = await ctx.store.findBlobBySha256({ ...target.scope, contentSha256 });
  const currentDek = isManagedEncrypted ? await resolveFileSpaceDek(ctx.store, ctx.keyWrapper, target.scope) : null;
  if (isManagedEncrypted && !currentDek) throw new Error("data encryption key is unavailable");
  const encrypted = isManagedEncrypted ? true : undefined;
  const dekVersion = currentDek ? (existingBlob ? (existingBlob.dekVersion ?? 1) : currentDek.dekVersion) : undefined;

  const { prepared, created, snapshotRevision } = await upsertFileItem(ctx, target, {
    segments: input.segments,
    mkdirs: input.mkdirs,
    idempotencyKey: `files-api-put-${randomUUID()}`,
    sizeBytes: input.bytes.byteLength,
    contentType,
    contentSha256,
    reuseObjectKey: existingBlob?.objectKey,
    encrypted,
    dekVersion,
    mode: input.mode,
    nameKey: input.nameKey,
    objectPrefix: storage.objectPrefix,
    createOnly: input.createOnly,
    fingerprintPayload: {
      sizeBytes: input.bytes.byteLength,
      contentType,
      contentSha256,
      mode: input.mode,
    },
  });

  if (prepared.status !== "uploading") {
    return { status: "committed", revision: prepared.revision, item: prepared.item, created };
  }

  let bodyToStore: Uint8Array = input.bytes;
  if (currentDek) {
    bodyToStore = encryptEnvelope(
      currentDek.dek,
      Buffer.from(input.bytes),
      `${target.scope.fileSpaceID}:${prepared.upload.objectKey}`,
    );
  }

  const identity = await ctx.fileSpaceObjectStore.putObject({
    bucket: storage.bucket,
    region: storage.region,
    endpointURL: storage.endpointURL,
    objectKey: prepared.upload.objectKey,
    body: bodyToStore,
    contentType,
    ...(credentials ? { credentials } : {}),
  });

  const finalized = await ctx.store.finalizeFileUpload({
    ...target.scope,
    uploadID: prepared.upload.id,
    idempotencyKey: `files-api-fin-${randomUUID()}`,
    baseRevision: prepared.revision ?? snapshotRevision,
    identity,
    contentSha256,
    ...(encrypted ? { encrypted: true } : {}),
    ...(dekVersion === undefined ? {} : { dekVersion }),
    requestFingerprint: mutationFingerprint("finalize-upload", target.deviceID, prepared.upload.id, {
      uploadID: prepared.upload.id,
    }),
  });

  return { status: "committed", revision: finalized.revision, item: finalized.item, created };
}

async function commitSlabRef(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: Extract<FilesBatchOperation, { op: "put_slab_ref" }>,
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem }> {
  const storage = target.grantContext.appConfig;
  if (!storage.objectPrefix) {
    throw new Error("filespace object store is not configured");
  }
  const slabPrefix = `${storage.objectPrefix}/slabs/`;
  if (
    !input.slabObjectKey.startsWith(slabPrefix)
    || input.slabObjectKey.includes("..")
    || input.slabObjectKey.includes("\\")
    || input.slabObjectKey.includes("\0")
  ) {
    throw new Error("forbidden: invalid slab object key");
  }
  const { prepared: result } = await upsertFileItem(ctx, target, {
    segments: parseSpacePath(input.path),
    mkdirs: Boolean(input.mkdirs),
    idempotencyKey: `files-api-slab-${randomUUID()}`,
    sizeBytes: input.sizeBytes,
    contentType: input.contentType ?? "application/octet-stream",
    reuseObjectKey: input.slabObjectKey,
    slabOffset: input.offset,
    slabLength: input.length,
    contentSha256: input.contentSha256,
    encrypted: input.encrypted,
    encryptionIV: input.encryptionIV,
    dekVersion: await encryptedDekVersion(ctx, target, input.encrypted, input.dekVersion),
    mode: input.mode,
    nameKey: input.nameKey,
    objectPrefix: storage.objectPrefix,
    fingerprintPayload: input,
  });
  if (result.status !== "committed") {
    throw new Error("unexpected upload state");
  }
  return result;
}

async function encryptedDekVersion(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  encrypted: boolean | undefined,
  requested: number | undefined,
): Promise<number | undefined> {
  if (!encrypted) return undefined;
  if (target.grantContext.fileSpace.encryptionMode !== "managed_kms") return requested;
  const key = await ctx.store.fileSpaceEncryptionKeyVersion({
    ...target.scope,
    ...(requested === undefined ? {} : { dekVersion: requested }),
  });
  return key.dekVersion;
}

function withLinkCountFromMap(item: FileSpaceItem, linkCounts: Record<string, number>): FileSpaceItem {
  if (!item.inodeID) return item;
  return { ...item, nlink: linkCounts[item.inodeID] ?? 1 };
}

export function parseByteRange(header: string | undefined, total: number): { start: number; end: number } | "unsatisfiable" | null {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const count = Number(match[2]);
    if (count === 0 || total === 0) return "unsatisfiable";
    return { start: Math.max(0, total - count), end: total - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? total - 1 : Number(match[2]);
  if (total === 0 || start >= total || start > end) return "unsatisfiable";
  return { start, end: Math.min(end, total - 1) };
}

async function loadFileBytes(ctx: SupadriveRouteContext, target: FilesTarget, item: FileSpaceItem): Promise<Uint8Array> {
  if (item.kind !== "file" || !item.objectKey) {
    throw new Error("item is not a file");
  }
  const storage = target.grantContext.appConfig;
  if (!storage.bucket || !storage.region) {
    throw new Error("storage grant issuer is not configured");
  }
  const credentials = await resolveStorageCredentials(ctx, target.grantContext);
  const rawBytes = await ctx.fileSpaceObjectStore.getObject({
    bucket: item.bucket ?? storage.bucket,
    region: item.region ?? storage.region,
    endpointURL: item.endpoint ?? storage.endpointURL,
    objectKey: item.objectKey,
    versionID: item.objectVersionID,
    ...(credentials ? { credentials } : {}),
  });
  if (rawBytes === null) {
    throw new Error("item not found");
  }
  const isSlab = item.slabOffset !== undefined && item.slabLength !== undefined;
  let payload = rawBytes;
  if (isSlab) {
    const end = item.slabOffset! + item.slabLength!;
    if (end > rawBytes.byteLength) {
      throw new Error("slab range out of bounds");
    }
    payload = rawBytes.subarray(item.slabOffset!, end);
  }
  if (target.grantContext.fileSpace.encryptionMode !== "managed_kms" || !item.encrypted) {
    return new Uint8Array(payload);
  }
  const key = await resolveFileSpaceDek(ctx.store, ctx.keyWrapper, target.scope, item.dekVersion ?? 1);
  if (!key) {
    throw new Error("data encryption key is unavailable");
  }
  const aad = isSlab
    ? `${target.scope.fileSpaceID}:${item.objectKey}:${item.slabOffset}`
    : `${target.scope.fileSpaceID}:${item.objectKey}`;
  return new Uint8Array(decryptEnvelope(key.dek, Buffer.from(payload), aad));
}

async function performMkdir(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: { path: string; parents?: boolean; mode?: number; nameKey?: string },
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem; created: boolean }> {
  const segments = parseSpacePath(input.path);
  if (segments.length === 0) {
    if (!input.parents) {
      throw new Error("resource already exists");
    }
    const state = await ctx.store.fileSpaceBootstrapState(target.scope);
    return { status: "committed", revision: state.revision, item: syntheticRootItem(target), created: false };
  }
  const ensured = await ensureFolders(ctx, target, segments, {
    parents: Boolean(input.parents),
    mode: input.mode,
    createLeaf: true,
    nameKey: input.nameKey,
  });
  return { status: "committed", revision: ensured.revision, item: ensured.item!, created: ensured.created };
}

async function performSymlink(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: { path: string; target: string; parents?: boolean; mode?: number; nameKey?: string },
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem }> {
  const segments = parseSpacePath(input.path);
  if (segments.length === 0) {
    throw new Error("invalid path");
  }
  const { folderID: parentItemID, revision } = await ensureFolders(ctx, target, segments, {
    parents: Boolean(input.parents),
    createLeaf: false,
  });
  const name = segments[segments.length - 1]!;
  const idempotencyKey = `files-api-symlink-${randomUUID()}`;
  const mode = input.mode ?? 0o120777;
  const result = await ctx.store.createFileSpaceItem({
    ...target.scope,
    deviceID: target.deviceID,
    idempotencyKey,
    baseRevision: revision,
    ignoreBaseRevision: true,
    kind: "symlink",
    branchID: target.branchID,
    parentItemID,
    name,
    ...(input.nameKey === undefined ? {} : { nameKey: input.nameKey }),
    mode,
    linkTarget: input.target,
    modifiedAt: ctx.now().toISOString(),
    objectPrefix: target.grantContext.appConfig.objectPrefix!,
    requestFingerprint: mutationFingerprint("create-item", target.deviceID, target.scope.fileSpaceID, {
      kind: "symlink",
      branchID: target.branchID,
      parentItemID,
      name,
      linkTarget: input.target,
      mode,
    }),
  });
  if (result.status !== "committed") {
    throw new Error("unexpected upload state");
  }
  return { status: "committed", revision: result.revision, item: result.item };
}

async function performRename(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: { fromPath: string; toPath: string; replace?: boolean; nameKey?: string },
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem }> {
  const fromSegments = parseSpacePath(input.fromPath);
  const toSegments = parseSpacePath(input.toPath);
  if (fromSegments.length === 0 || toSegments.length === 0) {
    throw new Error("invalid path");
  }
  const toParentSegments = toSegments.slice(0, -1);
  const resolvedPaths = await ctx.store.resolveFileSpacePaths({
    ...target.scope,
    branchID: target.branchID,
    paths: toParentSegments.length > 0 ? [fromSegments, toParentSegments] : [fromSegments],
  });
  const source = resolvedPaths.items[0] ?? null;
  if (!source) {
    throw new Error("item not found");
  }
  const toParent = toParentSegments.length === 0 ? null : (resolvedPaths.items[1] ?? null);
  if (toParentSegments.length > 0 && (!toParent || toParent.kind !== "folder")) {
    throw new Error("parent folder not found");
  }
  const targetName = toSegments[toSegments.length - 1]!;
  const idempotencyKey = `files-api-rename-${randomUUID()}`;
  return await ctx.store.renameFileSpaceItem({
    ...target.scope,
    itemID: source.id,
    targetParentItemID: toParent ? toParent.id : null,
    targetName,
    ...(input.nameKey === undefined ? {} : { nameKey: input.nameKey }),
    replace: Boolean(input.replace),
    idempotencyKey,
    modifiedAt: ctx.now().toISOString(),
    requestFingerprint: mutationFingerprint("rename-item", target.deviceID, source.id, {
      targetParentItemID: toParent ? toParent.id : null,
      targetName,
      replace: Boolean(input.replace),
    }),
  });
}

export async function resolvePathItem(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  rawPath: string,
  emptyError = "item not found",
): Promise<{ revision: number; item: FileSpaceItem }> {
  const segments = parseSpacePath(rawPath);
  if (segments.length === 0) {
    throw new Error(emptyError);
  }
  const resolved = await ctx.store.resolveFileSpacePaths({
    ...target.scope,
    branchID: target.branchID,
    paths: [segments],
  });
  const item = resolved.items[0] ?? null;
  if (!item) {
    throw new Error("item not found");
  }
  return { revision: resolved.revision, item };
}

async function performDelete(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: { path: string; recursive?: boolean },
): Promise<{ status: "committed"; revision: number; deletedCount: number; itemID?: string }> {
  const { revision: startRevision, item } = await resolvePathItem(ctx, target, input.path, "invalid path");
  const targets: FileSpaceItem[] = [];
  if (item.kind === "folder" && input.recursive) {
    const ordered: FileSpaceItem[] = [item];
    for (let i = 0; i < ordered.length; i += 1) {
      const parent = ordered[i]!;
      if (parent.kind !== "folder") continue;
      let cursor: string | undefined;
      for (;;) {
        const page = await ctx.store.listFileSpaceItems({
          ...target.scope,
          branchID: target.branchID,
          parentItemID: parent.id,
          ...(cursor === undefined ? {} : { cursor }),
          limit: 1000,
        });
        ordered.push(...page.items);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    }
    ordered.reverse();
    targets.push(...ordered);
  } else {
    targets.push(item);
  }
  let revision = startRevision;
  for (const node of targets) {
    const result = await ctx.store.deleteFileSpaceItem({
      ...target.scope,
      itemID: node.id,
      idempotencyKey: `files-api-delete-${randomUUID()}`,
      baseRevision: revision,
      baseVersion: node.version,
      requestFingerprint: mutationFingerprint("delete-item", target.deviceID, node.id, { itemID: node.id }),
    });
    revision = result.revision;
  }
  return { status: "committed", revision, deletedCount: targets.length, itemID: item.id };
}

async function performChmod(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  input: { path: string; mode: number },
): Promise<{ status: "committed"; revision: number; item: FileSpaceItem }> {
  const { revision, item } = await resolvePathItem(ctx, target, input.path, "invalid path");
  const idempotencyKey = `files-api-chmod-${randomUUID()}`;
  return await ctx.store.updateFileSpaceItem({
    ...target.scope,
    itemID: item.id,
    idempotencyKey,
    baseRevision: revision,
    baseVersion: item.version,
    mode: input.mode,
    modifiedAt: ctx.now().toISOString(),
    requestFingerprint: mutationFingerprint("update-item", target.deviceID, item.id, { mode: input.mode }),
  });
}

async function executeBatchOperation(
  ctx: SupadriveRouteContext,
  target: FilesTarget,
  operation: FilesBatchOperation,
): Promise<{ op: FilesBatchOperation["op"]; status: "committed"; revision: number; item?: FileSpaceItem; itemID?: string; deletedCount?: number }> {
  if (operation.op === "delete") {
    const result = await performDelete(ctx, target, operation);
    return { op: "delete", status: "committed", revision: result.revision, deletedCount: result.deletedCount, itemID: result.itemID };
  }
  let result: { revision: number; item: FileSpaceItem };
  switch (operation.op) {
  case "mkdir": result = await performMkdir(ctx, target, operation); break;
  case "symlink": result = await performSymlink(ctx, target, operation); break;
  case "rename": result = await performRename(ctx, target, operation); break;
  case "chmod": result = await performChmod(ctx, target, operation); break;
  case "put_slab_ref": result = await commitSlabRef(ctx, target, operation); break;
  case "put_inline":
    result = await commitInlineFile(ctx, target, {
      segments: parseSpacePath(operation.path),
      bytes: new Uint8Array(Buffer.from(operation.contentBase64, "base64")),
      contentType: operation.contentType,
      mkdirs: Boolean(operation.mkdirs),
      mode: operation.mode,
      nameKey: operation.nameKey,
    });
    break;
  }
  return { op: operation.op, status: "committed", revision: result.revision, item: result.item };
}

export function registerFilesApiRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, storageGrantIssuer, fileSpaceObjectStore, now, notifyCommittedRevision } = ctx;

  app.get("/v1/files/encryption/key", async (context) => {
    try {
      const query = filesEncryptionKeyQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read");
      if (resolved instanceof Response) return resolved;
      const encryption = await store.fileSpaceEncryptionKeyVersion({
        ...resolved.scope,
        ...(query.version === undefined ? {} : { dekVersion: query.version }),
      });
      context.header("Cache-Control", "no-store");
      if (encryption.encryptionMode === "none" || encryption.encryptionMode === "client_e2ee") {
        return context.json({
          encryptionMode: encryption.encryptionMode,
          dekVersion: encryption.dekVersion,
        });
      }
      if (!encryption.wrappedDek) {
        throw new Error("data encryption key is unavailable");
      }
      const dek = await ctx.keyWrapper.decryptDataKey(encryption.wrappedDek, encryption.kmsKeyArn ?? undefined);
      return context.json({
        encryptionMode: "managed_kms",
        dekVersion: encryption.dekVersion,
        dekBase64: dek.toString("base64"),
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  const lockScope = async (target: FilesTarget, path: string, minAccess: "read" | "write") => {
    const { item } = await resolvePathItem(ctx, target, path);
    return { ...target.scope, minAccess, branchID: target.branchID, itemID: item.originItemID ?? item.id };
  };

  app.post("/v1/files/locks/acquire", async (context) => {
    try {
      const input = acquireFileLockSchema.parse(await context.req.json());
      const minAccess = input.lockType === "write" ? "write" : "read";
      const resolved = await resolveFilesTarget(context, ctx, minAccess, input.branch);
      if (resolved instanceof Response) return resolved;
      const result = await store.acquireFileLock({
        ...await lockScope(resolved, input.path, minAccess),
        ownerID: input.ownerID,
        lockType: input.lockType,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
        ttlSeconds: input.ttlSeconds,
      });
      if (result.status === "conflict") {
        return context.json({ error: "file is locked", code: "file_locked", conflict: result.conflict }, 409);
      }
      return context.json({ lock: result.lock });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/locks/release", async (context) => {
    try {
      const input = releaseFileLockSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "read", input.branch);
      if (resolved instanceof Response) return resolved;
      return context.json(await store.releaseFileLock({
        ...await lockScope(resolved, input.path, "read"),
        ownerID: input.ownerID,
      }));
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/files/locks", async (context) => {
    try {
      const query = listFileLocksQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      return context.json({ locks: await store.listFileLocks(await lockScope(resolved, query.path, "read")) });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/files/events", async (context) => {
    try {
      const query = fileSpaceEventsQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(
        fileSpaceObjectStore,
        store,
        resolved.grantContext,
        resolved.scope,
        await resolveStorageCredentials(ctx, resolved.grantContext),
      );
      const subscription = ctx.fileSpaceEvents.subscribe(resolved.scope.fileSpaceID);
      return streamSSE(context, async (stream) => {
        let lastRevision = query.after;
        const writeRevision = async (revision: number, branchID: string, emittedAt: string) => {
          lastRevision = revision;
          await stream.writeSSE({
            event: "revision",
            id: String(revision),
            data: JSON.stringify({ fileSpaceID: resolved.scope.fileSpaceID, revision, branchID, emittedAt }),
            retry: 1_000,
          });
        };
        stream.onAbort(() => subscription.close());
        try {
          const current = await store.fileSpaceChanges({ ...resolved.scope, after: lastRevision, limit: 1 });
          if (current.revision > lastRevision) {
            await writeRevision(current.revision, resolved.branchID, now().toISOString());
          }
          while (!stream.aborted) {
            const event = await subscription.next(15_000);
            if (!event) {
              if (!stream.aborted) await stream.writeSSE({ event: "heartbeat", data: "{}" });
              continue;
            }
            if (isKeyRevokedEvent(event)) {
              await stream.writeSSE({ event: "key_revoked", data: JSON.stringify(event) });
              if (resolved.grantContext.accessKeyID && event.keyIDs.includes(resolved.grantContext.accessKeyID)) break;
              continue;
            }
            if (event.revision <= lastRevision) continue;
            if (event.branchID && event.branchID !== resolved.branchID) continue;
            await writeRevision(event.revision, event.branchID ?? resolved.branchID, event.emittedAt);
          }
        } finally {
          subscription.close();
        }
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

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

  app.get("/v1/files/tree", async (context) => {
    try {
      const query = filesTreeQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      const segments = parseSpacePath(query.path);
      let parentItemID: string | null = null;
      if (segments.length > 0) {
        const { item } = await resolvePathItem(ctx, resolved, query.path);
        if (item.kind !== "folder") {
          throw new Error("path is not a directory");
        }
        parentItemID = item.id;
      }
      const page = await store.listFileSpaceItems({
        ...resolved.scope,
        branchID: resolved.branchID,
        parentItemID,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      const inodeIDs = [...new Set(page.items.flatMap((item) => item.inodeID ? [item.inodeID] : []))];
      const linkCounts = inodeIDs.length > 0
        ? await store.fileSpaceInodeLinkCounts({ ...resolved.scope, branchID: resolved.branchID, inodeIDs })
        : {};
      return context.json({
        revision: page.revision,
        branchID: resolved.branchID,
        path: formatSpacePath(segments),
        items: page.items.map((item) => withLinkCountFromMap(item, linkCounts)),
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/files/stat", async (context) => {
    try {
      const query = filesStatQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      const segments = parseSpacePath(query.path);
      if (segments.length === 0) {
        const state = await store.fileSpaceBootstrapState(resolved.scope);
        return context.json({
          revision: state.revision,
          branchID: resolved.branchID,
          path: "/",
          item: syntheticRootItem(resolved),
        });
      }
      const resolvedPaths = await store.resolveFileSpacePaths({
        ...resolved.scope,
        branchID: resolved.branchID,
        paths: [segments],
        includeLinkCounts: true,
      });
      const item = resolvedPaths.items[0] ?? null;
      if (!item) {
        throw new Error("item not found");
      }
      return context.json({
        revision: resolvedPaths.revision,
        branchID: resolved.branchID,
        path: formatSpacePath(segments),
        item: withLinkCountFromMap(item, resolvedPaths.linkCounts),
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/files/content", async (context) => {
    try {
      const query = filesContentGetQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      if (resolved.grantContext.fileSpace.encryptionMode === "client_e2ee" && query.redirect !== "false") {
        return context.json({
          error: "server-side plaintext content access is disabled on client_e2ee drives",
          code: "client_e2ee_forbidden",
        }, 403);
      }
      const { item } = await resolvePathItem(ctx, resolved, query.path, "item is not a file");
      if (item.kind !== "file" || !item.objectKey) {
        throw new Error("item is not a file");
      }
      const storage = resolved.grantContext.appConfig;
      if (!storage.bucket || !storage.region) {
        throw new Error("storage grant issuer is not configured");
      }
      const credentials = await resolveStorageCredentials(ctx, resolved.grantContext);
      const isSlab = item.slabOffset !== undefined && item.slabLength !== undefined;
      const shouldDecrypt = resolved.grantContext.fileSpace.encryptionMode === "managed_kms" && Boolean(item.encrypted);
      const rangeHeader = context.req.header("range");
      context.header("Accept-Ranges", "bytes");
      if (query.redirect !== "false" && (shouldDecrypt || isSlab || rangeHeader !== undefined)) {
        const body = await loadFileBytes(ctx, resolved, item);
        const contentType = item.contentType ?? "application/octet-stream";
        const range = parseByteRange(rangeHeader, body.byteLength);
        if (range === "unsatisfiable") {
          return new Response(null, {
            status: 416,
            headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${body.byteLength}` },
          });
        }
        const slice = range ? body.subarray(range.start, range.end + 1) : body;
        return new Response(slice, {
          status: range ? 206 : 200,
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Type": contentType,
            "Content-Length": String(slice.byteLength),
            ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${body.byteLength}` } : {}),
          },
        });
      }
      const grant = await storageGrantIssuer.issue({
        operation: "download",
        bucket: item.bucket ?? storage.bucket,
        region: item.region ?? storage.region,
        endpointURL: item.endpoint ?? storage.endpointURL,
        objectKey: item.objectKey,
        versionID: item.objectVersionID,
        etag: item.objectETag,
        expiresAt: new Date(now().getTime() + 5 * 60 * 1_000).toISOString(),
        ...(credentials ? { credentials } : {}),
      });
      if (query.redirect === "false") {
        return context.json({
          url: grant.url,
          expiresAt: grant.expiresAt,
          item,
          ...(item.encrypted ? { encrypted: true } : {}),
          ...(isSlab ? { slabOffset: item.slabOffset, slabLength: item.slabLength } : {}),
        });
      }
      return context.redirect(grant.url, 302);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.put("/v1/files/content", async (context) => {
    try {
      const query = filesContentPutQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "write", query.branch);
      if (resolved instanceof Response) return resolved;
      if (resolved.grantContext.fileSpace.encryptionMode === "client_e2ee") {
        return context.json({
          error: "server-side plaintext content access is disabled on client_e2ee drives",
          code: "client_e2ee_forbidden",
        }, 403);
      }
      const credentials = await resolveStorageCredentials(ctx, resolved.grantContext);
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, credentials);
      let bytes = new Uint8Array(await context.req.arrayBuffer());
      let contentType = sanitizeContentType(context.req.header("content-type"));
      if (query.offset !== undefined) {
        const { item } = await resolvePathItem(ctx, resolved, query.path);
        const existing = await loadFileBytes(ctx, resolved, item);
        const patched = new Uint8Array(Math.max(existing.byteLength, query.offset + bytes.byteLength));
        patched.set(existing);
        patched.set(bytes, query.offset);
        bytes = patched;
        contentType = item.contentType ?? contentType;
      }
      const result = await commitInlineFile(ctx, resolved, {
        segments: parseSpacePath(query.path),
        bytes,
        contentType,
        mkdirs: query.mkdirs === "true",
        mode: query.mode,
        createOnly: query.overwrite === "false" && query.offset === undefined,
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(
        { status: result.status, revision: result.revision, item: result.item },
        result.created ? 201 : 200,
      );
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/stats", async (context) => {
    try {
      const input = filesStatsSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "read", input.branch);
      if (resolved instanceof Response) return resolved;
      const parsed = input.paths.map((path) => {
        try {
          return { path, segments: parseSpacePath(path) };
        } catch {
          return { path, segments: null };
        }
      });
      const validPaths: string[][] = [];
      const indexByEntry = new Map<number, number>();
      for (let i = 0; i < parsed.length; i += 1) {
        const segments = parsed[i]!.segments;
        if (segments && segments.length > 0) {
          indexByEntry.set(i, validPaths.length);
          validPaths.push(segments);
        }
      }
      const resolvedPaths = validPaths.length > 0
        ? await store.resolveFileSpacePaths({
          ...resolved.scope,
          branchID: resolved.branchID,
          paths: validPaths,
          includeLinkCounts: true,
        })
        : { revision: (await store.fileSpaceBootstrapState(resolved.scope)).revision, items: [], linkCounts: {} };
      const results = parsed.map((entry, i) => {
        if (!entry.segments) {
          return { path: entry.path, status: 404 as const, error: "invalid path" };
        }
        if (entry.segments.length === 0) {
          return { path: entry.path, status: 200 as const, item: syntheticRootItem(resolved) };
        }
        const item = resolvedPaths.items[indexByEntry.get(i)!] ?? null;
        return item
          ? { path: entry.path, status: 200 as const, item: withLinkCountFromMap(item, resolvedPaths.linkCounts) }
          : { path: entry.path, status: 404 as const, error: "resource not found" };
      });
      return context.json({ revision: resolvedPaths.revision, branchID: resolved.branchID, results });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/sync", async (context) => {
    try {
      const body = await context.req.json().catch(() => ({})) as Record<string, unknown>;
      const input = filesSyncSchema.parse({ ...body, ...(context.req.query("branch") ? { branch: context.req.query("branch") } : {}) });
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const state = await store.fileSpaceBootstrapState(resolved.scope);
      return context.json({ synced: true, revision: state.revision, branchID: resolved.branchID, syncedAt: now().toISOString() });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/link", async (context) => {
    try {
      const input = filesLinkSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const targetSegments = parseSpacePath(input.targetPath);
      const linkSegments = parseSpacePath(input.linkPath);
      if (targetSegments.length === 0 || linkSegments.length === 0) throw new Error("invalid path");
      const parentSegments = linkSegments.slice(0, -1);
      const lookupPaths = parentSegments.length > 0
        ? [targetSegments, parentSegments, linkSegments]
        : [targetSegments, linkSegments];
      const resolvedPaths = await store.resolveFileSpacePaths({
        ...resolved.scope,
        branchID: resolved.branchID,
        paths: lookupPaths,
      });
      const source = resolvedPaths.items[0] ?? null;
      if (!source) throw new Error("item not found");
      if (source.kind !== "file") throw new Error("item is not a file");
      const parent = parentSegments.length > 0 ? (resolvedPaths.items[1] ?? null) : null;
      if (parentSegments.length > 0 && (!parent || parent.kind !== "folder")) throw new Error("parent folder not found");
      const existingLink = resolvedPaths.items[parentSegments.length > 0 ? 2 : 1] ?? null;
      if (existingLink) throw new Error("resource already exists");
      const name = linkSegments[linkSegments.length - 1]!;
      const committed = await store.linkFileSpaceItem({
        ...resolved.scope,
        branchID: resolved.branchID,
        itemID: source.id,
        parentItemID: parent?.id ?? null,
        name,
        idempotencyKey: `files-api-link-${randomUUID()}`,
        modifiedAt: now().toISOString(),
        requestFingerprint: mutationFingerprint("link-item", resolved.deviceID, source.id, {
          parentItemID: parent?.id ?? null,
          name,
        }),
      });
      const counts = committed.item.inodeID
        ? await store.fileSpaceInodeLinkCounts({
          ...resolved.scope,
          branchID: resolved.branchID,
          inodeIDs: [committed.item.inodeID],
        })
        : {};
      await notifyCommittedRevision(resolved.scope, committed.revision, resolved.deviceID);
      return context.json({ status: "committed", revision: committed.revision, item: withLinkCountFromMap(committed.item, counts) }, 201);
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

  app.post("/v1/files/mkdir", async (context) => {
    try {
      const input = filesMkdirSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const result = await performMkdir(ctx, resolved, input);
      if (result.created) {
        await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      }
      return context.json(
        { status: result.status, revision: result.revision, item: result.item },
        result.created ? 201 : 200,
      );
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/symlink", async (context) => {
    try {
      const input = filesSymlinkSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const result = await performSymlink(ctx, resolved, input);
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/rename", async (context) => {
    try {
      const input = filesRenameSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const result = await performRename(ctx, resolved, input);
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/files", async (context) => {
    try {
      const query = filesDeleteQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "write", query.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const result = await performDelete(ctx, resolved, {
        path: query.path,
        recursive: query.recursive === "true",
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/batch", async (context) => {
    try {
      const input = filesBatchSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      await bootstrapFileSpace(fileSpaceObjectStore, store, resolved.grantContext, resolved.scope, await resolveStorageCredentials(ctx, resolved.grantContext));
      const results = [];
      let revision = 0;
      for (const operation of input.operations) {
        let result;
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await executeBatchOperation(ctx, resolved, operation);
            break;
          } catch (error) {
            if (error instanceof FileSpaceConflictError && attempt < 3) {
              continue;
            }
            throw error;
          }
        }
        revision = result.revision;
        results.push(result);
      }
      await notifyCommittedRevision(resolved.scope, revision, resolved.deviceID);
      return context.json({ revision, results });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
