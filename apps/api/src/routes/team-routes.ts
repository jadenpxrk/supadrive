import type { Hono } from "hono";

import {
  createFileSpaceSchema,
  createTeamInviteSchema,
  createTeamSchema,
  setFileSpaceGrantSchema,
  updateMemberRoleSchema,
} from "../contracts/account.js";
import { jsonError } from "./errors.js";
import { sessionExpiry } from "../services/session.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { fileSpaceScope } from "./app-helpers.js";

export function registerTeamRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const {
    config,
    store,
    emailSender,
    googleAccountVerifier,
    storageGrantIssuer,
    fileSpaceObjectStore,
    readiness,
    now,
    rateLimiter,
    fileSpaceEvents,
    fileProviderPushSender,
    notifyCommittedRevision,
    loginCodeAddressLimit,
    loginCodeEmailLimit,
    loginVerifyAddressLimit,
    loginVerifyEmailLimit,
  } = ctx;
  app.post("/v1/teams", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.json({ error: "missing session token" }, 401);
      }
      const input = createTeamSchema.parse(await context.req.json());
      const session = await store.restoreSession({
        token,
        deviceID: input.deviceID,
        now: now(),
        storage: config.storage,
      });
      const created = await store.createTeam({
        ownerUserID: session.user.id,
        name: input.name,
        workspaceName: input.workspace ?? input.name,
        deviceID: input.deviceID,
        sessionExpiresAt: sessionExpiry(now(), config.sessionTTLSeconds),
        storage: config.storage,
      });
      return context.json(created);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const state = await store.teamState({
        teamID: context.req.param("teamID"),
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json(state);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID/members", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const directory = await store.teamDirectory({
        teamID: context.req.param("teamID"),
        token,
        now: now(),
      });
      return context.json(directory);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/teams/:teamID/invites", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = createTeamInviteSchema.parse(await context.req.json());
      const invite = await store.createInvite({
        teamID: context.req.param("teamID"),
        email: input.email,
        defaultAccess: input.defaultAccess ?? "write",
        token,
        now: now(),
      });
      const directory = await store.teamDirectory({ teamID: invite.teamID, token, now: now() });
      const inviter = directory.members.find((member) => member.userID === invite.invitedByUserID);
      await emailSender.sendWorkspaceInvite?.({
        email: invite.email,
        teamName: invite.teamName,
        invitedByEmail: inviter?.email ?? directory.members.find((member) => member.role === "owner")?.email ?? "a teammate",
      });
      return context.json(invite);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/teams/:teamID/invites/:inviteID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      await store.revokeInvite({
        teamID: context.req.param("teamID"),
        inviteID: context.req.param("inviteID"),
        token,
        now: now(),
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/invites", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const invites = await store.pendingInvites({ token, now: now() });
      return context.json({ invites });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/invites/:inviteID/accept", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const accepted = await store.acceptInvite({
        inviteID: context.req.param("inviteID"),
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json(accepted);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/teams/:teamID/members/:userID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      await store.removeMember({
        teamID: context.req.param("teamID"),
        userID: context.req.param("userID"),
        token,
        now: now(),
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.patch("/v1/teams/:teamID/members/:userID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = updateMemberRoleSchema.parse(await context.req.json());
      await store.updateMemberRole({
        teamID: context.req.param("teamID"),
        userID: context.req.param("userID"),
        role: input.role,
        token,
        now: now(),
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.put("/v1/teams/:teamID/file-spaces/:fileSpaceID/grants", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = setFileSpaceGrantSchema.parse(await context.req.json());
      await store.setFileSpaceGrant({
        teamID: context.req.param("teamID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        userID: input.userID,
        access: input.access,
        token,
        now: now(),
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.put("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/grants", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = setFileSpaceGrantSchema.parse(await context.req.json());
      await store.setFileSpaceItemGrant({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        itemID: context.req.param("itemID"),
        userID: input.userID,
        access: input.access,
        token,
        now: now(),
      });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.get("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/items/:itemID/grants", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const grants = await store.fileSpaceItemGrants({
        teamID: context.req.param("teamID"),
        workspaceID: context.req.param("workspaceID"),
        fileSpaceID: context.req.param("fileSpaceID"),
        itemID: context.req.param("itemID"),
        token,
        now: now(),
      });
      return context.json({ grants });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
