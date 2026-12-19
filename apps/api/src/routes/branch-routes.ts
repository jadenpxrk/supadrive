import type { Context, Hono } from "hono";

import {
  branchConflictsQuerySchema,
  createBranchSchema,
  fileItemVersionsQuerySchema,
  fileVersionsQuerySchema,
  landBranchSchema,
  revertFileByItemSchema,
  revertFileByPathSchema,
} from "../contracts/branches.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";
import {
  resolveFilesTarget,
  resolvePathItem,
  type FilesTarget,
} from "./files-api-routes.js";

function resolveParamTarget(
  context: Context,
  ctx: SupadriveRouteContext,
  minAccess: "read" | "write",
  requestedBranch?: string,
): Promise<FilesTarget | Response> {
  return resolveFilesTarget(context, ctx, minAccess, requestedBranch, {
    teamID: context.req.param("teamID")!,
    workspaceID: context.req.param("workspaceID")!,
    fileSpaceID: context.req.param("fileSpaceID")!,
  });
}

function decodeBranchParam(context: Context): string {
  const raw = context.req.param("branchID")!;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function registerBranchRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, fileSpaceObjectStore, notifyCommittedRevision } = ctx;

  const handleCreateBranch = async (
    context: Context,
    resolve: (requestedBranch?: string) => Promise<FilesTarget | Response>,
  ): Promise<Response> => {
    try {
      const input = createBranchSchema.parse(await context.req.json());
      const resolved = await resolve(input.fromBranch);
      if (resolved instanceof Response) return resolved;
      if (resolved.grantContext.principalKind === "access_key" && resolved.grantContext.accessKeyBranchID) {
        throw new Error("forbidden");
      }
      await bootstrapFileSpace(
        fileSpaceObjectStore,
        store,
        resolved.grantContext,
        resolved.scope,
        await resolveStorageCredentials(ctx, resolved.grantContext),
      );
      const branch = await store.createBranch({
        ...resolved.scope,
        name: input.name,
        ...(input.fromBranch ? { fromBranchID: input.fromBranch } : {}),
      });
      return context.json(branch, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  };

  const handleListBranches = async (
    context: Context,
    resolve: () => Promise<FilesTarget | Response>,
  ): Promise<Response> => {
    try {
      const resolved = await resolve();
      if (resolved instanceof Response) return resolved;
      const branches = await store.listBranches(resolved.scope);
      return context.json({ branches });
    } catch (error) {
      return jsonError(context, error);
    }
  };

  const handleLandBranch = async (
    context: Context,
    resolve: (requestedBranch?: string) => Promise<FilesTarget | Response>,
  ): Promise<Response> => {
    try {
      const input = landBranchSchema.parse(await context.req.json().catch(() => ({})));
      const sourceBranchID = decodeBranchParam(context);
      const resolved = await resolve(input.targetBranch);
      if (resolved instanceof Response) return resolved;
      const result = await store.landBranch({
        ...resolved.scope,
        sourceBranchID,
        ...(input.targetBranch ? { targetBranchID: input.targetBranch } : {}),
        strategy: input.strategy,
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  };

  const handleBranchConflicts = async (
    context: Context,
    resolve: (requestedBranch?: string) => Promise<FilesTarget | Response>,
  ): Promise<Response> => {
    try {
      const body = context.req.method === "POST" ? await context.req.json().catch(() => ({})) as Record<string, unknown> : {};
      const input = branchConflictsQuerySchema.parse({ ...body, ...context.req.query() });
      const resolved = await resolve(input.targetBranch);
      if (resolved instanceof Response) return resolved;
      return context.json(await store.previewLandBranch({
        ...resolved.scope,
        sourceBranchID: decodeBranchParam(context),
        ...(input.targetBranch ? { targetBranchID: input.targetBranch } : {}),
      }));
    } catch (error) {
      return jsonError(context, error);
    }
  };

  const handleDeleteBranch = async (
    context: Context,
    resolve: (requestedBranch?: string) => Promise<FilesTarget | Response>,
  ): Promise<Response> => {
    try {
      const branchID = decodeBranchParam(context);
      const resolved = await resolve(branchID);
      if (resolved instanceof Response) return resolved;
      await store.deleteBranch({ ...resolved.scope, branchID });
      return context.json({ deleted: true, id: branchID });
    } catch (error) {
      return jsonError(context, error);
    }
  };

  app.post("/v1/branches", (context) =>
    handleCreateBranch(context, (fromBranch) => resolveFilesTarget(context, ctx, "write", fromBranch)),
  );
  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/branches", (context) =>
    handleCreateBranch(context, (fromBranch) => resolveParamTarget(context, ctx, "write", fromBranch)),
  );

  app.get("/v1/branches", (context) =>
    handleListBranches(context, () => resolveFilesTarget(context, ctx, "read")),
  );
  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/branches", (context) =>
    handleListBranches(context, () => resolveParamTarget(context, ctx, "read")),
  );

  app.post("/v1/branches/:branchID/land", (context) =>
    handleLandBranch(context, (targetBranch) => resolveFilesTarget(context, ctx, "write", targetBranch)),
  );
  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/branches/:branchID/land", (context) =>
    handleLandBranch(context, (targetBranch) => resolveParamTarget(context, ctx, "write", targetBranch)),
  );

  app.on(["GET", "POST"], "/v1/branches/:branchID/conflicts", (context) =>
    handleBranchConflicts(context, (targetBranch) => resolveFilesTarget(context, ctx, "read", targetBranch)),
  );
  app.on(["GET", "POST"], "/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/branches/:branchID/conflicts", (context) =>
    handleBranchConflicts(context, (targetBranch) => resolveParamTarget(context, ctx, "read", targetBranch)),
  );

  app.delete("/v1/branches/:branchID", (context) =>
    handleDeleteBranch(context, (branchID) => resolveFilesTarget(context, ctx, "write", branchID)),
  );
  app.delete("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/branches/:branchID", (context) =>
    handleDeleteBranch(context, (branchID) => resolveParamTarget(context, ctx, "write", branchID)),
  );

  app.get("/v1/files/versions", async (context) => {
    try {
      const query = fileVersionsQuerySchema.parse(context.req.query());
      const resolved = await resolveFilesTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      const { item } = await resolvePathItem(ctx, resolved, query.path);
      const versions = await store.listFileVersions({
        ...resolved.scope,
        branchID: resolved.branchID,
        itemID: item.id,
        limit: query.limit,
      });
      return context.json({ itemID: item.id, branchID: resolved.branchID, versions });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/versions", async (context) => {
    try {
      const query = fileItemVersionsQuerySchema.parse(context.req.query());
      const resolved = await resolveParamTarget(context, ctx, "read", query.branch);
      if (resolved instanceof Response) return resolved;
      const itemID = context.req.param("itemID")!;
      const versions = await store.listFileVersions({
        ...resolved.scope,
        branchID: resolved.branchID,
        itemID,
        limit: query.limit,
      });
      return context.json({ itemID, branchID: resolved.branchID, versions });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/files/revert", async (context) => {
    try {
      const input = revertFileByPathSchema.parse(await context.req.json());
      const resolved = await resolveFilesTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      const { item } = await resolvePathItem(ctx, resolved, input.path);
      const result = await store.revertFileVersion({
        ...resolved.scope,
        branchID: resolved.branchID,
        itemID: item.id,
        targetVersion: input.version,
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/revert", async (context) => {
    try {
      const input = revertFileByItemSchema.parse(await context.req.json());
      const resolved = await resolveParamTarget(context, ctx, "write", input.branch);
      if (resolved instanceof Response) return resolved;
      const itemID = context.req.param("itemID")!;
      const result = await store.revertFileVersion({
        ...resolved.scope,
        branchID: resolved.branchID,
        itemID,
        targetVersion: input.version,
      });
      await notifyCommittedRevision(resolved.scope, result.revision, resolved.deviceID);
      return context.json(result);
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
