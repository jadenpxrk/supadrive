import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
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
  memory.public.registerFunction({
    name: "trim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "btrim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    implementation: () => 1,
  });
  const adapter = memory.adapters.createPg();
  return new PostgresDatabase(new adapter.Pool());
}

async function createHarness(kind: "memory" | "postgres", initialTime = "2026-08-13T12:00:00.000Z") {
  let currentTime = new Date(initialTime);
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
  const ownerSession = await store.createSession({
    userID: owner.id,
    deviceID: "mac-owner",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  const team = await store.createTeam({
    ownerUserID: owner.id,
    name: "Acme",
    workspaceName: "Primary",
    deviceID: "mac-owner",
    sessionExpiresAt: "2027-01-01T00:00:00.000Z",
    storage: testConfig.storage,
  });
  const spaceA = await store.createFileSpace({
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    name: "Space A",
    deviceID: "mac-owner",
    token: ownerSession.token,
    now: currentTime,
    storage: testConfig.storage,
  });
  const spaceB = await store.createFileSpace({
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    name: "Space B",
    deviceID: "mac-owner",
    token: ownerSession.token,
    now: currentTime,
    storage: testConfig.storage,
  });
  const app = createApp({
    config: testConfig,
    store,
    fileSpaceObjectStore: objectStore,
    storageGrantIssuer: {
      async issue(input) {
        return {
          method: storageGrantMethod(input.operation),
          url: `https://storage.supadrive.test/${input.objectKey}`,
          headers: {
            ...(input.contentType ? { "Content-Type": input.contentType } : {}),
            ...(input.contentLength === undefined ? {} : { "Content-Length": String(input.contentLength) }),
          },
          bucket: input.bucket,
          objectKey: input.objectKey,
          expiresAt: input.expiresAt,
        };
      },
    },
    now: () => currentTime,
  });
  const keysPathA = `/v1/teams/${team.team.id}/workspaces/${team.workspace.id}/file-spaces/${spaceA.fileSpace.id}/keys`;
  const keysPathB = `/v1/teams/${team.team.id}/workspaces/${team.workspace.id}/file-spaces/${spaceB.fileSpace.id}/keys`;
  return {
    app,
    store,
    objectStore,
    ownerToken: ownerSession.token,
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    spaceAID: spaceA.fileSpace.id,
    spaceBID: spaceB.fileSpace.id,
    keysPathA,
    keysPathB,
    advanceSeconds(seconds: number) {
      currentTime = new Date(currentTime.getTime() + seconds * 1_000);
    },
    async close() {
      await db?.close();
    },
  };
}

describe.each(["memory", "postgres"] as const)("Phase 2 (%s store)", (kind) => {
  it("manages access key lifecycle, scope isolation, expiry, and revocation", async () => {
    const h = await createHarness(kind);
    try {
      const createWriteRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "ci-write", access: "write" }),
      });
      expect(createWriteRes.status).toBe(201);
      const writeKey = await createWriteRes.json() as {
        id: string;
        secret: string;
        keyPrefix: string;
        access: string;
        branchID: string | null;
      };
      expect(writeKey.secret).toMatch(/^sd_k_[A-Za-z0-9_-]{32}$/);
      expect(writeKey.keyPrefix).toBe(writeKey.secret.slice(0, 12));
      expect(writeKey.access).toBe("write");
      expect(writeKey.branchID).toBeNull();

      const createReadRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "ci-read", access: "read", expiresInSeconds: 120 }),
      });
      expect(createReadRes.status).toBe(201);
      const readKey = await createReadRes.json() as { id: string; secret: string; expiresAt: string };
      expect(readKey.expiresAt).toBeTruthy();

      const createBranchRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "dev-branch", access: "write", branchID: "dev" }),
      });
      expect(createBranchRes.status).toBe(201);
      const branchKey = await createBranchRes.json() as { id: string; secret: string; branchID: string };
      expect(branchKey.branchID).toBe("dev");

      const listRes = await h.app.request(h.keysPathA, {
        headers: { Authorization: `Bearer ${h.ownerToken}` },
      });
      expect(listRes.status).toBe(200);
      const listed = await listRes.json() as { keys: Array<Record<string, unknown>> };
      expect(listed.keys).toHaveLength(3);
      for (const entry of listed.keys) {
        expect(entry).not.toHaveProperty("secret");
        expect(entry).not.toHaveProperty("keyHash");
        expect(entry).not.toHaveProperty("key_hash");
      }

      const meRes = await h.app.request("/v1/keys/me", {
        headers: { Authorization: `Bearer ${writeKey.secret}` },
      });
      expect(meRes.status).toBe(200);
      const me = await meRes.json() as {
        id: string;
        teamID: string;
        workspaceID: string;
        fileSpaceID: string;
        access: string;
        storage: Record<string, unknown>;
      };
      expect(me).toMatchObject({
        id: writeKey.id,
        teamID: h.teamID,
        workspaceID: h.workspaceID,
        fileSpaceID: h.spaceAID,
        access: "write",
        storage: {
          bucket: "supadrive-test",
          region: "us-east-1",
        },
      });
      expect(me.storage.objectPrefix).toEqual(expect.stringContaining(h.spaceAID));
      expect(me.storage).not.toHaveProperty("controlKey");
      expect(me.storage).not.toHaveProperty("priorityKey");

      const sessionMeRes = await h.app.request("/v1/keys/me", {
        headers: { Authorization: `Bearer ${h.ownerToken}` },
      });
      expect(sessionMeRes.status).toBe(401);

      const writeKeyMintRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${writeKey.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "nested", access: "read" }),
      });
      expect(writeKeyMintRes.status).toBe(401);

      const readMkdir = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { Authorization: `Bearer ${readKey.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/nope" }),
      });
      expect(readMkdir.status).toBe(403);

      const crossSpaceRes = await h.app.request(`/v1/files/tree?fileSpaceID=${h.spaceBID}`, {
        headers: { Authorization: `Bearer ${writeKey.secret}` },
      });
      expect(crossSpaceRes.status).toBe(403);

      const crossSpaceGrant = await h.app.request("/v1/storage/grants", {
        method: "POST",
        headers: { Authorization: `Bearer ${writeKey.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          teamID: h.teamID,
          workspaceID: h.workspaceID,
          fileSpaceID: h.spaceBID,
          target: "control",
          operation: "download",
        }),
      });
      expect(crossSpaceGrant.status).toBe(403);

      const sameSpaceGrantNoDevice = await h.app.request("/v1/storage/grants", {
        method: "POST",
        headers: { Authorization: `Bearer ${writeKey.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          teamID: h.teamID,
          workspaceID: h.workspaceID,
          fileSpaceID: h.spaceAID,
          target: "control",
          operation: "download",
        }),
      });
      expect(sameSpaceGrantNoDevice.status).toBe(200);

      const sessionGrantNoDevice = await h.app.request("/v1/storage/grants", {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          teamID: h.teamID,
          workspaceID: h.workspaceID,
          fileSpaceID: h.spaceAID,
          target: "control",
          operation: "download",
        }),
      });
      expect(sessionGrantNoDevice.status).toBe(403);

      const branchDenied = await h.app.request("/v1/files/tree?branch=main", {
        headers: { Authorization: `Bearer ${branchKey.secret}` },
      });
      expect(branchDenied.status).toBe(403);

      const branchAllowed = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { Authorization: `Bearer ${branchKey.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/only-dev" }),
      });
      expect(branchAllowed.status).toBe(201);

      const devTree = await h.app.request("/v1/files/tree", {
        headers: { Authorization: `Bearer ${branchKey.secret}` },
      });
      expect(devTree.status).toBe(200);
      expect(await devTree.json()).toMatchObject({
        branchID: "dev",
        items: [{ name: "only-dev", branchID: "dev", kind: "folder" }],
      });

      const mainTree = await h.app.request("/v1/files/tree?branch=main", {
        headers: { Authorization: `Bearer ${writeKey.secret}` },
      });
      expect(mainTree.status).toBe(200);
      expect(await mainTree.json()).toMatchObject({ branchID: "main", items: [] });

      h.advanceSeconds(121);
      const expiredRes = await h.app.request("/v1/keys/me", {
        headers: { Authorization: `Bearer ${readKey.secret}` },
      });
      expect(expiredRes.status).toBe(401);

      const revokeRes = await h.app.request(`${h.keysPathA}/${writeKey.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${h.ownerToken}` },
      });
      expect(revokeRes.status).toBe(200);
      expect(await revokeRes.json()).toEqual({ revoked: true, id: writeKey.id });

      const afterRevoke = await h.app.request("/v1/keys/me", {
        headers: { Authorization: `Bearer ${writeKey.secret}` },
      });
      expect(afterRevoke.status).toBe(401);
    } finally {
      await h.close();
    }
  });

  it("supports the full /v1/files HTTPS lifecycle with access keys and human sessions", async () => {
    const h = await createHarness(kind);
    try {
      const keyRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "fuse", access: "write" }),
      });
      const { secret } = await keyRes.json() as { secret: string };
      const auth = { Authorization: `Bearer ${secret}` };

      const mkdirRes = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/docs/nested", parents: true, mode: 0o755 }),
      });
      expect(mkdirRes.status).toBe(201);
      expect(await mkdirRes.json()).toMatchObject({
        status: "committed",
        item: { kind: "folder", name: "nested", mode: 0o755 },
      });

      const mkdirIdempotent = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/docs/nested", parents: true }),
      });
      expect(mkdirIdempotent.status).toBe(200);

      const putRes = await h.app.request("/v1/files/content?path=/docs/auto/hello.txt&mkdirs=true&mode=420", {
        method: "PUT",
        headers: { ...auth, "Content-Type": "text/plain" },
        body: "hello world",
      });
      expect(putRes.status).toBe(201);
      const putBody = await putRes.json() as { status: string; revision: number; item: { id: string; objectKey: string; mode: number; sizeBytes: number } };
      expect(putBody.status).toBe("committed");
      expect(putBody.item).toMatchObject({ mode: 420, sizeBytes: 11 });
      expect(new TextDecoder().decode(h.objectStore.objects.get(putBody.item.objectKey))).toBe("hello world");

      const replaceRes = await h.app.request("/v1/files/content?path=/docs/auto/hello.txt", {
        method: "PUT",
        headers: { ...auth, "Content-Type": "text/plain" },
        body: "updated text!",
      });
      expect(replaceRes.status).toBe(200);
      const replaceBody = await replaceRes.json() as { item: { id: string; version: number; sizeBytes: number } };
      expect(replaceBody.item.id).toBe(putBody.item.id);
      expect(replaceBody.item.version).toBe(2);
      expect(replaceBody.item.sizeBytes).toBe(13);

      const statRes = await h.app.request("/v1/files/stat?path=/docs/auto/hello.txt", { headers: auth });
      expect(statRes.status).toBe(200);
      expect(await statRes.json()).toMatchObject({
        path: "/docs/auto/hello.txt",
        item: { id: putBody.item.id, sizeBytes: 13 },
      });

      const humanStatRes = await h.app.request("/v1/files/stat?path=/docs/auto/hello.txt", {
        headers: {
          Authorization: `Bearer ${h.ownerToken}`,
          "X-Supadrive-Team-Id": h.teamID,
          "X-Supadrive-Workspace-Id": h.workspaceID,
          "X-Supadrive-File-Space-Id": h.spaceAID,
        },
      });
      expect(humanStatRes.status).toBe(200);

      expect((await h.app.request("/v1/files/stat?path=/docs/missing.txt", { headers: auth })).status).toBe(404);

      const redirectRes = await h.app.request("/v1/files/content?path=/docs/auto/hello.txt", { headers: auth });
      expect(redirectRes.status).toBe(302);
      expect(redirectRes.headers.get("location")).toContain("https://storage.supadrive.test/");

      const noRedirectRes = await h.app.request("/v1/files/content?path=/docs/auto/hello.txt&redirect=false", { headers: auth });
      expect(noRedirectRes.status).toBe(200);
      expect(await noRedirectRes.json()).toMatchObject({
        url: expect.stringContaining("https://storage.supadrive.test/"),
        item: { id: putBody.item.id },
      });

      const prepRes = await h.app.request("/v1/files/uploads/prepare", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/docs/big.bin", sizeBytes: 2_000_000, contentType: "application/octet-stream", mode: 0o600 }),
      });
      expect(prepRes.status).toBe(201);
      const prepBody = await prepRes.json() as { uploadID: string; objectKey: string; method: string; url: string };
      expect(prepBody.method).toBe("PUT");
      h.objectStore.uploadedSizes.set(prepBody.objectKey, 2_000_000);

      const finRes = await h.app.request(`/v1/files/uploads/${prepBody.uploadID}/finalize`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(finRes.status).toBe(200);
      expect(await finRes.json()).toMatchObject({ status: "committed", item: { name: "big.bin", sizeBytes: 2_000_000, mode: 0o600 } });

      const symlinkRes = await h.app.request("/v1/files/symlink", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/docs/link", target: "auto/hello.txt" }),
      });
      expect(symlinkRes.status).toBe(201);
      expect(await symlinkRes.json()).toMatchObject({
        status: "committed",
        item: { kind: "symlink", name: "link", linkTarget: "auto/hello.txt" },
      });

      const page1Res = await h.app.request("/v1/files/tree?path=/docs&limit=2", { headers: auth });
      expect(page1Res.status).toBe(200);
      const page1 = await page1Res.json() as { items: Array<{ name: string }>; nextCursor: string | null };
      expect(page1.items).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();

      const page2Res = await h.app.request(`/v1/files/tree?path=/docs&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`, { headers: auth });
      expect(page2Res.status).toBe(200);
      const page2 = await page2Res.json() as { items: Array<{ name: string }>; nextCursor: string | null };
      expect(page2.items).toHaveLength(2);
      expect(page2.nextCursor).toBeNull();

      const srcRes = await h.app.request("/v1/files/content?path=/docs/src.txt", {
        method: "PUT",
        headers: { ...auth, "Content-Type": "text/plain" },
        body: "source",
      });
      expect(srcRes.status).toBe(201);
      const dstRes = await h.app.request("/v1/files/content?path=/docs/dst.txt", {
        method: "PUT",
        headers: { ...auth, "Content-Type": "text/plain" },
        body: "destination",
      });
      expect(dstRes.status).toBe(201);

      const renameConflict = await h.app.request("/v1/files/rename", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: "/docs/src.txt", toPath: "/docs/dst.txt" }),
      });
      expect(renameConflict.status).toBe(409);

      const renameOverDir = await h.app.request("/v1/files/rename", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: "/docs/src.txt", toPath: "/docs/nested", replace: true }),
      });
      expect(renameOverDir.status).toBe(409);

      const renameReplace = await h.app.request("/v1/files/rename", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: "/docs/src.txt", toPath: "/docs/dst.txt", replace: true }),
      });
      expect(renameReplace.status).toBe(200);
      expect(await renameReplace.json()).toMatchObject({ status: "committed", item: { name: "dst.txt", sizeBytes: 6 } });
      expect((await h.app.request("/v1/files/stat?path=/docs/src.txt", { headers: auth })).status).toBe(404);

      const nonEmptyDelete = await h.app.request("/v1/files?path=/docs", { method: "DELETE", headers: auth });
      expect(nonEmptyDelete.status).toBe(409);

      const fileDelete = await h.app.request("/v1/files?path=/docs/dst.txt", { method: "DELETE", headers: auth });
      expect(fileDelete.status).toBe(200);
      expect(await fileDelete.json()).toMatchObject({ status: "committed", deletedCount: 1 });

      const recursiveDelete = await h.app.request("/v1/files?path=/docs&recursive=true", { method: "DELETE", headers: auth });
      expect(recursiveDelete.status).toBe(200);
      expect((await recursiveDelete.json() as { deletedCount: number }).deletedCount).toBeGreaterThanOrEqual(5);

      const batchRes = await h.app.request("/v1/files/batch", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          operations: [
            { op: "mkdir", path: "/batch/dir", parents: true },
            { op: "put_inline", path: "/batch/dir/a.txt", contentBase64: Buffer.from("alpha").toString("base64"), contentType: "text/plain" },
            { op: "chmod", path: "/batch/dir/a.txt", mode: 0o755 },
            { op: "symlink", path: "/batch/dir/a-link", target: "a.txt" },
            { op: "rename", fromPath: "/batch/dir/a.txt", toPath: "/batch/dir/b.txt" },
            { op: "delete", path: "/batch/dir", recursive: true },
          ],
        }),
      });
      expect(batchRes.status).toBe(200);
      const batchBody = await batchRes.json() as { revision: number; results: Array<{ op: string; status: string }> };
      expect(batchBody.results.map((entry) => entry.op)).toEqual([
        "mkdir", "put_inline", "chmod", "symlink", "rename", "delete",
      ]);
      expect(batchBody.results.every((entry) => entry.status === "committed")).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("prepares small-file slabs, commits put_slab_ref, rejects prefix injection, slices downloads, and streams /v1/files/events", async () => {
    const h = await createHarness(kind);
    try {
      const keyRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "slab-key", access: "write" }),
      });
      expect(keyRes.status).toBe(201);
      const { secret } = await keyRes.json() as { secret: string };
      const auth = { Authorization: `Bearer ${secret}` };

      const partA = Buffer.from("hello-slab-a");
      const partB = Buffer.from("world-slab-bbbb");
      const slabData = Buffer.concat([partA, partB]);

      const slabRes = await h.app.request("/v1/files/slabs/prepare", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ sizeBytes: slabData.byteLength, contentType: "application/octet-stream" }),
      });
      expect(slabRes.status).toBe(201);
      const slab = await slabRes.json() as {
        slabID: string;
        objectKey: string;
        method: string;
        url: string;
        headers: Record<string, string>;
        expiresAt: string;
      };
      expect(slab.objectKey).toContain(`/slabs/${slab.slabID}.slab`);
      expect(slab.method).toBe("PUT");
      expect(slab.url).toContain(slab.objectKey);

      h.objectStore.objects.set(slab.objectKey, new Uint8Array(slabData));

      const badKeyRes = await h.app.request("/v1/files/batch", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          operations: [
            {
              op: "put_slab_ref",
              path: "/evil.txt",
              slabObjectKey: "tenants/other-team/objects/secret.bin",
              offset: 0,
              length: 5,
              sizeBytes: 5,
            },
          ],
        }),
      });
      expect(badKeyRes.status).toBe(403);

      const eventsRes = await h.app.request("/v1/files/events?after=0", { headers: auth });
      expect(eventsRes.status).toBe(200);
      expect(eventsRes.headers.get("content-type")).toContain("text/event-stream");
      const reader = eventsRes.body!.getReader();
      const decoder = new TextDecoder();

      const batchRes = await h.app.request("/v1/files/batch", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          operations: [
            {
              op: "put_slab_ref",
              path: "/packed/a.txt",
              slabObjectKey: slab.objectKey,
              offset: 0,
              length: partA.byteLength,
              sizeBytes: partA.byteLength,
              contentType: "text/plain",
              contentSha256: "sha-a",
              mkdirs: true,
            },
            {
              op: "put_slab_ref",
              path: "/packed/b.txt",
              slabObjectKey: slab.objectKey,
              offset: partA.byteLength,
              length: partB.byteLength,
              sizeBytes: partB.byteLength,
              contentType: "text/plain",
              contentSha256: "sha-b",
            },
          ],
        }),
      });
      expect(batchRes.status).toBe(200);
      const batchBody = await batchRes.json() as { revision: number; results: Array<{ item: { slabOffset: number; slabLength: number } }> };
      expect(batchBody.results[0]?.item.slabOffset).toBe(0);
      expect(batchBody.results[0]?.item.slabLength).toBe(partA.byteLength);
      expect(batchBody.results[1]?.item.slabOffset).toBe(partA.byteLength);
      expect(batchBody.results[1]?.item.slabLength).toBe(partB.byteLength);

      let eventText = "";
      while (!eventText.includes("event: revision")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        eventText += decoder.decode(chunk.value, { stream: true });
      }
      await reader.cancel();
      expect(eventText).toContain("event: revision");
      expect(eventText).toContain(`"revision":${batchBody.revision}`);
      expect(eventText).toContain(`"fileSpaceID":"${h.spaceAID}"`);

      const metaRes = await h.app.request("/v1/files/content?path=/packed/b.txt&redirect=false", { headers: auth });
      expect(metaRes.status).toBe(200);
      const meta = await metaRes.json() as { slabOffset: number; slabLength: number; item: { slabOffset: number; slabLength: number } };
      expect(meta.slabOffset).toBe(partA.byteLength);
      expect(meta.slabLength).toBe(partB.byteLength);
      expect(meta.item.slabOffset).toBe(partA.byteLength);
      expect(meta.item.slabLength).toBe(partB.byteLength);

      const sliceARes = await h.app.request("/v1/files/content?path=/packed/a.txt", { headers: auth });
      expect(sliceARes.status).toBe(200);
      expect(await sliceARes.text()).toBe("hello-slab-a");

      const sliceBRes = await h.app.request("/v1/files/content?path=/packed/b.txt", { headers: auth });
      expect(sliceBRes.status).toBe(200);
      expect(await sliceBRes.text()).toBe("world-slab-bbbb");

      const statBRes = await h.app.request("/v1/files/stat?path=/packed/b.txt", { headers: auth });
      expect(statBRes.status).toBe(200);
      const statB = await statBRes.json() as { item: { id: string; version: number; slabOffset: number; slabLength: number } };
      expect(statB.item.slabOffset).toBe(partA.byteLength);
      expect(statB.item.slabLength).toBe(partB.byteLength);

      const forkRes = await h.app.request(`/v1/teams/${h.teamID}/workspaces/${h.workspaceID}/file-spaces/${h.spaceAID}/branches`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "slab-branch" }),
      });
      expect(forkRes.status).toBe(201);

      const branchPutRes = await h.app.request("/v1/files/batch", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          branch: "slab-branch",
          operations: [
            {
              op: "put_slab_ref",
              path: "/packed/b.txt",
              slabObjectKey: slab.objectKey,
              offset: 0,
              length: partA.byteLength,
              sizeBytes: partA.byteLength,
            },
          ],
        }),
      });
      expect(branchPutRes.status).toBe(200);

      const landRes = await h.app.request(`/v1/teams/${h.teamID}/workspaces/${h.workspaceID}/file-spaces/${h.spaceAID}/branches/slab-branch/land`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ targetBranch: "main" }),
      });
      expect(landRes.status).toBe(200);

      const landedRes = await h.app.request("/v1/files/content?path=/packed/b.txt", { headers: auth });
      expect(landedRes.status).toBe(200);
      expect(await landedRes.text()).toBe("hello-slab-a");

      const revertRes = await h.app.request("/v1/files/revert", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/packed/b.txt", version: 1 }),
      });
      expect(revertRes.status).toBe(200);

      const revertedRes = await h.app.request("/v1/files/content?path=/packed/b.txt", { headers: auth });
      expect(revertedRes.status).toBe(200);
      expect(await revertedRes.text()).toBe("world-slab-bbbb");

      const fullKey = await h.store.findBlobBySha256({
        teamID: h.teamID,
        workspaceID: h.workspaceID,
        fileSpaceID: h.spaceAID,
        token: h.ownerToken,
        now: new Date(),
        storage: testConfig.storage,
        contentSha256: "sha-a",
      });
      expect(fullKey).toBeNull();
    } finally {
      await h.close();
    }
  });
});

describe("Files API hot paths (postgres)", () => {
  it("avoids fileSpaceSnapshot across main-branch Files API hot paths", async () => {
    const h = await createHarness("postgres");
    try {
      const keyRes = await h.app.request(h.keysPathA, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "hot-path-write", access: "write" }),
      });
      expect(keyRes.status).toBe(201);
      const { secret } = await keyRes.json() as { secret: string };
      const auth = { Authorization: `Bearer ${secret}` };
      const authWithScope = {
        ...auth,
        "X-Supadrive-Team-Id": h.teamID,
        "X-Supadrive-Workspace-Id": h.workspaceID,
        "X-Supadrive-File-Space-Id": h.spaceAID,
      };

      let snapshotCalls = 0;
      const originalSnapshot = h.store.fileSpaceSnapshot.bind(h.store);
      h.store.fileSpaceSnapshot = async (input) => {
        snapshotCalls += 1;
        return await originalSnapshot(input);
      };

      const mkdirRes = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/hot/nested", parents: true }),
      });
      expect(mkdirRes.status).toBe(201);

      const mkdirRootRes = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/", parents: true }),
      });
      expect(mkdirRootRes.status).toBe(200);

      const putCreateRes = await h.app.request("/v1/files/content?path=/hot/nested/doc.txt&mkdirs=true", {
        method: "PUT",
        headers: { ...authWithScope, "Content-Type": "text/plain" },
        body: "version-one",
      });
      expect(putCreateRes.status).toBe(201);

      const putOverwriteRes = await h.app.request("/v1/files/content?path=/hot/nested/doc.txt", {
        method: "PUT",
        headers: { ...authWithScope, "Content-Type": "text/plain" },
        body: "version-two",
      });
      expect(putOverwriteRes.status).toBe(200);

      const statRootRes = await h.app.request("/v1/files/stat?path=/", { headers: authWithScope });
      expect(statRootRes.status).toBe(200);
      const statFileRes = await h.app.request("/v1/files/stat?path=/hot/nested/doc.txt", { headers: authWithScope });
      expect(statFileRes.status).toBe(200);

      const statsRes = await h.app.request("/v1/files/stats", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ paths: ["/", "/hot/nested/doc.txt", "/hot/nested/missing.txt"] }),
      });
      expect(statsRes.status).toBe(200);
      const statsBody = await statsRes.json() as { results: Array<{ status: number }> };
      expect(statsBody.results.map((entry) => entry.status)).toEqual([200, 200, 404]);

      const linkRes = await h.app.request("/v1/files/link", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ targetPath: "/hot/nested/doc.txt", linkPath: "/hot/nested/doc-link.txt" }),
      });
      expect(linkRes.status).toBe(201);
      const linkBody = await linkRes.json() as { item: { nlink?: number } };
      expect(linkBody.item.nlink).toBe(2);

      const treeRootRes = await h.app.request("/v1/files/tree?path=/", { headers: authWithScope });
      expect(treeRootRes.status).toBe(200);
      const treeNestedRes = await h.app.request("/v1/files/tree?path=/hot/nested", { headers: authWithScope });
      expect(treeNestedRes.status).toBe(200);
      const treeNestedBody = await treeNestedRes.json() as { items: Array<{ name: string; nlink?: number }> };
      expect(treeNestedBody.items.find((item) => item.name === "doc.txt")?.nlink).toBe(2);
      expect(treeNestedBody.items.find((item) => item.name === "doc-link.txt")?.nlink).toBe(2);

      const getContentRes = await h.app.request("/v1/files/content?path=/hot/nested/doc.txt", { headers: authWithScope });
      expect(getContentRes.status).toBe(302);
      expect(getContentRes.headers.get("location")).toContain("https://storage.supadrive.test/");

      const renameRes = await h.app.request("/v1/files/rename", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: "/hot/nested/doc-link.txt", toPath: "/hot/nested/doc-renamed.txt" }),
      });
      expect(renameRes.status).toBe(200);

      const syncRes = await h.app.request("/v1/files/sync", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(syncRes.status).toBe(200);

      const acquireRes = await h.app.request("/v1/files/locks/acquire", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/hot/nested/doc.txt", ownerID: "worker-1", lockType: "write" }),
      });
      expect(acquireRes.status).toBe(200);

      const listLocksRes = await h.app.request("/v1/files/locks?path=/hot/nested/doc.txt", { headers: authWithScope });
      expect(listLocksRes.status).toBe(200);

      const releaseRes = await h.app.request("/v1/files/locks/release", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/hot/nested/doc.txt", ownerID: "worker-1" }),
      });
      expect(releaseRes.status).toBe(200);

      const versionsRes = await h.app.request("/v1/files/versions?path=/hot/nested/doc.txt", { headers: authWithScope });
      expect(versionsRes.status).toBe(200);

      const revertRes = await h.app.request("/v1/files/revert", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/hot/nested/doc.txt", version: 1 }),
      });
      expect(revertRes.status).toBe(200);

      const prepRes = await h.app.request("/v1/files/uploads/prepare", {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/hot/nested/upload.bin", sizeBytes: 128, contentType: "application/octet-stream" }),
      });
      expect(prepRes.status).toBe(201);
      const prepBody = await prepRes.json() as { uploadID: string; objectKey: string };
      h.objectStore.uploadedSizes.set(prepBody.objectKey, 128);

      const finalizeRes = await h.app.request(`/v1/files/uploads/${prepBody.uploadID}/finalize`, {
        method: "POST",
        headers: { ...authWithScope, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(finalizeRes.status).toBe(200);

      const deleteFileRes = await h.app.request("/v1/files?path=/hot/nested/upload.bin", {
        method: "DELETE",
        headers: authWithScope,
      });
      expect(deleteFileRes.status).toBe(200);

      const deleteDirRes = await h.app.request("/v1/files?path=/hot&recursive=true", {
        method: "DELETE",
        headers: authWithScope,
      });
      expect(deleteDirRes.status).toBe(200);
      const deleteDirBody = await deleteDirRes.json() as { deletedCount: number };
      expect(deleteDirBody.deletedCount).toBe(4);

      expect(snapshotCalls).toBe(0);
    } finally {
      await h.close();
    }
  });

  it("handles concurrent mkdir -p and PUT ?mkdirs=true into the same new directory without 409", async () => {
    const h = await createHarness("postgres");
    try {
      const headers = { Authorization: `Bearer ${h.ownerToken}`, "X-Supadrive-Team-Id": h.teamID, "X-Supadrive-Workspace-Id": h.workspaceID, "X-Supadrive-File-Space-Id": h.spaceAID };
      const originalCreate = h.store.createFileSpaceItem.bind(h.store);
      let injectedMkdirRace = false;
      let injectedPutRace = false;
      h.store.createFileSpaceItem = async (input) => {
        if (!injectedMkdirRace && input.kind === "folder" && input.name === "race") {
          injectedMkdirRace = true;
          await originalCreate(input);
          throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
        }
        if (!injectedPutRace && input.kind === "folder" && input.name === "sub") {
          injectedPutRace = true;
          await originalCreate(input);
          throw new Error("resource already exists");
        }
        return await originalCreate(input);
      };

      const mkdirRes = await h.app.request("/v1/files/mkdir", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/race", parents: true }),
      });
      expect(mkdirRes.status).toBe(200);

      const putRes = await h.app.request("/v1/files/content?path=/race/sub/a.txt&mkdirs=true", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "text/plain" },
        body: "alpha",
      });
      expect(putRes.status).toBe(201);
      expect(injectedMkdirRace).toBe(true);
      expect(injectedPutRace).toBe(true);

      const treeRes = await h.app.request("/v1/files/tree?path=/race/sub", { headers });
      expect(treeRes.status).toBe(200);
      const tree = await treeRes.json() as { items: Array<{ name: string }> };
      expect(tree.items.map((item) => item.name)).toEqual(["a.txt"]);
    } finally {
      await h.close();
    }
  });
});
