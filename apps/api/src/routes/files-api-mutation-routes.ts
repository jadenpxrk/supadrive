import type { Hono } from "hono";

import {
  filesBatchSchema,
  filesDeleteQuerySchema,
  filesMkdirSchema,
  filesRenameSchema,
  filesSymlinkSchema,
} from "../contracts/files-api.js";
import { FileSpaceConflictError } from "../store/file-space-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";
import { resolveFilesTarget } from "./files-api-helpers.js";
import {
  executeBatchOperation,
  performDelete,
  performMkdir,
  performRename,
  performSymlink,
} from "./files-api-mutations.js";

export function registerFilesApiMutationRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, fileSpaceObjectStore, notifyCommittedRevision } = ctx;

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
