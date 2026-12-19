import type { Context, Hono } from "hono";

import {
  e2eeDeviceListQuerySchema,
  e2eeDeviceRequestSchema,
  e2eeGrantSchema,
  e2eeInitSchema,
  e2eeRotateSigningSchema,
} from "../contracts/e2ee.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";
import { resolveFilesTarget, type FilesTarget } from "./files-api-routes.js";

type E2eeHandler = (context: Context, target: FilesTarget, isOwner: boolean) => Promise<Response>;

export function registerE2eeRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { store, now } = ctx;

  const route = (method: "GET" | "POST" | "DELETE", suffix: string, handler: E2eeHandler, ownerOnly: boolean) => {
    const run = async (context: Context, scoped: boolean) => {
      try {
        const resolved = await resolveFilesTarget(context, ctx, "read", undefined, scoped
          ? {
            teamID: context.req.param("teamID")!,
            workspaceID: context.req.param("workspaceID")!,
            fileSpaceID: context.req.param("fileSpaceID")!,
          }
          : undefined);
        if (resolved instanceof Response) return resolved;
        if (resolved.grantContext.fileSpace.encryptionMode !== "client_e2ee") {
          return context.json({ error: "drive is not client_e2ee", code: "not_client_e2ee", effect: "None" }, 400);
        }
        const isOwner = resolved.grantContext.principalKind === "session"
          && await store.memberRole({ teamID: resolved.scope.teamID, userID: resolved.grantContext.user.id }) === "owner";
        if (ownerOnly && !isOwner) {
          throw new Error("forbidden: team owner required");
        }
        return await handler(context, resolved, isOwner);
      } catch (error) {
        return jsonError(context, error);
      }
    };
    app.on(method, `/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/e2ee/${suffix}`, (context) => run(context, true));
    app.on(method, `/v1/files/e2ee/${suffix}`, (context) => run(context, false));
  };

  route("POST", "init", async (context, target) => {
    const input = e2eeInitSchema.parse(await context.req.json());
    const current = await store.e2eeOwnerState(target.scope.fileSpaceID);
    if (current.ownerFingerprint !== null && current.ownerFingerprint !== input.ownerFingerprint) {
      throw new Error("e2ee owner already exists");
    }
    return context.json(await store.setE2eeOwner({ fileSpaceID: target.scope.fileSpaceID, ...input }));
  }, true);

  route("GET", "owner", async (context, target) =>
    context.json(await store.e2eeOwnerState(target.scope.fileSpaceID)), false);

  route("POST", "requests", async (context, target) => {
    const input = e2eeDeviceRequestSchema.parse(await context.req.json());
    const request = await store.upsertE2eeDeviceRequest({
      fileSpaceID: target.scope.fileSpaceID,
      deviceFingerprint: input.deviceFingerprint,
      publicKeyBase64: input.publicKeyBase64,
      access: input.access ?? "read",
      requestedBy: target.grantContext.user.id,
      now: now(),
    });
    return context.json({ request }, 201);
  }, false);

  route("GET", "requests", async (context, target) => {
    const query = e2eeDeviceListQuerySchema.parse(context.req.query());
    return context.json({
      devices: await store.e2eeDevices({ fileSpaceID: target.scope.fileSpaceID, ...(query.status ? { status: query.status } : {}) }),
    });
  }, true);

  route("POST", "grants", async (context, target) => {
    const input = e2eeGrantSchema.parse(await context.req.json());
    const device = await store.updateE2eeDevice({
      fileSpaceID: target.scope.fileSpaceID,
      deviceFingerprint: input.deviceFingerprint,
      status: "granted",
      wrappedDriveKey: input.wrappedDriveKey,
      access: input.access,
      grantedBy: target.grantContext.user.id,
      now: now(),
    });
    if (!device) throw new Error("device request not found");
    return context.json({ device });
  }, true);

  route("GET", "grants/:fingerprint", async (context, target, isOwner) => {
    const device = await store.e2eeDevice({ fileSpaceID: target.scope.fileSpaceID, deviceFingerprint: context.req.param("fingerprint")! });
    if (!device || device.status === "revoked" || (!isOwner && device.requestedBy !== target.grantContext.user.id)) {
      throw new Error("device grant not found");
    }
    return context.json({ device });
  }, false);

  route("DELETE", "grants/:fingerprint", async (context, target) => {
    const device = await store.updateE2eeDevice({
      fileSpaceID: target.scope.fileSpaceID,
      deviceFingerprint: context.req.param("fingerprint")!,
      status: "revoked",
      wrappedDriveKey: null,
      now: now(),
    });
    if (!device) throw new Error("device grant not found");
    return context.json({ device });
  }, true);

  route("GET", "log", async (context, target) => {
    const devices = await store.e2eeDevices({ fileSpaceID: target.scope.fileSpaceID });
    return context.json({ devices: devices.map(({ wrappedDriveKey: _wrappedDriveKey, ...rest }) => rest) });
  }, true);

  route("POST", "rotate-signing", async (context, target) => {
    const input = e2eeRotateSigningSchema.parse(await context.req.json());
    const current = await store.e2eeOwnerState(target.scope.fileSpaceID);
    if (current.ownerFingerprint === null) {
      return context.json({ error: "e2ee owner is not initialized", code: "e2ee_not_initialized", effect: "None" }, 409);
    }
    const state = await store.rotateE2eeSigning({
      fileSpaceID: target.scope.fileSpaceID,
      signingPublicKey: input.signingPublicKey,
      rewrappedGrants: input.rewrappedGrants ?? [],
      now: now(),
    });
    return context.json({ fileSpaceID: state.fileSpaceID, signingPublicKey: state.signingPublicKey, signingGeneration: state.signingGeneration });
  }, true);
}
