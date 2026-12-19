import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { runMigrations } from "./db/migrations.js";
import { PostgresDatabase } from "./db/postgres.js";
import { FakeFileSpaceObjectStore, testConfig } from "./files-test-helpers.js";
import type { PutObjectInput, ObjectIdentity } from "./storage/file-space-object-store.js";
import { storageGrantMethod } from "./storage/storage-grant-issuer.js";
import type { AccountStore } from "./store/account-store.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";
import { PostgresAccountStore } from "./store/postgres-account-store.js";

class CountingObjectStore extends FakeFileSpaceObjectStore {
  putCount = 0;

  override async putObject(input: PutObjectInput): Promise<ObjectIdentity> {
    this.putCount += 1;
    return super.putObject(input);
  }
}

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

async function createHarness(kind: "memory" | "postgres") {
  let currentTime = new Date("2026-08-13T12:00:00.000Z");
  let db: PostgresDatabase | undefined;
  let store: AccountStore;
  if (kind === "postgres") {
    db = createTestDatabase();
    await runMigrations(db);
    store = new PostgresAccountStore(db);
  } else {
    store = new MemoryAccountStore();
  }
  const objectStore = new CountingObjectStore(null);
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
  const space = await store.createFileSpace({
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    name: "Repo",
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
  const basePath = `/v1/teams/${team.team.id}/workspaces/${team.workspace.id}/file-spaces/${space.fileSpace.id}`;
  const keyRes = await app.request(`${basePath}/keys`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerSession.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "ci-write", access: "write" }),
  });
  const { secret: writeSecret } = await keyRes.json() as { secret: string };
  const readKeyRes = await app.request(`${basePath}/keys`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ownerSession.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "ci-read", access: "read" }),
  });
  const { secret: readSecret } = await readKeyRes.json() as { secret: string };
  const scopedAuth = { Authorization: `Bearer ${writeSecret}` };
  const readAuth = { Authorization: `Bearer ${readSecret}` };
  const sessionAuth = {
    Authorization: `Bearer ${ownerSession.token}`,
    "X-Supadrive-Team-Id": team.team.id,
    "X-Supadrive-Workspace-Id": team.workspace.id,
    "X-Supadrive-File-Space-Id": space.fileSpace.id,
  };
  return {
    app,
    store,
    db,
    objectStore,
    ownerToken: ownerSession.token,
    sessionAuth,
    scopedAuth,
    readAuth,
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    fileSpaceID: space.fileSpace.id,
    basePath,
    tick() {
      currentTime = new Date(currentTime.getTime() + 1_000);
    },
    async close() {
      await db?.close();
    },
  };
}

describe.each(["memory", "postgres"] as const)("Phase 3 (%s store)", (kind) => {
  it("provides O(1) COW fork isolation, validation, and access key enforcement", async () => {
    const h = await createHarness(kind);
    try {
      const putMain1 = await h.app.request("/v1/files/content?path=/docs/readme.txt&mkdirs=true", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "main-v1",
      });
      expect(putMain1.status).toBe(201);
      const putMainKeep = await h.app.request("/v1/files/content?path=/keep.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "keep-v1",
      });
      expect(putMainKeep.status).toBe(201);

      const badSlug = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "bad..name" }),
      });
      expect(badSlug.status).toBe(400);

      const readDenied = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.readAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "feat" }),
      });
      expect(readDenied.status).toBe(403);

      const pinnedRes = await h.app.request(`${h.basePath}/keys`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "pinned", access: "write", branchID: "main" }),
      });
      const { secret: pinnedSecret } = await pinnedRes.json() as { secret: string };
      const pinnedCreateDenied = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { Authorization: `Bearer ${pinnedSecret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "should-fail" }),
      });
      expect(pinnedCreateDenied.status).toBe(403);

      const forkRes = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "feat/isolation" }),
      });
      expect(forkRes.status).toBe(201);
      const fork = await forkRes.json() as { id: string; parentBranchID: string; baseRevision: number };
      expect(fork.id).toBe("feat/isolation");
      expect(fork.parentBranchID).toBe("main");

      const dupFork = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "feat/isolation" }),
      });
      expect(dupFork.status).toBe(409);

      if (h.db) {
        const featRows = (await h.db.query("SELECT id FROM supadrive_file_space_items WHERE file_space_id = $1 AND branch_id = $2", [h.fileSpaceID, "feat/isolation"])).rows;
        expect(featRows).toHaveLength(0);
      }

      const listRes = await h.app.request("/v1/branches", { headers: h.sessionAuth });
      expect(listRes.status).toBe(200);
      const list = await listRes.json() as { branches: Array<{ id: string }> };
      expect(list.branches.map((b) => b.id)).toEqual(["main", "feat/isolation"]);

      const mainMutate = await h.app.request("/v1/files/content?path=/docs/readme.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "main-v2-after-fork",
      });
      expect(mainMutate.status).toBe(200);

      await h.app.request("/v1/files/content?path=/after-fork.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "only-on-main",
      });

      await h.app.request("/v1/files?path=/keep.txt", {
        method: "DELETE",
        headers: h.scopedAuth,
      });

      const featReadme = await h.app.request("/v1/files/stat?path=/docs/readme.txt&branch=feat/isolation", { headers: h.scopedAuth });
      expect(featReadme.status).toBe(200);
      const featReadmeBody = await featReadme.json() as { item: { version: number; sizeBytes: number; objectKey: string } };
      expect(featReadmeBody.item.version).toBe(1);
      expect(featReadmeBody.item.sizeBytes).toBe(7);
      expect(new TextDecoder().decode(h.objectStore.objects.get(featReadmeBody.item.objectKey))).toBe("main-v1");

      expect((await h.app.request("/v1/files/stat?path=/after-fork.txt&branch=feat/isolation", { headers: h.scopedAuth })).status).toBe(404);
      expect((await h.app.request("/v1/files/stat?path=/keep.txt&branch=feat/isolation", { headers: h.scopedAuth })).status).toBe(200);

      const featWrite = await h.app.request("/v1/files/content?path=/docs/readme.txt&branch=feat/isolation", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "feat-v2",
      });
      expect(featWrite.status).toBe(200);

      const mainReadmeAfter = await h.app.request("/v1/files/stat?path=/docs/readme.txt&branch=main", { headers: h.scopedAuth });
      const mainReadmeBody = await mainReadmeAfter.json() as { item: { sizeBytes: number; objectKey: string } };
      expect(new TextDecoder().decode(h.objectStore.objects.get(mainReadmeBody.item.objectKey))).toBe("main-v2-after-fork");

      const featDelete = await h.app.request("/v1/files?path=/keep.txt&branch=feat/isolation", {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      expect(featDelete.status).toBe(200);
      expect((await h.app.request("/v1/files/stat?path=/keep.txt&branch=feat/isolation", { headers: h.scopedAuth })).status).toBe(404);

      const childRes = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "sub", fromBranch: "feat/isolation" }),
      });
      expect(childRes.status).toBe(201);

      const delParent = await h.app.request(`/v1/branches/${encodeURIComponent("feat/isolation")}`, {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      expect(delParent.status).toBe(409);

      const delMain = await h.app.request("/v1/branches/main", {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      expect(delMain.status).toBe(400);
    } finally {
      await h.close();
    }
  });

  it("deduplicates identical blobs and safely garbage collects across branches and versions", async () => {
    const h = await createHarness(kind);
    try {
      const firstPut = await h.app.request("/v1/files/content?path=/shared.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "identical-payload-12345",
      });
      expect(firstPut.status).toBe(201);
      const firstItem = (await firstPut.json() as { item: { id: string; objectKey: string } }).item;
      expect(h.objectStore.putCount).toBe(1);

      const dupPut = await h.app.request("/v1/files/content?path=/copy.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "identical-payload-12345",
      });
      expect(dupPut.status).toBe(201);
      const dupItem = (await dupPut.json() as { item: { id: string; objectKey: string } }).item;
      expect(dupItem.objectKey).toBe(firstItem.objectKey);
      expect(h.objectStore.putCount).toBe(1);

      if (h.db) {
        const blob = (await h.db.query<{ ref_count: number | string }>(
          "SELECT ref_count FROM supadrive_blobs WHERE file_space_id = $1 AND object_key = $2",
          [h.fileSpaceID, firstItem.objectKey],
        )).rows[0];
        expect(Number(blob?.ref_count)).toBe(2);
      }

      const replaceFirst = await h.app.request("/v1/files/content?path=/shared.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "new-content-67890",
      });
      expect(replaceFirst.status).toBe(200);
      expect(h.objectStore.putCount).toBe(2);

      const gcAfterReplace = await h.store.fileSpaceGarbageCandidates({ fileSpaceID: h.fileSpaceID });
      expect(gcAfterReplace).toHaveLength(0);

      const branchRes = await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "branch-b" }),
      });
      expect(branchRes.status).toBe(201);

      const uniquePut = await h.app.request("/v1/files/content?path=/branch-only.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "only-before-branch-c",
      });
      const uniqueKey = (await uniquePut.json() as { item: { objectKey: string } }).item.objectKey;

      await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "branch-c" }),
      });

      await h.app.request("/v1/files?path=/branch-only.txt", {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      await h.app.request(`${h.basePath}/trash/empty`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      const gcWhileBranchCAlive = await h.store.fileSpaceGarbageCandidates({ fileSpaceID: h.fileSpaceID });
      expect(gcWhileBranchCAlive.some((c) => c.objectKey === uniqueKey)).toBe(false);

      const delBranchC = await h.app.request("/v1/branches/branch-c", {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      expect(delBranchC.status).toBe(200);

      const gcAfterDeleteBranchC = await h.store.fileSpaceGarbageCandidates({ fileSpaceID: h.fileSpaceID });
      expect(gcAfterDeleteBranchC.some((c) => c.objectKey === uniqueKey)).toBe(true);

      await h.app.request("/v1/files?path=/shared.txt", { method: "DELETE", headers: h.scopedAuth });
      await h.app.request("/v1/files?path=/copy.txt", { method: "DELETE", headers: h.scopedAuth });
      await h.app.request(`${h.basePath}/trash/empty`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      const gcStillReferencedByB = await h.store.fileSpaceGarbageCandidates({ fileSpaceID: h.fileSpaceID });
      expect(gcStillReferencedByB.some((c) => c.objectKey === firstItem.objectKey)).toBe(false);

      await h.app.request("/v1/branches/branch-b", {
        method: "DELETE",
        headers: h.scopedAuth,
      });
      const gcAfterDeleteB = await h.store.fileSpaceGarbageCandidates({ fileSpaceID: h.fileSpaceID });
      expect(gcAfterDeleteB.some((c) => c.objectKey === firstItem.objectKey)).toBe(true);
    } finally {
      await h.close();
    }
  });

  it("lands non-conflicting changes cleanly and detects 3-way conflicts with source_wins override", async () => {
    const h = await createHarness(kind);
    try {
      await h.app.request("/v1/files/content?path=/base.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "base-v1",
      });
      await h.app.request("/v1/files/content?path=/remove-me.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "bye",
      });

      await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "clean" }),
      });

      await h.app.request("/v1/files/content?path=/new-dir/added.txt&mkdirs=true&branch=clean", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "added-on-clean",
      });
      await h.app.request("/v1/files/content?path=/base.txt&branch=clean", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "base-from-clean",
      });
      await h.app.request("/v1/files?path=/remove-me.txt&branch=clean", {
        method: "DELETE",
        headers: h.scopedAuth,
      });

      const cleanLand = await h.app.request("/v1/branches/clean/land", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(cleanLand.status).toBe(200);
      expect(await cleanLand.json()).toMatchObject({
        landed: true,
        appliedCount: 4,
        sourceBranchID: "clean",
        targetBranchID: "main",
      });

      const mainAdded = await h.app.request("/v1/files/stat?path=/new-dir/added.txt", { headers: h.scopedAuth });
      expect(mainAdded.status).toBe(200);
      const mainBase = await h.app.request("/v1/files/stat?path=/base.txt", { headers: h.scopedAuth });
      const mainBaseBody = await mainBase.json() as { item: { objectKey: string } };
      expect(new TextDecoder().decode(h.objectStore.objects.get(mainBaseBody.item.objectKey))).toBe("base-from-clean");
      expect((await h.app.request("/v1/files/stat?path=/remove-me.txt", { headers: h.scopedAuth })).status).toBe(404);

      await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "conflict-branch" }),
      });

      await h.app.request("/v1/files/content?path=/base.txt&branch=main", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "main-edit",
      });
      await h.app.request("/v1/files/content?path=/base.txt&branch=conflict-branch", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "branch-edit",
      });

      const conflictRes = await h.app.request("/v1/branches/conflict-branch/land", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = await conflictRes.json() as { error: string; conflicts: Array<{ path: string; reason: string }> };
      expect(conflictBody.error).toBe("branch conflict");
      expect(conflictBody.conflicts).toHaveLength(1);
      expect(conflictBody.conflicts[0]?.path).toBe("/base.txt");

      const mainStillIntact = await h.app.request("/v1/files/stat?path=/base.txt&branch=main", { headers: h.scopedAuth });
      const mainStillBody = await mainStillIntact.json() as { item: { objectKey: string } };
      expect(new TextDecoder().decode(h.objectStore.objects.get(mainStillBody.item.objectKey))).toBe("main-edit");

      const forceLand = await h.app.request(`${h.basePath}/branches/conflict-branch/land`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ strategy: "source_wins" }),
      });
      expect(forceLand.status).toBe(200);
      expect(await forceLand.json()).toMatchObject({ landed: true, appliedCount: 1 });

      const mainAfterForce = await h.app.request("/v1/files/stat?path=/base.txt&branch=main", { headers: h.scopedAuth });
      const mainForceBody = await mainAfterForce.json() as { item: { objectKey: string } };
      expect(new TextDecoder().decode(h.objectStore.objects.get(mainForceBody.item.objectKey))).toBe("branch-edit");
    } finally {
      await h.close();
    }
  });

  it("tracks indexed version history and reverts non-destructively across branches", async () => {
    const h = await createHarness(kind);
    try {
      const v1Res = await h.app.request("/v1/files/content?path=/notes.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "version-one",
      });
      const v1Item = (await v1Res.json() as { item: { id: string; objectKey: string } }).item;
      h.tick();
      await h.app.request("/v1/files/content?path=/notes.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "version-two-longer",
      });
      h.tick();
      await h.app.request("/v1/files/content?path=/notes.txt", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "v3",
      });

      const versionsRes = await h.app.request("/v1/files/versions?path=/notes.txt", { headers: h.scopedAuth });
      expect(versionsRes.status).toBe(200);
      const versionsBody = await versionsRes.json() as {
        itemID: string;
        branchID: string;
        versions: Array<{ version: number; sizeBytes: number; objectKey: string }>;
      };
      expect(versionsBody.itemID).toBe(v1Item.id);
      expect(versionsBody.versions.map((v) => v.version)).toEqual([3, 2, 1]);
      expect(versionsBody.versions.map((v) => v.sizeBytes)).toEqual([2, 18, 11]);

      const itemVersionsRes = await h.app.request(`${h.basePath}/items/${v1Item.id}/versions`, {
        headers: { Authorization: `Bearer ${h.ownerToken}` },
      });
      expect(itemVersionsRes.status).toBe(200);
      const itemVersionsBody = await itemVersionsRes.json() as { versions: Array<{ version: number }> };
      expect(itemVersionsBody.versions.map((v) => v.version)).toEqual([3, 2, 1]);

      const revertRes = await h.app.request("/v1/files/revert", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/notes.txt", version: 1 }),
      });
      expect(revertRes.status).toBe(200);
      const revertBody = await revertRes.json() as { status: string; revision: number; item: { version: number; objectKey: string; sizeBytes: number } };
      expect(revertBody.status).toBe("committed");
      expect(revertBody.item.version).toBe(4);
      expect(revertBody.item.objectKey).toBe(v1Item.objectKey);
      expect(revertBody.item.sizeBytes).toBe(11);

      const contentRes = await h.app.request("/v1/files/content?path=/notes.txt&redirect=false", { headers: h.scopedAuth });
      expect(contentRes.status).toBe(200);
      const contentBody = await contentRes.json() as { url: string; item: { objectKey: string } };
      expect(contentBody.url).toContain(v1Item.objectKey);
      expect(new TextDecoder().decode(h.objectStore.objects.get(contentBody.item.objectKey))).toBe("version-one");

      await h.app.request("/v1/branches", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "feature-revert" }),
      });

      await h.app.request("/v1/files/content?path=/notes.txt&branch=main", {
        method: "PUT",
        headers: { ...h.scopedAuth, "Content-Type": "text/plain" },
        body: "main-v5-after-fork",
      });

      const branchVersionsRes = await h.app.request("/v1/files/versions?path=/notes.txt&branch=feature-revert", { headers: h.scopedAuth });
      const branchVersions = await branchVersionsRes.json() as { versions: Array<{ version: number }> };
      expect(branchVersions.versions.map((v) => v.version)).toEqual([4, 3, 2, 1]);

      const branchRevertRes = await h.app.request("/v1/files/revert", {
        method: "POST",
        headers: { ...h.scopedAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/notes.txt", version: 2, branch: "feature-revert" }),
      });
      expect(branchRevertRes.status).toBe(200);
      const branchRevertBody = await branchRevertRes.json() as { item: { version: number; sizeBytes: number; objectKey: string } };
      expect(branchRevertBody.item.version).toBe(5);
      expect(branchRevertBody.item.sizeBytes).toBe(18);
      expect(new TextDecoder().decode(h.objectStore.objects.get(branchRevertBody.item.objectKey))).toBe("version-two-longer");

      const mainCheck = await h.app.request("/v1/files/stat?path=/notes.txt&branch=main", { headers: h.scopedAuth });
      const mainCheckBody = await mainCheck.json() as { item: { objectKey: string } };
      expect(new TextDecoder().decode(h.objectStore.objects.get(mainCheckBody.item.objectKey))).toBe("main-v5-after-fork");
    } finally {
      await h.close();
    }
  });
});
