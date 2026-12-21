import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import {
  acquireFileLockSchema,
  filesEncryptionKeyQuerySchema,
  listFileLocksQuerySchema,
  releaseFileLockSchema,
} from "../contracts/files-api.js";
import { fileSpaceEventsQuerySchema } from "../contracts/files.js";
import { isKeyRevokedEvent } from "../services/file-space-events.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { bootstrapFileSpace, resolveStorageCredentials } from "./app-helpers.js";
import { jsonError } from "./errors.js";
import { resolveFilesTarget, resolvePathItem, type FilesTarget } from "./files-api-helpers.js";

export function registerFilesApiSecurityRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, fileSpaceObjectStore, now } = ctx;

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
}
