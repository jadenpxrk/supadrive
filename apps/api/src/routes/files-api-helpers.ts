import type { Context } from "hono";

import type { FileSpaceItem } from "../contracts/files.js";
import { isAccessKeyToken } from "../services/access-key.js";
import { decryptEnvelope } from "../services/envelope-crypto.js";
import { accessTokenFromAuthorization, type StorageGrantContext } from "../store/account-store.js";
import { DEFAULT_BRANCH_ID, itemNameKey } from "../store/file-space-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { fileSpaceScope, resolveFileSpaceDek, resolveStorageCredentials } from "./app-helpers.js";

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

export function formatSpacePath(segments: string[]): string {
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

export function syntheticRootItem(target: FilesTarget): FileSpaceItem {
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

export function sanitizeContentType(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const clean = raw.split(";", 1)[0]?.trim();
  return clean && clean.length <= 255 ? clean : undefined;
}

export function withLinkCountFromMap(item: FileSpaceItem, linkCounts: Record<string, number>): FileSpaceItem {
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

export async function encryptedDekVersion(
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

export async function loadFileBytes(ctx: SupadriveRouteContext, target: FilesTarget, item: FileSpaceItem): Promise<Uint8Array> {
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
