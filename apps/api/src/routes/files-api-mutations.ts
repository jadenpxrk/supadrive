import { createHash, randomUUID } from "node:crypto";

import type { FilesBatchOperation } from "../contracts/files-api.js";
import type { FileSpaceItem } from "../contracts/files.js";
import { encryptEnvelope } from "../services/envelope-crypto.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { mutationFingerprint, resolveFileSpaceDek, resolveStorageCredentials } from "./app-helpers.js";
import {
  encryptedDekVersion,
  parseSpacePath,
  resolvePathItem,
  syntheticRootItem,
  type FilesTarget,
} from "./files-api-helpers.js";

export async function ensureFolders(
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

export async function upsertFileItem(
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

export async function commitInlineFile(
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

export async function commitSlabRef(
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

export async function performMkdir(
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

export async function performSymlink(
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

export async function performRename(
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

export async function performDelete(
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

export async function performChmod(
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

export async function executeBatchOperation(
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
