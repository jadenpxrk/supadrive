import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { fileSpaceDeletionDelayDays } from "./contracts/account.js";
import { runMigrations } from "./db/migrations.js";
import { PostgresDatabase } from "./db/postgres.js";
import { FakeFileSpaceObjectStore, testConfig } from "./files-test-helpers.js";
import { storageGrantMethod } from "./storage/storage-grant-issuer.js";
import type { AccountStore } from "./store/account-store.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";
import { PostgresAccountStore } from "./store/postgres-account-store.js";

function createTestDatabase(): PostgresDatabase {
  const memory = newDb({ noAstCoverageCheck: true });
  const trimImpl = (value: string | null) => (value ?? "").trim();
  memory.public.registerFunction({ name: "trim", args: [DataType.text], returns: DataType.text, implementation: trimImpl });
  memory.public.registerFunction({ name: "btrim", args: [DataType.text], returns: DataType.text, implementation: trimImpl });
  memory.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    implementation: () => 1,
  });
  const adapter = memory.adapters.createPg();
  return new PostgresDatabase(new adapter.Pool());
}

type Key = { id: string; secret: string; access: string; fileSpaceID: string | null; parentKeyID: string | null; ownerType: string };

async function createHarness(kind: "memory" | "postgres") {
  const currentTime = new Date("2026-08-13T12:00:00.000Z");
  let db: PostgresDatabase | undefined;
  let store: AccountStore;
  if (kind === "postgres") {
    db = createTestDatabase();
    await runMigrations(db);
    store = new PostgresAccountStore(db);
  } else {
    store = new MemoryAccountStore();
  }
  const objectStore = new FakeFileSpaceObjectStore(null);
  const owner = await store.createUser({ email: "owner@example.com" });
  const ownerSession = await store.createSession({ userID: owner.id, deviceID: "mac-owner", expiresAt: "2027-01-01T00:00:00.000Z" });
  const team = await store.createTeam({
    ownerUserID: owner.id,
    name: "Acme",
    workspaceName: "Primary",
    deviceID: "mac-owner",
    sessionExpiresAt: "2027-01-01T00:00:00.000Z",
    storage: testConfig.storage,
  });
  const createSpace = async (name: string, encryptionMode: "none" | "client_e2ee" = "none") => (await store.createFileSpace({
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    name,
    deviceID: "mac-owner",
    token: ownerSession.token,
    now: currentTime,
    storage: testConfig.storage,
    encryptionMode,
  })).fileSpace.id;
  const spaceAID = await createSpace("Space A");
  const spaceBID = await createSpace("Space B");
  const member = await store.createUser({ email: "member@example.com" });
  const memberSession = await store.createSession({ userID: member.id, deviceID: "mac-member", expiresAt: "2027-01-01T00:00:00.000Z" });
  const invite = await store.createInvite({ teamID: team.team.id, email: member.email, defaultAccess: "write", token: ownerSession.token, now: currentTime });
  await store.acceptInvite({ inviteID: invite.id, token: memberSession.token, now: currentTime, storage: testConfig.storage });
  const app = createApp({
    config: testConfig,
    store,
    fileSpaceObjectStore: objectStore,
    storageGrantIssuer: {
      async issue(input) {
        return {
          method: storageGrantMethod(input.operation),
          url: `https://storage.supadrive.test/${input.objectKey}`,
          headers: {},
          bucket: input.bucket,
          objectKey: input.objectKey,
          expiresAt: input.expiresAt,
        };
      },
    },
    now: () => currentTime,
  });
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const json = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => await app.request(path, {
    method,
    headers: { ...headers, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    app,
    store,
    now: currentTime,
    createSpace,
    ownerToken: ownerSession.token,
    memberToken: memberSession.token,
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    spaceAID,
    spaceBID,
    bearer,
    json,
    driveHeaders: (token: string, fileSpaceID: string) => ({
      ...bearer(token),
      "X-Space-Workspace-Id": team.workspace.id,
      "X-Space-Drive-Id": fileSpaceID,
    }),
    async close() {
      await db?.close();
    },
  };
}

function basic(key: Key): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`${key.id}:${key.secret}`).toString("base64")}` };
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes(needle)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  return text;
}

describe.each(["memory", "postgres"] as const)("Files, keys, and MCP parity (%s store)", (kind) => {
  it("issues attenuated child keys, cascades revocation, and emits key_revoked over SSE", async () => {
    const h = await createHarness(kind);
    try {
      const adminRes = await h.json("POST", "/v1/keys", h.bearer(h.ownerToken), {
        teamID: h.teamID, workspaceID: h.workspaceID, name: "workspace-admin", access: "admin", ownerType: "workspace",
      });
      expect(adminRes.status).toBe(201);
      const admin = await adminRes.json() as Key;
      expect(admin).toMatchObject({ access: "admin", fileSpaceID: null, parentKeyID: null, ownerType: "workspace" });

      const memberWorkspaceKey = await h.json("POST", "/v1/keys", h.bearer(h.memberToken), {
        teamID: h.teamID, workspaceID: h.workspaceID, name: "nope", access: "admin",
      });
      expect(memberWorkspaceKey.status).toBe(403);

      const driveAdminRes = await h.json("POST", "/v1/keys", basic(admin), { fileSpaceID: h.spaceAID, name: "drive-admin", access: "admin", expiresInSeconds: 3_600 });
      expect(driveAdminRes.status).toBe(201);
      const driveAdmin = await driveAdminRes.json() as Key & { expiresAt: string };
      expect(driveAdmin).toMatchObject({ fileSpaceID: h.spaceAID, parentKeyID: admin.id, ownerType: "workspace", access: "admin" });

      const widened = await h.json("POST", "/v1/keys", basic(driveAdmin), { fileSpaceID: h.spaceBID, name: "wider", access: "read" });
      expect(widened.status).toBe(403);
      const longer = await h.json("POST", "/v1/keys", basic(driveAdmin), { name: "longer", access: "read", expiresInSeconds: 7_200 });
      expect(longer.status).toBe(403);

      const childRes = await h.json("POST", "/v1/keys", basic(driveAdmin), { name: "reader", access: "read" });
      expect(childRes.status).toBe(201);
      const child = await childRes.json() as Key & { expiresAt: string };
      expect(child).toMatchObject({ fileSpaceID: h.spaceAID, parentKeyID: driveAdmin.id, expiresAt: driveAdmin.expiresAt });

      const nonAdmin = await h.json("POST", "/v1/keys", h.bearer(child.secret), { name: "x", access: "read" });
      expect(nonAdmin.status).toBe(403);

      const listRes = await h.app.request("/v1/keys", { headers: basic(admin) });
      expect(listRes.status).toBe(200);
      const listed = await listRes.json() as { keys: Key[] };
      expect(listed.keys.map((key) => key.id).sort()).toEqual([driveAdmin.id, child.id].sort());
      expect(listed.keys.every((key) => !("secret" in key))).toBe(true);

      const writeB = await h.app.request("/v1/files/content?path=/b.txt", {
        method: "PUT",
        headers: { ...basic(admin), "X-Space-Drive-Id": h.spaceBID, "Content-Type": "text/plain" },
        body: "from workspace admin",
      });
      expect(writeB.status).toBe(201);
      const noDrive = await h.app.request("/v1/files/stat?path=/b.txt", { headers: basic(admin) });
      expect(noDrive.status).toBe(400);
      await expect(noDrive.json()).resolves.toMatchObject({ effect: "None" });

      const events = await h.app.request("/v1/files/events?after=0", { headers: h.bearer(child.secret) });
      expect(events.status).toBe(200);
      const reader = events.body!.getReader();

      const revokeRes = await h.app.request(`/v1/keys/${driveAdmin.id}`, { method: "DELETE", headers: basic(admin) });
      expect(revokeRes.status).toBe(200);
      const revoked = await revokeRes.json() as { revoked: boolean; id: string; revokedIDs: string[] };
      expect(revoked.revoked).toBe(true);
      expect(revoked.revokedIDs.sort()).toEqual([driveAdmin.id, child.id].sort());

      const frames = await readUntil(reader, "key_revoked");
      expect(frames).toContain("event: key_revoked");
      expect(frames).toContain(child.id);
      await expect(reader.read()).resolves.toMatchObject({ done: true });

      const afterRevoke = await h.app.request("/v1/files/stat?path=/", { headers: h.bearer(child.secret) });
      expect(afterRevoke.status).toBe(401);
      const listAfter = await (await h.app.request("/v1/keys", { headers: basic(admin) })).json() as { keys: Key[] };
      expect(listAfter.keys).toEqual([]);

      const ownerList = await h.app.request(`/v1/keys?teamID=${h.teamID}`, { headers: h.bearer(h.ownerToken) });
      expect((await ownerList.json() as { keys: Key[] }).keys).toHaveLength(3);
      const memberRevoke = await h.app.request(`/v1/keys/${admin.id}`, { method: "DELETE", headers: h.bearer(h.memberToken) });
      expect(memberRevoke.status).toBe(403);
    } finally {
      await h.close();
    }
  });

  it("serves byte ranges, patches offsets, batches stats, links files, and previews conflicts", async () => {
    const h = await createHarness(kind);
    try {
      const headers = h.driveHeaders(h.ownerToken, h.spaceAID);
      const put = (path: string, body: string, query = "") => h.app.request(`/v1/files/content?path=${path}${query}`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "text/plain" },
        body,
      });
      const get = (path: string, range?: string) => h.app.request(`/v1/files/content?path=${path}`, {
        headers: { ...headers, ...(range ? { Range: range } : {}) },
      });
      expect((await put("/hello.txt", "hello world")).status).toBe(201);

      const head = await get("/hello.txt", "bytes=0-4");
      expect(head.status).toBe(206);
      expect(head.headers.get("content-range")).toBe("bytes 0-4/11");
      expect(head.headers.get("accept-ranges")).toBe("bytes");
      await expect(head.text()).resolves.toBe("hello");
      await expect((await get("/hello.txt", "bytes=-5")).text()).resolves.toBe("world");
      const outside = await get("/hello.txt", "bytes=20-");
      expect(outside.status).toBe(416);
      expect(outside.headers.get("content-range")).toBe("bytes */11");

      const collision = await put("/hello.txt", "other", "&overwrite=false");
      expect(collision.status).toBe(409);
      await expect(collision.json()).resolves.toEqual({ error: "resource already exists", code: "filename_collision", effect: "None" });
      expect((await put("/hello.txt", "WORLD!", "&offset=6")).status).toBe(200);
      await expect((await get("/hello.txt", "bytes=0-")).text()).resolves.toBe("hello WORLD!");
      expect((await put("/missing.txt", "x", "&offset=2")).status).toBe(404);

      const stats = await h.json("POST", "/v1/files/stats", headers, { paths: ["/hello.txt", "/missing.txt", "/"] });
      expect(stats.status).toBe(200);
      const statsBody = await stats.json() as { results: Array<{ path: string; status: number; item?: { name: string } }> };
      expect(statsBody.results.map((result) => [result.path, result.status])).toEqual([["/hello.txt", 200], ["/missing.txt", 404], ["/", 200]]);
      const tooMany = await h.json("POST", "/v1/files/stats", headers, { paths: Array.from({ length: 65 }, (_, index) => `/f${index}`) });
      expect(tooMany.status).toBe(400);

      const sync = await h.json("POST", "/v1/files/sync", headers, {});
      expect(sync.status).toBe(200);
      await expect(sync.json()).resolves.toMatchObject({ synced: true, branchID: "main" });

      const link = await h.json("POST", "/v1/files/link", headers, { targetPath: "/hello.txt", linkPath: "/alias.txt" });
      expect(link.status).toBe(201);
      const linked = await link.json() as { item: { inodeID: string; nlink: number } };
      expect(linked.item.nlink).toBe(2);
      const statTarget = await (await h.app.request("/v1/files/stat?path=/hello.txt", { headers })).json() as { item: { inodeID: string; nlink: number } };
      expect(statTarget.item).toMatchObject({ inodeID: linked.item.inodeID, nlink: 2 });
      expect((await h.json("POST", "/v1/files/link", headers, { targetPath: "/hello.txt", linkPath: "/alias.txt" })).status).toBe(409);
      expect((await h.json("POST", "/v1/files/link", headers, { targetPath: "/hello.txt", linkPath: "/nope/alias.txt" })).status).toBe(404);
      await h.json("POST", "/v1/files/mkdir", headers, { path: "/dir" });
      expect((await h.json("POST", "/v1/files/link", headers, { targetPath: "/dir", linkPath: "/dir-link" })).status).toBe(409);

      expect((await put("/hello.txt", "changed")).status).toBe(200);
      await expect((await get("/alias.txt", "bytes=0-")).text()).resolves.toBe("changed");
      expect((await h.app.request("/v1/files?path=/hello.txt", { method: "DELETE", headers })).status).toBe(200);
      await expect((await get("/alias.txt", "bytes=0-")).text()).resolves.toBe("changed");
      const aliasStat = await (await h.app.request("/v1/files/stat?path=/alias.txt", { headers })).json() as { item: { nlink: number } };
      expect(aliasStat.item.nlink).toBe(1);

      expect((await h.json("POST", "/v1/branches", headers, { name: "feature" })).status).toBe(201);
      expect((await h.app.request("/v1/files/content?path=/alias.txt&branch=feature", {
        method: "PUT", headers: { ...headers, "Content-Type": "text/plain" }, body: "feature edit",
      })).status).toBe(200);
      const clean = await h.app.request("/v1/branches/feature/conflicts", { headers });
      expect(clean.status).toBe(200);
      await expect(clean.json()).resolves.toMatchObject({ sourceBranchID: "feature", targetBranchID: "main", canLand: true, conflicts: [], updateCount: 1 });
      expect((await put("/alias.txt", "main edit")).status).toBe(200);
      const conflicted = await h.app.request("/v1/branches/feature/conflicts", { headers });
      const conflictBody = await conflicted.json() as { canLand: boolean; conflicts: unknown[] };
      expect(conflictBody.canLand).toBe(false);
      expect(conflictBody.conflicts).toHaveLength(1);
      await expect((await get("/alias.txt", "bytes=0-")).text()).resolves.toBe("main edit");

      const regions = await h.app.request("/v1/regions");
      await expect(regions.json()).resolves.toMatchObject({
        multiZoneRegions: expect.arrayContaining(["us-east-1", "eu-west-1"]),
        highPerformanceRegions: expect.arrayContaining(["us-east-1"]),
      });
      const spacesPath = `/v1/teams/${h.teamID}/workspaces/${h.workspaceID}/file-spaces`;
      const badRegion = await h.json("POST", spacesPath, h.bearer(h.ownerToken), { name: "Fast", deviceID: "mac-owner", storageClass: "high-performance", region: "eu-west-1" });
      expect(badRegion.status).toBe(400);
      const fast = await h.json("POST", spacesPath, h.bearer(h.ownerToken), { name: "Fast", deviceID: "mac-owner", storageClass: "high-performance", region: "us-west-2" });
      expect(fast.status).toBe(200);
      await expect(fast.json()).resolves.toMatchObject({ fileSpace: { storageClass: "high-performance", region: "us-west-2" } });
    } finally {
      await h.close();
    }
  });

  it("serves MCP tools over Streamable HTTP with key scoping", async () => {
    const h = await createHarness(kind);
    try {
      const admin = await (await h.json("POST", "/v1/keys", h.bearer(h.ownerToken), {
        teamID: h.teamID, workspaceID: h.workspaceID, name: "mcp-admin", access: "admin",
      })).json() as Key;
      const reader = await (await h.json("POST", "/v1/keys", basic(admin), { fileSpaceID: h.spaceAID, name: "mcp-reader", access: "read" })).json() as Key;
      let id = 0;
      const rpc = (auth: Record<string, string>, method: string, params?: unknown) =>
        h.json("POST", "/mcp", auth, { jsonrpc: "2.0", id: ++id, method, ...(params === undefined ? {} : { params }) });
      const call = async (auth: Record<string, string>, name: string, args: Record<string, unknown>) => {
        const response = await rpc(auth, "tools/call", { name, arguments: args });
        const body = await response.json() as { result: { content: Array<{ text: string }>; isError?: boolean } };
        return { status: response.status, isError: Boolean(body.result?.isError), data: body.result ? JSON.parse(body.result.content[0]!.text) : body };
      };

      expect((await h.json("POST", "/mcp", {}, { jsonrpc: "2.0", id: 1, method: "initialize" })).status).toBe(401);
      const init = await rpc(basic(admin), "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      await expect(init.json()).resolves.toMatchObject({ result: { protocolVersion: "2025-03-26", serverInfo: { name: "supadrive-mcp" } } });
      expect((await h.json("POST", "/mcp", basic(admin), { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
      expect((await h.app.request("/mcp", { headers: basic(admin) })).status).toBe(405);
      const listed = await (await rpc(basic(admin), "tools/list")).json() as { result: { tools: Array<{ name: string }> } };
      expect(listed.result.tools.map((tool) => tool.name).sort()).toEqual([
        "batch", "branch_conflicts", "create_drive", "delete_drive", "fork_branch", "land_branch", "list_drives", "list_entries",
        "mkdir", "read_file", "remove", "rename", "stat", "stat_many", "sync", "write_file",
      ]);

      const drives = await call(basic(admin), "list_drives", {});
      expect(drives.data.drives.map((drive: { id: string }) => drive.id).sort()).toEqual([h.spaceAID, h.spaceBID].sort());
      const write = await call(basic(admin), "write_file", { driveId: h.spaceAID, path: "/notes/a.txt", content: "hello mcp", mkdirs: true });
      expect(write.isError).toBe(false);
      const read = await call(h.bearer(reader.secret), "read_file", { path: "/notes/a.txt", range: { start: 6, end: 8 } });
      expect(read.data).toMatchObject({ content: "mcp", totalSize: 9, start: 6, end: 8 });
      const big = Buffer.alloc(300 * 1024, 97).toString("base64");
      expect((await call(basic(admin), "write_file", { driveId: h.spaceAID, path: "/big.bin", content: big, encoding: "base64" })).isError).toBe(false);
      const tooBig = await call(basic(admin), "read_file", { driveId: h.spaceAID, path: "/big.bin" });
      expect(tooBig.isError).toBe(true);
      const tooLarge = await call(basic(admin), "write_file", { driveId: h.spaceAID, path: "/huge.bin", content: Buffer.alloc(1024 * 1024 + 1).toString("base64"), encoding: "base64" });
      expect(tooLarge.isError).toBe(true);
      const many = await call(h.bearer(reader.secret), "stat_many", { paths: ["/notes/a.txt", "/nope"] });
      expect(many.data.results.map((result: { status: number }) => result.status)).toEqual([200, 404]);
      const entries = await call(h.bearer(reader.secret), "list_entries", { path: "/notes" });
      expect(entries.data.items.map((item: { name: string }) => item.name)).toEqual(["a.txt"]);

      const denied = await rpc(h.bearer(reader.secret), "tools/call", { name: "write_file", arguments: { path: "/x.txt", content: "x" } });
      expect(denied.status).toBe(403);
      const otherDrive = await rpc(h.bearer(reader.secret), "tools/call", { name: "stat", arguments: { driveId: h.spaceBID, path: "/" } });
      expect(otherDrive.status).toBe(403);

      expect((await call(basic(admin), "fork_branch", { driveId: h.spaceAID, name: "agent" })).isError).toBe(false);
      expect((await call(basic(admin), "write_file", { driveId: h.spaceAID, branch: "agent", path: "/notes/a.txt", content: "branch edit" })).isError).toBe(false);
      const preview = await call(basic(admin), "branch_conflicts", { driveId: h.spaceAID, branchID: "agent" });
      expect(preview.data).toMatchObject({ canLand: true, updateCount: 1 });
      expect((await call(basic(admin), "land_branch", { driveId: h.spaceAID, branchName: "agent" })).data).toMatchObject({ landed: true });
      expect((await call(basic(admin), "read_file", { driveId: h.spaceAID, path: "/notes/a.txt" })).data.content).toBe("branch edit");
      expect((await call(basic(admin), "sync", { driveId: h.spaceAID })).data.synced).toBe(true);
      expect((await call(basic(admin), "write_file", { driveId: h.spaceAID, path: "/notes/b.txt", content: "b" })).isError).toBe(false);
      expect((await call(basic(admin), "rename", { driveId: h.spaceAID, fromPath: "/notes/b.txt", toPath: "/notes/a.txt" })).isError).toBe(true);
      expect((await call(basic(admin), "rename", { driveId: h.spaceAID, fromPath: "/notes/b.txt", toPath: "/notes/a.txt", overwrite: true })).isError).toBe(false);
      expect((await call(basic(admin), "branch_conflicts", { driveId: h.spaceAID })).isError).toBe(true);

      const created = await call(basic(admin), "create_drive", { name: "Agent Drive" });
      expect(created.isError).toBe(false);
      const createdID = created.data.fileSpace.id as string;
      expect((await call(basic(admin), "write_file", { driveId: createdID, path: "/kept.txt", content: "kept" })).isError).toBe(false);
      expect((await rpc(h.bearer(reader.secret), "tools/call", { name: "delete_drive", arguments: { driveId: createdID, confirmationPhrase: "delete space" } })).status).toBe(403);
      const deleted = await call(basic(admin), "delete_drive", { driveId: createdID, confirmationPhrase: "delete space" });
      expect(deleted.data).toEqual({
        deleted: true,
        id: createdID,
        scheduledPurgeAt: new Date(h.now.getTime() + fileSpaceDeletionDelayDays * 24 * 60 * 60 * 1000).toISOString(),
      });
      expect((await call(basic(admin), "list_drives", {})).data.drives.map((drive: { id: string }) => drive.id)).not.toContain(createdID);
      expect((await call(basic(admin), "read_file", { driveId: createdID, path: "/kept.txt" })).isError).toBe(true);
      expect((await rpc(h.bearer(reader.secret), "tools/call", { name: "create_drive", arguments: { name: "Nope" } })).status).toBe(403);
    } finally {
      await h.close();
    }
  });

  it("exchanges multi-device E2EE grants with owner enforcement and signing rotation", async () => {
    const h = await createHarness(kind);
    try {
      const vaultID = await h.createSpace("Vault", "client_e2ee");
      const base = `/v1/teams/${h.teamID}/workspaces/${h.workspaceID}/file-spaces/${vaultID}/e2ee`;
      const owner = h.bearer(h.ownerToken);
      const member = h.bearer(h.memberToken);

      expect((await h.json("POST", `${base}/init`, member, { ownerFingerprint: "owner-fp", signingPublicKey: "sign-1" })).status).toBe(403);
      const plain = `/v1/teams/${h.teamID}/workspaces/${h.workspaceID}/file-spaces/${h.spaceAID}/e2ee/init`;
      expect((await h.json("POST", plain, owner, { ownerFingerprint: "owner-fp", signingPublicKey: "sign-1" })).status).toBe(400);
      const init = await h.json("POST", `${base}/init`, owner, { ownerFingerprint: "owner-fp", signingPublicKey: "sign-1" });
      await expect(init.json()).resolves.toEqual({ fileSpaceID: vaultID, ownerFingerprint: "owner-fp", signingPublicKey: "sign-1", signingGeneration: 1 });
      await expect((await h.app.request(`${base}/owner`, { headers: member })).json()).resolves.toMatchObject({ ownerFingerprint: "owner-fp" });

      const request = await h.json("POST", "/v1/files/e2ee/requests", h.driveHeaders(h.memberToken, vaultID), {
        deviceFingerprint: "laptop-fp", publicKeyBase64: "cHVibGlj", access: "write",
      });
      expect(request.status).toBe(201);
      await expect(request.json()).resolves.toMatchObject({ request: { status: "pending", deviceFingerprint: "laptop-fp" } });
      expect((await h.app.request(`${base}/requests`, { headers: member })).status).toBe(403);
      const pending = await (await h.app.request(`${base}/requests?status=pending`, { headers: owner })).json() as { devices: unknown[] };
      expect(pending.devices).toHaveLength(1);

      expect((await h.app.request(`${base}/grants/laptop-fp`, { headers: member })).status).toBe(200);
      const grant = await h.json("POST", `${base}/grants`, owner, { deviceFingerprint: "laptop-fp", wrappedDriveKey: "wrapped-1", access: "write" });
      await expect(grant.json()).resolves.toMatchObject({ device: { status: "granted", wrappedDriveKey: "wrapped-1", signingGeneration: 1 } });
      await expect((await h.app.request(`${base}/grants/laptop-fp`, { headers: member })).json())
        .resolves.toMatchObject({ device: { wrappedDriveKey: "wrapped-1" } });

      const log = await (await h.app.request(`${base}/log`, { headers: owner })).json() as { devices: Array<Record<string, unknown>> };
      expect(log.devices).toHaveLength(1);
      expect(log.devices[0]).not.toHaveProperty("wrappedDriveKey");

      const rotated = await h.json("POST", `${base}/rotate-signing`, owner, {
        signingPublicKey: "sign-2", rewrappedGrants: [{ deviceFingerprint: "laptop-fp", wrappedDriveKey: "wrapped-2" }],
      });
      await expect(rotated.json()).resolves.toEqual({ fileSpaceID: vaultID, signingPublicKey: "sign-2", signingGeneration: 2 });
      await expect((await h.app.request(`${base}/grants/laptop-fp`, { headers: member })).json())
        .resolves.toMatchObject({ device: { wrappedDriveKey: "wrapped-2", signingGeneration: 2 } });

      expect((await h.app.request(`${base}/grants/laptop-fp`, { method: "DELETE", headers: member })).status).toBe(403);
      const revoked = await h.app.request(`${base}/grants/laptop-fp`, { method: "DELETE", headers: owner });
      await expect(revoked.json()).resolves.toMatchObject({ device: { status: "revoked", wrappedDriveKey: null } });
      expect((await h.app.request(`${base}/grants/laptop-fp`, { headers: member })).status).toBe(404);
    } finally {
      await h.close();
    }
  });
});
