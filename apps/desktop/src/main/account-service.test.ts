import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountService, AccountServiceRequestError } from "./account-service";

const originalApiBaseURL = process.env.SUPADRIVE_API_BASE_URL;

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalApiBaseURL === undefined) {
    delete process.env.SUPADRIVE_API_BASE_URL;
  } else {
    process.env.SUPADRIVE_API_BASE_URL = originalApiBaseURL;
  }
});

describe("AccountService", () => {
  it("uses SUPADRIVE_API_BASE_URL instead of starting a local service", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const requestURL = String(url);
      requests.push(`${init?.method ?? "GET"} ${requestURL}`);
      if (requestURL === "https://api.supadrive.test/healthz") {
        return jsonResponse({ ok: true });
      }
      if (requestURL === "https://api.supadrive.test/v1/login/code") {
        const body = JSON.parse(String(init?.body)) as { email: string };
        return jsonResponse({
          email: body.email,
          expiresAt: "2026-06-11T00:00:00Z",
        });
      }
      return new Response("", { status: 404 });
    });
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test/";
    const service = new AccountService();

    await service.ensureStarted();
    const result = await service.requestLoginCode("person@example.com");

    expect(result.email).toBe("person@example.com");
    expect(requests).toEqual([
      "GET https://api.supadrive.test/healthz",
      "POST https://api.supadrive.test/v1/login/code",
    ]);
  });

  it("defaults to the local API on port 8080", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request) => {
      requests.push(String(url));
      if (String(url) === "http://127.0.0.1:8080/healthz") {
        return jsonResponse({ ok: true });
      }
      return new Response("", { status: 404 });
    });
    delete process.env.SUPADRIVE_API_BASE_URL;
    const service = new AccountService();

    await expect(service.ensureStarted()).resolves.toBeUndefined();
    expect(requests).toEqual(["http://127.0.0.1:8080/healthz"]);
  });

  it("reports an unavailable shared account service", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test";
    const service = new AccountService();

    await expect(service.ensureStarted()).rejects.toThrow(
      "Supadrive API is unavailable at https://api.supadrive.test/healthz: health check returned 503",
    );
  });

  it("bounds API calls with timeout signals", async () => {
    vi.stubGlobal("fetch", async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return jsonResponse({ email: "person@example.com", expiresAt: "2026-08-30T12:10:00.000Z" });
    });
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test";
    const service = new AccountService();

    await service.requestLoginCode("person@example.com");
  });

  it("preserves an authentication response status", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"error":"authentication failed"}', { status: 401 }));
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test";
    const service = new AccountService();

    await expect(service.restoreSession("expired", "mac-supadrive")).rejects.toMatchObject({
      name: "AccountServiceRequestError",
      status: 401,
    } satisfies Partial<AccountServiceRequestError>);
  });

  it("calls membership endpoints with the session token", async () => {
    const requests: Array<{ method: string; url: string; auth?: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const recorded: { method: string; url: string; auth?: string; body?: unknown } = {
        method: init?.method ?? "GET",
        url: String(url),
        auth: headers.get("Authorization") ?? undefined,
      };
      if (init?.body) {
        recorded.body = JSON.parse(String(init.body));
      }
      requests.push(recorded);
      if (String(url).endsWith("/members")) {
        return jsonResponse({ team: { id: "team-1" }, members: [], invites: [] });
      }
      if (String(url).includes("/invites/") && (init?.method ?? "GET") === "POST") {
        return jsonResponse({ team: { id: "team-1" }, workspace: { id: "workspace-1" } });
      }
      if (String(url).endsWith("/invites") && (init?.method ?? "GET") === "GET") {
        return jsonResponse({ invites: [] });
      }
      return jsonResponse({ id: "invite-1", email: "editor@example.com" });
    });
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test";
    const service = new AccountService();

    await service.teamDirectory("team-1", "token-1");
    await service.createInvite("team-1", "editor@example.com", "token-1", "read");
    await service.pendingInvites("token-1");
    await service.acceptInvite("invite-1", "token-1");
    await service.revokeInvite("team-1", "invite-1", "token-1");
    await service.updateMemberRole("team-1", "user-2", "owner", "token-1");
    await service.setFileSpaceGrant("team-1", "space-1", "user-2", "none", "token-1");
    await service.removeMember("team-1", "user-2", "token-1");
    await service.deleteFilespace("team-1", "workspace-1", "space-1", "token-1", {
      confirmationPhrase: "delete space",
      code: "123456",
    });

    expect(requests).toEqual([
      { method: "GET", url: "https://api.supadrive.test/v1/teams/team-1/members", auth: "Bearer token-1" },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/invites",
        auth: "Bearer token-1",
        body: { email: "editor@example.com", defaultAccess: "read" },
      },
      { method: "GET", url: "https://api.supadrive.test/v1/invites", auth: "Bearer token-1" },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/invites/invite-1/accept",
        auth: "Bearer token-1",
        body: {},
      },
      { method: "DELETE", url: "https://api.supadrive.test/v1/teams/team-1/invites/invite-1", auth: "Bearer token-1" },
      {
        method: "PATCH",
        url: "https://api.supadrive.test/v1/teams/team-1/members/user-2",
        auth: "Bearer token-1",
        body: { role: "owner" },
      },
      {
        method: "PUT",
        url: "https://api.supadrive.test/v1/teams/team-1/file-spaces/space-1/grants",
        auth: "Bearer token-1",
        body: { userID: "user-2", access: "none" },
      },
      { method: "DELETE", url: "https://api.supadrive.test/v1/teams/team-1/members/user-2", auth: "Bearer token-1" },
      {
        method: "DELETE",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1",
        auth: "Bearer token-1",
        body: { confirmationPhrase: "delete space", code: "123456" },
      },
    ]);
  });

  it("calls access key, branch, version, storage, and filespace option endpoints", async () => {
    const requests: Array<{ method: string; url: string; auth?: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const recorded: { method: string; url: string; auth?: string; body?: unknown } = {
        method: init?.method ?? "GET",
        url: String(url),
        auth: headers.get("Authorization") ?? undefined,
      };
      if (init?.body) {
        recorded.body = JSON.parse(String(init.body));
      }
      requests.push(recorded);
      return jsonResponse({ ok: true });
    });
    process.env.SUPADRIVE_API_BASE_URL = "https://api.supadrive.test";
    const service = new AccountService();

    await service.createFilespace("team-1", "ws-1", "Encrypted", "token-1", "dev-1", {
      caseSensitive: true,
      encryptionMode: "managed_kms",
      kmsKeyArn: "arn:aws:kms:us-east-1:123:key/abc",
    });
    await service.listAccessKeys("team-1", "ws-1", "sp-1", "token-1");
    await service.createAccessKey("team-1", "ws-1", "sp-1", {
      name: "ci",
      access: "write",
      branchID: "dev",
      expiresInSeconds: 3600,
    }, "token-1");
    await service.revokeAccessKey("team-1", "ws-1", "sp-1", "key-1", "token-1");
    await service.listBranches("team-1", "ws-1", "sp-1", "token-1");
    await service.createBranch("team-1", "ws-1", "sp-1", { name: "feat/a", fromBranch: "main" }, "token-1");
    await service.landBranch("team-1", "ws-1", "sp-1", "feat/a", { targetBranch: "main", strategy: "fail" }, "token-1");
    await service.deleteBranch("team-1", "ws-1", "sp-1", "feat/a", "token-1");
    await service.listFileVersions("team-1", "ws-1", "sp-1", "item-1", "token-1", { branch: "feat/a", limit: 25 });
    await service.revertFileVersion("team-1", "ws-1", "sp-1", "item-1", { version: 2, branch: "feat/a" }, "token-1");
    await service.rotateFileSpaceEncryptionKey("team-1", "ws-1", "sp-1", "token-1");
    await service.getTeamStorage("team-1", "token-1");
    await service.updateTeamStorage("team-1", {
      bucket: "custom-bucket",
      region: "us-west-2",
      endpointURL: "https://r2.example.com",
      prefix: "org",
      iamRoleArn: "arn:aws:iam::123:role/storage",
    }, "token-1");
    await service.resetTeamStorage("team-1", "token-1");

    expect(requests).toEqual([
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces",
        auth: "Bearer token-1",
        body: {
          name: "Encrypted",
          deviceID: "dev-1",
          caseSensitive: true,
          encryptionMode: "managed_kms",
          kmsKeyArn: "arn:aws:kms:us-east-1:123:key/abc",
        },
      },
      { method: "GET", url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/keys", auth: "Bearer token-1" },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/keys",
        auth: "Bearer token-1",
        body: { name: "ci", access: "write", branchID: "dev", expiresInSeconds: 3600 },
      },
      { method: "DELETE", url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/keys/key-1", auth: "Bearer token-1" },
      { method: "GET", url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/branches", auth: "Bearer token-1" },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/branches",
        auth: "Bearer token-1",
        body: { name: "feat/a", fromBranch: "main" },
      },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/branches/feat%2Fa/land",
        auth: "Bearer token-1",
        body: { targetBranch: "main", strategy: "fail" },
      },
      { method: "DELETE", url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/branches/feat%2Fa", auth: "Bearer token-1" },
      { method: "GET", url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/items/item-1/versions?branch=feat%2Fa&limit=25", auth: "Bearer token-1" },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/items/item-1/revert",
        auth: "Bearer token-1",
        body: { version: 2, branch: "feat/a" },
      },
      {
        method: "POST",
        url: "https://api.supadrive.test/v1/teams/team-1/workspaces/ws-1/file-spaces/sp-1/encryption/rotate",
        auth: "Bearer token-1",
        body: {},
      },
      { method: "GET", url: "https://api.supadrive.test/v1/teams/team-1/storage", auth: "Bearer token-1" },
      {
        method: "PUT",
        url: "https://api.supadrive.test/v1/teams/team-1/storage",
        auth: "Bearer token-1",
        body: {
          bucket: "custom-bucket",
          region: "us-west-2",
          endpointURL: "https://r2.example.com",
          prefix: "org",
          iamRoleArn: "arn:aws:iam::123:role/storage",
        },
      },
      { method: "DELETE", url: "https://api.supadrive.test/v1/teams/team-1/storage", auth: "Bearer token-1" },
    ]);
  });
});

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
