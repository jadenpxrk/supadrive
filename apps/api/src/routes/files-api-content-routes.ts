import { randomUUID } from "node:crypto";
import type { Hono } from "hono";

import {
  filesContentGetQuerySchema,
  filesContentPutQuerySchema,
  filesLinkSchema,
  filesStatQuerySchema,
  filesStatsSchema,
  filesSyncSchema,
  filesTreeQuerySchema,
} from "../contracts/files-api.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, mutationFingerprint, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";
import {
  formatSpacePath,
  loadFileBytes,
  parseByteRange,
  parseSpacePath,
  resolveFilesTarget,
  resolvePathItem,
  sanitizeContentType,
  syntheticRootItem,
  withLinkCountFromMap,
} from "./files-api-helpers.js";
import { commitInlineFile } from "./files-api-mutations.js";

export function registerFilesApiContentRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, storageGrantIssuer, fileSpaceObjectStore, now, notifyCommittedRevision } = ctx;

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
}
