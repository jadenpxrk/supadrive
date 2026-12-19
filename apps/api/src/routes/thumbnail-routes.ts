import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { publishThumbnailSchema, thumbnailQuerySchema, thumbnailObjectKey, validThumbnail } from "../contracts/thumbnails.js";
import { decryptEnvelope, encryptEnvelope, isEncryptedEnvelope } from "../services/envelope-crypto.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import { itemPaths, fileSpaceScope, resolveFileSpaceDek, resolveStorageCredentials } from "./app-helpers.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";

export function registerThumbnailRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const route = "/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/thumbnail";
  app.use(route, bodyLimit({ maxSize: 192 * 1024 }));
  app.on(["GET", "PUT"], route, async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const { path } = thumbnailQuerySchema.parse(context.req.query());
      const scope = fileSpaceScope(context, token, ctx.now(), ctx.config.storage, "read");
      const grant = await ctx.store.storageGrantContext(scope);
      const snapshot = await ctx.store.fileSpaceSnapshot(scope);
      const paths = itemPaths(snapshot.items);
      const file = snapshot.items.find((file) => file.kind === "file" && `/${paths.get(file.id)?.replace(/^\/+/, "")}` === `/${path.replace(/^\/+/, "")}`);
      if (!file?.objectKey) return context.notFound();
      const config = grant.appConfig;
      if (!config.bucket || !config.region || !config.objectPrefix) throw new Error("filespace object store is not configured");
      const credentials = resolveStorageCredentials(grant, ctx.masterKey);
      const thumbKey = thumbnailObjectKey(config.objectPrefix, file.id, file.objectKey);
      const target = {
        bucket: config.bucket, region: config.region, endpointURL: config.endpointURL,
        objectKey: thumbKey,
        ...(credentials ? { credentials } : {}),
      };
      const isManagedEncrypted = grant.fileSpace.encryptionMode === "managed_kms";
      if (context.req.method === "PUT") {
        await ctx.store.assertItemWrite({ ...scope, itemID: file.id });
        const input = publishThumbnailSchema.parse(await context.req.json());
        if (input.objectKey !== file.objectKey) return context.text("file content changed", 409);
        const data = Buffer.from(input.jpeg, "base64");
        if (!validThumbnail(data)) return context.text("invalid thumbnail", 400);
        let payload: Uint8Array = data;
        if (isManagedEncrypted) {
          const dek = await resolveFileSpaceDek(ctx.store, ctx.keyWrapper, scope);
          if (!dek) throw new Error("data encryption key is unavailable");
          payload = encryptEnvelope(dek, data, `${scope.fileSpaceID}:thumb:${thumbKey}`);
        }
        await ctx.fileSpaceObjectStore.putThumbnail({ ...target, body: payload });
        return context.json({ ok: true });
      }
      let data = await ctx.fileSpaceObjectStore.getThumbnail(target);
      if (data && isManagedEncrypted && isEncryptedEnvelope(data)) {
        const dek = await resolveFileSpaceDek(ctx.store, ctx.keyWrapper, scope);
        if (!dek) throw new Error("data encryption key is unavailable");
        data = decryptEnvelope(dek, Buffer.from(data), `${scope.fileSpaceID}:thumb:${thumbKey}`);
      }
      return context.json({ objectKey: file.objectKey, uploading: (file.uploadStatus ?? "complete") !== "complete", jpeg: data ? Buffer.from(data).toString("base64") : null });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
