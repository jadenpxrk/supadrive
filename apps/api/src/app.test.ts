import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import { storageGrantMethod, type StorageGrantIssueInput, type StorageGrantIssuer } from "./storage/storage-grant-issuer.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";

const testConfig: ApiConfig = {
  nodeEnv: "test",
  port: 0,
  allowedLoginEmails: [],
  returnLoginCodes: true,
  sessionTTLSeconds: 60 * 60,
  allowLegacyStorageUploads: false,
  email: {
    provider: "console",
  },
  google: {},
  storage: {
    bucket: "supadrive-test",
    region: "us-east-1",
    prefix: "tenants",
  },
  fileProviderPush: {},
};

describe("Supadrive TypeScript API", () => {
  it("serves health checks", async () => {
    const app = createApp({ config: testConfig });

    const response = await app.request("/healthz");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("prevents API responses from being cached or embedded", async () => {
    const app = createApp({ config: testConfig });

    const response = await postJSON(app, "/v1/teams", {
      name: "Unauthorized Team",
      deviceID: "mac-supadrive",
    });

    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("rejects oversized API request bodies", async () => {
    const app = createApp({ config: testConfig });

    const response = await app.request("/v1/login/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${"a".repeat(1024 * 1024)}@example.com` }),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "request body too large" });
  });

  it("runs the account, workspace, and filespace flow", async () => {
    const emails: Array<{ email: string; code: string; expiresAt: string }> = [];
    const issuedGrants: StorageGrantIssueInput[] = [];
    const storageGrantIssuer: StorageGrantIssuer = {
      async issue(input) {
        issuedGrants.push(input);
        const headers: Record<string, string> = input.contentType ? { "Content-Type": input.contentType } : {};
        return {
          method: storageGrantMethod(input.operation),
          url: `https://storage.supadrive.test/${input.objectKey}`,
          headers,
          bucket: input.bucket,
          objectKey: input.objectKey,
          expiresAt: input.expiresAt,
        };
      },
    };
    const app = createApp({
      config: testConfig,
      emailSender: {
        async sendLoginCode(input) {
          emails.push(input);
        },
      },
      storageGrantIssuer,
    });

    const loginCodeResponse = await postJSON(app, "/v1/login/code", { email: "person@example.com" });
    expect(loginCodeResponse.status).toBe(200);
    const loginCode = await loginCodeResponse.json() as { devCode: string };
    expect(loginCode.devCode).toMatch(/^\d{6}$/);
    expect(emails).toEqual([{
      email: "person@example.com",
      code: loginCode.devCode,
      expiresAt: expect.any(String) as string,
    }]);

    const loginResponse = await postJSON(app, "/v1/login/verify", {
      email: "person@example.com",
      code: loginCode.devCode,
      deviceID: "mac-supadrive",
    });
    expect(loginResponse.status).toBe(200);
    const login = await loginResponse.json() as { sessionToken: string; teams: unknown[]; user: { id: string; email: string } };
    expect(login.sessionToken).toMatch(/^bw_/);
    expect(login.user.email).toBe("person@example.com");
    expect(login.teams).toEqual([]);

    const unauthorizedTeamResponse = await postJSON(app, "/v1/teams", {
      name: "Unauthorized Team",
      workspace: "Unauthorized Team",
      deviceID: "mac-supadrive",
    });
    expect(unauthorizedTeamResponse.status).toBe(401);

    const teamResponse = await postJSON(app, "/v1/teams", {
      name: "Design Team",
      workspace: "Design Team",
      deviceID: "mac-supadrive",
    }, login.sessionToken);
    expect(teamResponse.status).toBe(200);
    const createdTeam = await teamResponse.json() as {
      team: { id: string; name: string };
      workspace: { id: string; name: string };
      appConfig: { bucket: string; region: string; objectPrefix: string };
      sessionToken: string;
    };
    expect(createdTeam.team.name).toBe("Design Team");
    expect(createdTeam.appConfig.bucket).toBe("supadrive-test");
    expect(createdTeam.appConfig.objectPrefix).toContain(createdTeam.workspace.id);

    const fileSpaceResponse = await postJSON(
      app,
      `/v1/teams/${createdTeam.team.id}/workspaces/${createdTeam.workspace.id}/file-spaces`,
      {
        name: "Shared media",
        deviceID: "mac-supadrive",
      },
      createdTeam.sessionToken,
    );
    expect(fileSpaceResponse.status).toBe(200);
    const fileSpace = await fileSpaceResponse.json() as {
      fileSpace: { id: string; name: string };
      appConfig: { fileSpaceID: string; controlKey: string; priorityKey: string; objectPrefix: string };
    };
    expect(fileSpace.fileSpace.name).toBe("Shared media");
    expect(fileSpace.appConfig.fileSpaceID).toBe(fileSpace.fileSpace.id);
    expect(fileSpace.appConfig.controlKey).toContain(fileSpace.fileSpace.id);

    const duplicateFileSpaceResponse = await postJSON(
      app,
      `/v1/teams/${createdTeam.team.id}/workspaces/${createdTeam.workspace.id}/file-spaces`,
      {
        name: " shared MEDIA ",
        deviceID: "mac-supadrive",
      },
      createdTeam.sessionToken,
    );
    expect(duplicateFileSpaceResponse.status).toBe(200);
    await expect(duplicateFileSpaceResponse.json()).resolves.toMatchObject({
      fileSpace: { id: fileSpace.fileSpace.id, name: "Shared media" },
    });

    const grantResponse = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      operation: "upload",
      relativePath: "staging/mac-supadrive/clip.mov",
      contentType: "video/quicktime",
    }, createdTeam.sessionToken);
    expect(grantResponse.status).toBe(403);
    await expect(grantResponse.json()).resolves.toEqual({ error: "uploads require the filespace mutation API" });
    expect(issuedGrants).toHaveLength(0);

    const controlGrantResponse = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      target: "control",
      operation: "head",
    }, createdTeam.sessionToken);
    expect(controlGrantResponse.status).toBe(200);
    const controlGrant = await controlGrantResponse.json() as {
      method: string;
      url: string;
      headers: Record<string, string>;
      objectKey: string;
    };
    expect(controlGrant.method).toBe("HEAD");
    expect(controlGrant.url).toContain(
      `/v1/teams/${createdTeam.team.id}/workspaces/${createdTeam.workspace.id}/file-spaces/${fileSpace.fileSpace.id}/manifests/control`,
    );
    expect(controlGrant.headers).toEqual({ Authorization: `Bearer ${createdTeam.sessionToken}` });
    expect(controlGrant.objectKey).toBe(fileSpace.appConfig.controlKey);

    const controlUploadResponse = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      target: "control",
      operation: "upload",
      contentType: "application/vnd.supadrive.namespace+json",
    }, createdTeam.sessionToken);
    expect(controlUploadResponse.status).toBe(403);
    await expect(controlUploadResponse.json()).resolves.toEqual({ error: "uploads require the filespace mutation API" });

    const priorityGrantResponse = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      target: "priority",
      operation: "upload",
      contentType: "application/vnd.supadrive.priority+json",
    }, createdTeam.sessionToken);
    expect(priorityGrantResponse.status).toBe(403);
    expect(issuedGrants).toHaveLength(0);

    const missingGrantAuth = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      operation: "upload",
      relativePath: "clip.mov",
    });
    expect(missingGrantAuth.status).toBe(401);

    const invalidGrantPath = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      operation: "upload",
      relativePath: "../clip.mov",
    }, createdTeam.sessionToken);
    expect(invalidGrantPath.status).toBe(400);

    const missingObjectPath = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "mac-supadrive",
      operation: "upload",
    }, createdTeam.sessionToken);
    expect(missingObjectPath.status).toBe(400);

    const wrongDeviceGrant = await postJSON(app, "/v1/storage/grants", {
      teamID: createdTeam.team.id,
      workspaceID: createdTeam.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      deviceID: "other-device",
      operation: "upload",
      relativePath: "clip.mov",
    }, createdTeam.sessionToken);
    expect(wrongDeviceGrant.status).toBe(403);

    const stateResponse = await app.request(`/v1/teams/${createdTeam.team.id}`, {
      headers: { Authorization: `Bearer ${createdTeam.sessionToken}` },
    });
    expect(stateResponse.status).toBe(200);
    const state = await stateResponse.json() as { workspaces: unknown[]; fileSpaces: unknown[] };
    expect(state.workspaces).toHaveLength(1);
    expect(state.fileSpaces).toHaveLength(1);

    const restoreResponse = await postJSON(app, "/v1/session/restore", { deviceID: "mac-supadrive" }, createdTeam.sessionToken);
    expect(restoreResponse.status).toBe(200);
    const restored = await restoreResponse.json() as { user: { email: string }; teams: unknown[] };
    expect(restored.user.email).toBe("person@example.com");
    expect(restored.teams).toHaveLength(1);
  });

  it("creates a session from a verified Google account", async () => {
    const app = createApp({
      config: testConfig,
      googleAccountVerifier: {
        async verify(idToken) {
          expect(idToken).toBe("google-id-token");
          return { email: "person@example.com", name: "Person Example", subject: "google-user-id" };
        },
      },
    });

    const response = await postJSON(app, "/v1/login/google", {
      idToken: "google-id-token",
      deviceID: "mac-supadrive",
    });

    expect(response.status).toBe(200);
    const login = await response.json() as { sessionToken: string; user: { email: string; name?: string }; teams: unknown[] };
    expect(login.sessionToken).toMatch(/^bw_/);
    expect(login.user).toMatchObject({ email: "person@example.com", name: "Person Example" });
    expect(login.teams).toEqual([]);
  });

  it("restricts email and Google sign-in to configured accounts", async () => {
    const sentEmails: string[] = [];
    const app = createApp({
      config: { ...testConfig, allowedLoginEmails: ["person@example.com"] },
      emailSender: {
        async sendLoginCode(input) {
          sentEmails.push(input.email);
        },
      },
      googleAccountVerifier: {
        async verify() {
          return { email: "intruder@example.com", subject: "google-user-id" };
        },
      },
    });

    const emailResponse = await postJSON(app, "/v1/login/code", { email: "intruder@example.com" });
    expect(emailResponse.status).toBe(403);
    await expect(emailResponse.json()).resolves.toEqual({
      error: "sign-in is not available for this account",
    });
    expect(sentEmails).toEqual([]);

    const googleResponse = await postJSON(app, "/v1/login/google", {
      idToken: "google-id-token",
      deviceID: "mac-supadrive",
    });
    expect(googleResponse.status).toBe(403);
  });

  it("does not expose Google sign-in without Google config", async () => {
    const app = createApp({ config: testConfig });

    const response = await postJSON(app, "/v1/login/google", {
      idToken: "google-id-token",
      deviceID: "mac-supadrive",
    });

    expect(response.status).toBe(501);
  });

  it("revokes the current session or every session for the account", async () => {
    const store = new MemoryAccountStore();
    const user = await store.createUser({ email: "sessions@example.com" });
    const first = await store.createSession({
      userID: user.id, deviceID: "first-device", expiresAt: "2027-01-01T00:00:00.000Z",
    });
    const second = await store.createSession({
      userID: user.id, deviceID: "second-device", expiresAt: "2027-01-01T00:00:00.000Z",
    });
    const app = createApp({ config: testConfig, store, now: () => new Date("2026-01-01T00:00:00.000Z") });

    const revokeCurrent = await app.request("/v1/session", {
      method: "DELETE", headers: { Authorization: `Bearer ${first.token}` },
    });
    expect(revokeCurrent.status).toBe(200);
    await expect(store.restoreSession({
      token: first.token, deviceID: "first-device", now: new Date("2026-01-01T00:00:00.000Z"), storage: testConfig.storage,
    })).rejects.toThrow("session expired");

    const revokeAll = await app.request("/v1/sessions", {
      method: "DELETE", headers: { Authorization: `Bearer ${second.token}` },
    });
    expect(revokeAll.status).toBe(200);
    await expect(store.restoreSession({
      token: second.token, deviceID: "second-device", now: new Date("2026-01-01T00:00:00.000Z"), storage: testConfig.storage,
    })).rejects.toThrow("session expired");
  });

  it("limits repeated login-code delivery and returns retry guidance", async () => {
    const app = createApp({ config: testConfig });

    for (let index = 0; index < 5; index += 1) {
      const response = await postJSON(app, "/v1/login/code", { email: "person@example.com" });
      expect(response.status).toBe(200);
    }
    const limited = await postJSON(app, "/v1/login/code", { email: "person@example.com" });

    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("900");
    await expect(limited.json()).resolves.toEqual({ error: "too many requests" });
  });

  it("revokes every session on a chosen device, only for the authenticated user", async () => {
    const store = new MemoryAccountStore();
    const now = new Date("2026-01-01");
    const expiresAt = "2027-01-01T00:00:00.000Z";
    const user = await store.createUser({ email: "device-owner@example.com" });
    const other = await store.createUser({ email: "other-device-owner@example.com" });
    const current = await store.createSession({ userID: user.id, deviceID: "current-device", expiresAt });
    const target = await store.createSession({ userID: user.id, deviceID: "lost-device", expiresAt });
    const targetAgain = await store.createSession({ userID: user.id, deviceID: "lost-device", expiresAt });
    const unrelated = await store.createSession({ userID: other.id, deviceID: "lost-device", expiresAt });
    const app = createApp({ config: testConfig, store, now: () => now });
    const unauthorized = await app.request("/v1/sessions/lost-device", { method: "DELETE" });
    expect(unauthorized.status).toBe(401);
    const response = await app.request("/v1/sessions/lost-device", {
      method: "DELETE", headers: { Authorization: `Bearer ${current.token}` },
    });
    expect(response.status).toBe(200);
    for (const session of [target, targetAgain]) {
      await expect(store.restoreSession({ token: session.token, deviceID: "lost-device", now, storage: testConfig.storage }))
        .rejects.toThrow("session expired");
    }
    for (const session of [current, unrelated]) {
      await expect(store.restoreSession({ token: session.token, deviceID: session.deviceID, now, storage: testConfig.storage }))
        .resolves.toMatchObject({ sessionToken: session.token });
    }
  });

  it("trusts forwarded client addresses only from the local reverse proxy", async () => {
    const keys: string[] = [];
    const app = createApp({ config: testConfig, rateLimiter: {
      async consume(key) { keys.push(key); return { allowed: true, retryAfterSeconds: 0 }; },
    } });
    for (const remoteAddress of ["198.51.100.8", "127.0.0.1"]) {
      const response = await app.request("/v1/login/code", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.9", "x-real-ip": "192.0.2.1" },
        body: JSON.stringify({ email: "proxy@example.com" }),
      }, { incoming: { socket: { remoteAddress } } });
      expect(response.status).toBe(200);
    }
    expect(keys.some((key) => key.includes("198.51.100.8"))).toBe(true);
    expect(keys.some((key) => key.includes("203.0.113.9"))).toBe(true);
    expect(keys.some((key) => key.includes("192.0.2.1"))).toBe(false);
  });

  it("does not return unexpected internal errors to clients", async () => {
    const store = new MemoryAccountStore();
    store.createLoginCode = async () => {
      throw new Error("database host and constraint details");
    };
    const app = createApp({ config: testConfig, store });

    const response = await postJSON(app, "/v1/login/code", { email: "person@example.com" });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "request failed", effect: "Unknown" });
  });
});

async function postJSON(app: ReturnType<typeof createApp>, path: string, body: unknown, token?: string): Promise<Response> {
  return await app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}
