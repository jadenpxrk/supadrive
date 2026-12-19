import type { Hono } from "hono";

import { createAccessKeySchema } from "../contracts/access-keys.js";
import { isAccessKeyToken } from "../services/access-key.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";

export function registerKeyRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { config, store, now } = ctx;

  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/keys", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = createAccessKeySchema.parse(await context.req.json());
      const currentTime = now();
      const expiresAt = input.expiresInSeconds === undefined
        ? null
        : new Date(currentTime.getTime() + input.expiresInSeconds * 1_000).toISOString();
      const created = await store.createAccessKey({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        name: input.name,
        access: input.access,
        ...(input.branchID ? { branchID: input.branchID } : {}),
        expiresAt,
        token,
        now: currentTime,
      });
      return context.json(created, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/keys", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const keys = await store.listAccessKeys({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        token,
        now: now(),
      });
      return context.json({ keys });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/keys/:keyID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const keyID = context.req.param("keyID");
      await store.revokeAccessKey({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        keyID,
        token,
        now: now(),
      });
      return context.json({ revoked: true, id: keyID });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/keys/me", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing access key", 401);
      }
      if (!isAccessKeyToken(token)) {
        return context.json({ error: "authentication failed" }, 401);
      }
      const resolved = await store.resolveAccessKey({
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json({
        id: resolved.id,
        name: resolved.name,
        teamID: resolved.teamID,
        workspaceID: resolved.workspaceID,
        fileSpaceID: resolved.fileSpaceID,
        branchID: resolved.branchID,
        access: resolved.access,
        expiresAt: resolved.expiresAt,
        caseSensitive: resolved.caseSensitive,
        storage: {
          bucket: resolved.storage.bucket,
          region: resolved.storage.region,
          ...(resolved.storage.endpointURL ? { endpointURL: resolved.storage.endpointURL } : {}),
          objectPrefix: resolved.storage.objectPrefix,
        },
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
