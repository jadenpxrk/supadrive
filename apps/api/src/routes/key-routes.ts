import type { Hono } from "hono";

import {
  createAccessKeySchema,
  createScopedAccessKeySchema,
  listAccessKeysQuerySchema,
  type AccessKeySummary,
} from "../contracts/access-keys.js";
import { isAccessKeyToken } from "../services/access-key.js";
import {
  accessTokenFromAuthorization,
  sessionTokenFromAuthorization,
  type ResolvedAccessKey,
} from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";

type KeyCaller =
  | { kind: "session"; token: string; userID: string }
  | { kind: "access_key"; token: string; key: ResolvedAccessKey };

function descendantKeyIDs(rootID: string, keys: AccessKeySummary[]): string[] {
  const children = new Map<string, string[]>();
  for (const key of keys) {
    if (!key.parentKeyID) continue;
    children.set(key.parentKeyID, [...(children.get(key.parentKeyID) ?? []), key.id]);
  }
  const descendants: string[] = [];
  const pending = [rootID];
  while (pending.length > 0) {
    for (const child of children.get(pending.pop()!) ?? []) {
      if (descendants.includes(child)) continue;
      descendants.push(child);
      pending.push(child);
    }
  }
  return descendants;
}

export async function revokeAccessKeyTree(ctx: SupadriveRouteContext, key: AccessKeySummary): Promise<string[]> {
  const currentTime = ctx.now();
  await ctx.store.revokeAccessKeyIDs({ keyIDs: [key.id], now: currentTime });
  const revokedIDs = [key.id];
  let workspaceKeys: AccessKeySummary[];
  for (;;) {
    workspaceKeys = await ctx.store.listAccessKeyRecords({ teamID: key.teamID, workspaceID: key.workspaceID });
    const pending = descendantKeyIDs(key.id, workspaceKeys).filter((keyID) =>
      !revokedIDs.includes(keyID) && !workspaceKeys.find((candidate) => candidate.id === keyID)?.revokedAt);
    if (pending.length === 0) break;
    await ctx.store.revokeAccessKeyIDs({ keyIDs: pending, now: currentTime });
    revokedIDs.push(...pending);
  }
  const revoked = workspaceKeys.filter((candidate) => revokedIDs.includes(candidate.id));
  const fileSpaceIDs = new Set(revoked.flatMap((candidate) => candidate.fileSpaceID ? [candidate.fileSpaceID] : []));
  if (revoked.some((candidate) => candidate.fileSpaceID === null)) {
    for (const fileSpace of await ctx.store.workspaceFileSpaces(key.workspaceID)) fileSpaceIDs.add(fileSpace.id);
  }
  for (const fileSpaceID of fileSpaceIDs) {
    ctx.fileSpaceEvents.publish({ type: "key_revoked", fileSpaceID, keyIDs: revokedIDs, emittedAt: currentTime.toISOString() });
  }
  return revokedIDs;
}

export function registerKeyRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { config, store, now } = ctx;

  const authenticate = async (header: string | undefined): Promise<KeyCaller | null> => {
    const token = accessTokenFromAuthorization(header);
    if (!token) return null;
    if (isAccessKeyToken(token)) {
      return { kind: "access_key", token, key: await store.resolveAccessKey({ token, now: now(), storage: config.storage }) };
    }
    return { kind: "session", token, userID: await store.sessionUserID({ token, now: now() }) };
  };

  app.post("/v1/keys", async (context) => {
    try {
      const caller = await authenticate(context.req.header("authorization"));
      if (!caller) return context.text("missing session token", 401);
      const input = createScopedAccessKeySchema.parse(await context.req.json());
      const currentTime = now();
      const requestedExpiresAt = input.expiresInSeconds === undefined
        ? null
        : new Date(currentTime.getTime() + input.expiresInSeconds * 1_000).toISOString();
      const isAdmin = input.access === "admin";
      const access = input.access === "read" ? "read" : "write";
      if (caller.kind === "access_key") {
        const parent = caller.key;
        if (!parent.isAdmin) throw new Error("forbidden: only admin keys can issue keys");
        const fileSpaceID = input.fileSpaceID ?? parent.fileSpaceID;
        const branchID = input.branchID ?? parent.branchID;
        const expiresAt = requestedExpiresAt ?? parent.expiresAt;
        if (
          (input.teamID !== undefined && input.teamID !== parent.teamID)
          || (input.workspaceID !== undefined && input.workspaceID !== parent.workspaceID)
          || (input.ownerType !== undefined && input.ownerType !== parent.ownerType)
          || (parent.fileSpaceID !== null && fileSpaceID !== parent.fileSpaceID)
          || (parent.branchID !== null && branchID !== parent.branchID)
          || (parent.expiresAt !== null && (expiresAt === null || Date.parse(expiresAt) > Date.parse(parent.expiresAt)))
        ) {
          throw new Error("forbidden: child key cannot widen parent scope");
        }
        if (fileSpaceID === null && !isAdmin) {
          return context.json({ error: "workspace-wide keys require admin access", code: "invalid_key_scope", effect: "None" }, 400);
        }
        if (fileSpaceID !== null && !(await store.workspaceFileSpaces(parent.workspaceID)).some((fileSpace) => fileSpace.id === fileSpaceID)) {
          throw new Error("filespace not found");
        }
        const created = await store.insertAccessKey({
          teamID: parent.teamID,
          workspaceID: parent.workspaceID,
          fileSpaceID,
          branchID,
          name: input.name,
          access,
          isAdmin,
          ownerType: parent.ownerType,
          parentKeyID: parent.id,
          createdBy: parent.createdBy,
          expiresAt,
          now: currentTime,
        });
        return context.json(created, 201);
      }
      if (!input.teamID || !input.workspaceID) {
        return context.json({ error: "teamID and workspaceID are required", code: "missing_scope", effect: "None" }, 400);
      }
      const workspace = await store.workspaceByIDRecord(input.workspaceID);
      const role = await store.memberRole({ teamID: input.teamID, userID: caller.userID });
      if (!role) throw new Error("team not found");
      if (!workspace || workspace.teamID !== input.teamID) throw new Error("workspace not found");
      const ownerType = input.ownerType ?? "user";
      if (ownerType === "workspace" && role !== "owner") throw new Error("forbidden: workspace keys require the team owner");
      if (input.fileSpaceID === undefined) {
        if (!isAdmin) {
          return context.json({ error: "workspace-wide keys require admin access", code: "invalid_key_scope", effect: "None" }, 400);
        }
        if (role !== "owner") throw new Error("forbidden: workspace-wide keys require the team owner");
      } else {
        await store.storageGrantContext({
          teamID: input.teamID,
          workspaceID: input.workspaceID,
          fileSpaceID: input.fileSpaceID,
          token: caller.token,
          now: currentTime,
          storage: config.storage,
          minAccess: "write",
        });
      }
      const created = await store.insertAccessKey({
        teamID: input.teamID,
        workspaceID: input.workspaceID,
        fileSpaceID: input.fileSpaceID ?? null,
        branchID: input.branchID ?? null,
        name: input.name,
        access,
        isAdmin,
        ownerType,
        parentKeyID: null,
        createdBy: caller.userID,
        expiresAt: requestedExpiresAt,
        now: currentTime,
      });
      return context.json(created, 201);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/keys", async (context) => {
    try {
      const caller = await authenticate(context.req.header("authorization"));
      if (!caller) return context.text("missing session token", 401);
      const query = listAccessKeysQuerySchema.parse(context.req.query());
      if (caller.kind === "access_key") {
        if (!caller.key.isAdmin) throw new Error("forbidden: only admin keys can list keys");
        const currentTime = now().getTime();
        const workspaceKeys = await store.listAccessKeyRecords({ teamID: caller.key.teamID, workspaceID: caller.key.workspaceID });
        const descendants = new Set(descendantKeyIDs(caller.key.id, workspaceKeys));
        return context.json({
          keys: workspaceKeys.filter((key) =>
            descendants.has(key.id)
            && key.revokedAt === null
            && (key.expiresAt === null || Date.parse(key.expiresAt) > currentTime)),
        });
      }
      if (!query.teamID) {
        return context.json({ keys: await store.listAccessKeyRecords({ createdBy: caller.userID, ...(query.workspaceID ? { workspaceID: query.workspaceID } : {}) }) });
      }
      const role = await store.memberRole({ teamID: query.teamID, userID: caller.userID });
      if (!role) throw new Error("team not found");
      return context.json({
        keys: await store.listAccessKeyRecords({
          teamID: query.teamID,
          ...(query.workspaceID ? { workspaceID: query.workspaceID } : {}),
          ...(role === "owner" ? {} : { createdBy: caller.userID }),
        }),
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/keys/:keyID", async (context) => {
    try {
      const caller = await authenticate(context.req.header("authorization"));
      if (!caller) return context.text("missing session token", 401);
      const key = await store.accessKeyByID(context.req.param("keyID"));
      if (!key) throw new Error("access key not found");
      if (caller.kind === "access_key") {
        if (caller.key.teamID !== key.teamID || caller.key.workspaceID !== key.workspaceID) throw new Error("access key not found");
        const workspaceKeys = await store.listAccessKeyRecords({ teamID: key.teamID, workspaceID: key.workspaceID });
        if (!caller.key.isAdmin || !descendantKeyIDs(caller.key.id, workspaceKeys).includes(key.id)) {
          throw new Error("forbidden: key is not a descendant of the caller");
        }
      } else {
        const role = await store.memberRole({ teamID: key.teamID, userID: caller.userID });
        if (!role && key.createdBy !== caller.userID) throw new Error("access key not found");
        if (role !== "owner" && key.createdBy !== caller.userID) throw new Error("forbidden");
      }
      const revokedIDs = await revokeAccessKeyTree(ctx, key);
      return context.json({ revoked: true, id: key.id, revokedIDs });
    } catch (error) {
      return jsonError(context, error);
    }
  });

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
      const key = await store.accessKeyByID(keyID);
      if (key) await revokeAccessKeyTree(ctx, key);
      return context.json({ revoked: true, id: keyID });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/keys/me", async (context) => {
    try {
      const token = accessTokenFromAuthorization(context.req.header("authorization"));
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
        access: resolved.isAdmin ? "admin" : resolved.access,
        ownerType: resolved.ownerType,
        parentKeyID: resolved.parentKeyID,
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
