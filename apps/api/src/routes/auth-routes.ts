import type { Hono } from "hono";

import {
  googleLoginSchema,
  idSchema,
  requestLoginCodeSchema,
  restoreSessionSchema,
  verifyLoginCodeSchema,
} from "../contracts/account.js";
import { storageGrantRequestSchema } from "../contracts/storage.js";
import { storageGrantMethod } from "../storage/storage-grant-issuer.js";
import { jsonError } from "./errors.js";
import { createLoginCode, loginCodeExpiry, sessionExpiry } from "../services/session.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import {
  authorizedObjectIdentity,
  bootstrapFileSpace,
  clientAddress,
  loginAllowed,
  loginNotAllowed,
  rateLimit,
  resolveStorageCredentials,
  storageGrantObjectKey,
} from "./app-helpers.js";

export function registerAuthRoutes(app: Hono, ctx: SupadriveRouteContext): void {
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
  app.get("/healthz", (context) => context.json({ ok: true }));

  app.get("/readyz", async (context) => {
    try {
      await readiness?.check();
      return context.json({ ok: true, dependencies: { database: readiness ? "ok" : "not_configured" } });
    } catch {
      return context.json({ ok: false, dependencies: { database: "unavailable" } }, 503);
    }
  });

  app.post("/v1/login/code", async (context) => {
    try {
      const address = clientAddress(context);
      const addressLimited = await rateLimit(context, rateLimiter, `login-code:address:${address}`, loginCodeAddressLimit);
      if (addressLimited) {
        return addressLimited;
      }
      const input = requestLoginCodeSchema.parse(await context.req.json());
      const emailLimited = await rateLimit(context, rateLimiter, `login-code:email:${input.email}`, loginCodeEmailLimit);
      if (emailLimited) {
        return emailLimited;
      }
      if (!loginAllowed(config, input.email)) {
        return loginNotAllowed(context);
      }
      const code = createLoginCode();
      const expiresAt = loginCodeExpiry(now());
      await store.createLoginCode({ email: input.email, code, expiresAt });
      await emailSender.sendLoginCode({ email: input.email, code, expiresAt });
      return context.json({
        email: input.email,
        expiresAt,
        ...(config.returnLoginCodes ? { devCode: code } : {}),
      });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/storage/grants", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const input = storageGrantRequestSchema.parse(await context.req.json());
      if (input.operation === "upload" && !config.allowLegacyStorageUploads) {
        return context.json({ error: "uploads require the filespace mutation API" }, 403);
      }
      const grantContext = await store.storageGrantContext({
        teamID: input.teamID,
        workspaceID: input.workspaceID,
        fileSpaceID: input.fileSpaceID,
        token,
        now: now(),
        storage: config.storage,
        minAccess: input.operation === "upload" ? "write" : "read",
      });
      if (grantContext.principalKind !== "access_key" && (!input.deviceID || grantContext.appConfig.deviceID !== input.deviceID)) {
        return context.text("device not authorized", 403);
      }
      if (!grantContext.appConfig.bucket || !grantContext.appConfig.region || !grantContext.appConfig.objectPrefix) {
        return context.text("storage grant issuer is not configured", 501);
      }
      const expiresInSeconds = input.operation === "upload"
        ? Math.min(input.expiresInSeconds, 60)
        : input.expiresInSeconds;
      const expiresAt = new Date(now().getTime() + expiresInSeconds * 1000).toISOString();
      const objectKey = storageGrantObjectKey(grantContext.appConfig, input);
      const routeToManifest = (input.target === "control" && input.operation !== "upload")
        || (input.target !== "object" && !grantContext.fullSpaceAccess);
      if (routeToManifest) {
        if (input.operation === "upload") return context.text("forbidden", 403);
        const path = `/v1/teams/${encodeURIComponent(input.teamID)}/workspaces/${encodeURIComponent(input.workspaceID)}/file-spaces/${encodeURIComponent(input.fileSpaceID)}/manifests/${input.target}`;
        return context.json({
          method: storageGrantMethod(input.operation),
          url: new URL(path, context.req.url).toString(),
          headers: { Authorization: `Bearer ${token}` },
          bucket: grantContext.appConfig.bucket,
          objectKey,
          expiresAt,
        });
      }
      let identity: { versionID?: string; etag?: string } = {};
      const credentials = resolveStorageCredentials(grantContext, ctx.masterKey);
      if (input.target === "object" && input.operation !== "upload") {
        const scope = {
          teamID: input.teamID, workspaceID: input.workspaceID, fileSpaceID: input.fileSpaceID,
          token, now: now(), storage: config.storage, minAccess: "read" as const,
        };
        identity = await authorizedObjectIdentity(fileSpaceObjectStore, store, grantContext, scope, objectKey, credentials);
      }
      const grant = await storageGrantIssuer.issue({
        operation: input.operation,
        bucket: grantContext.appConfig.bucket,
        region: grantContext.appConfig.region,
        endpointURL: grantContext.appConfig.endpointURL,
        objectKey,
        versionID: identity.versionID,
        etag: identity.etag,
        contentType: input.contentType,
        expiresAt,
        ...(credentials ? { credentials } : {}),
      });
      if (input.operation === "upload") {
        context.header("Deprecation", "true");
        context.header("Warning", '299 Supadrive "Legacy storage uploads are deprecated"');
      }
      return context.json(grant);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/login/verify", async (context) => {
    try {
      const address = clientAddress(context);
      const addressLimited = await rateLimit(context, rateLimiter, `login-verify:address:${address}`, loginVerifyAddressLimit);
      if (addressLimited) {
        return addressLimited;
      }
      const input = verifyLoginCodeSchema.parse(await context.req.json());
      const emailLimited = await rateLimit(context, rateLimiter, `login-verify:email:${input.email}`, loginVerifyEmailLimit);
      if (emailLimited) {
        return emailLimited;
      }
      if (!loginAllowed(config, input.email)) {
        return loginNotAllowed(context);
      }
      const user = await store.consumeLoginCode({ email: input.email, code: input.code, now: now() });
      const session = await store.createSession({
        userID: user.id,
        deviceID: input.deviceID,
        expiresAt: sessionExpiry(now(), config.sessionTTLSeconds),
      });
      const restored = await store.restoreSession({ token: session.token, deviceID: input.deviceID, now: now(), storage: config.storage });
      return context.json(restored);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/login/google", async (context) => {
    try {
      const limited = await rateLimit(context, rateLimiter, `google-login:address:${clientAddress(context)}`, loginVerifyAddressLimit);
      if (limited) {
        return limited;
      }
      if (!googleAccountVerifier) {
        return context.text("Google sign-in is not configured", 501);
      }
      const input = googleLoginSchema.parse(await context.req.json());
      const googleAccount = await googleAccountVerifier.verify(input.idToken);
      if (!loginAllowed(config, googleAccount.email)) {
        return loginNotAllowed(context);
      }
      const user = await store.createUser({ email: googleAccount.email, name: googleAccount.name });
      const session = await store.createSession({
        userID: user.id,
        deviceID: input.deviceID,
        expiresAt: sessionExpiry(now(), config.sessionTTLSeconds),
      });
      const restored = await store.restoreSession({ token: session.token, deviceID: input.deviceID, now: now(), storage: config.storage });
      return context.json(restored);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.post("/v1/session/restore", async (context) => {
    try {
      const input = restoreSessionSchema.parse(await context.req.json());
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const restored = await store.restoreSession({ token, deviceID: input.deviceID, now: now(), storage: config.storage });
      return context.json(restored);
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/session", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      await store.revokeSession({ token, now: now() });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/sessions", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      await store.revokeAllSessions({ token, now: now() });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/sessions/:deviceID", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      const deviceID = idSchema.parse(context.req.param("deviceID"));
      await store.revokeDeviceSessions({ token, deviceID, now: now() });
      return context.json({ ok: true });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
