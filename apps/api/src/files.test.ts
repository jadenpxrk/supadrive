import { describe, expect, it } from "vitest";

import type { FileProviderPush } from "./services/file-provider-push.js";
import { importLegacyItems } from "./store/memory-account-store.js";
import { authorizedObjectIdentity } from "./routes/app-helpers.js";
import { FakeFileSpaceObjectStore, createFixture, patchJSON, postJSON, testConfig } from "./files-test-helpers.js";

describe("filespace mutations", () => {
  it("does not authorize folder-only downloads from an unfiltered legacy manifest", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({ schemaVersion: 1, workspace: "Test Workspace", files: [{
      fileID: "legacy-private", path: "Private/clip.txt", logicalSizeBytes: 4,
      modifiedTime: "2026-08-13T12:00:00.000Z", key: "objects/private",
    }] }));
    const fixture = await createFixture(objectStore);
    const scope = { teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z"), storage: testConfig.storage, minAccess: "read" as const };
    const context = await fixture.store.storageGrantContext(scope);
    await expect(authorizedObjectIdentity(objectStore, fixture.store, context, scope, "objects/private")).resolves.toEqual({});
    await expect(authorizedObjectIdentity(objectStore, fixture.store, { ...context, fullSpaceAccess: false }, scope, "objects/private"))
      .rejects.toThrow("object download is not authorized");
  });

  it("registers a File Provider PushKit token and notifies another device after commit", async () => {
    const sent: FileProviderPush[] = [];
    const fixture = await createFixture(
      new FakeFileSpaceObjectStore(),
      undefined,
      undefined,
      { async send(push) { sent.push(push); } },
    );
    const registered = await postJSON(fixture.app, `${fixture.basePath}/push-tokens`, {
      deviceID: "iphone-test",
      pushToken: "ab".repeat(32),
      environment: "sandbox",
    }, fixture.secondaryToken);
    expect(registered.status, await registered.clone().text()).toBe(200);

    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test",
      idempotencyKey: "push-folder",
      baseRevision: 0,
      kind: "folder",
      name: "Push Folder",
    }, fixture.token);

    expect(sent).toEqual([{
      token: "ab".repeat(32),
      environment: "sandbox",
      domainID: fixture.fileSpaceID,
    }]);
  });

  it("streams the current committed Space revision to authenticated clients", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const unauthorized = await fixture.app.request(`${fixture.basePath}/events?after=0`);
    expect(unauthorized.status).toBe(401);

    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test",
      idempotencyKey: "event-folder",
      baseRevision: 0,
      kind: "folder",
      name: "Event Folder",
    }, fixture.token);

    const controller = new AbortController();
    const response = await fixture.app.request(`${fixture.basePath}/events?after=0`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const chunk = await response.body?.getReader().read();
    controller.abort();
    const text = new TextDecoder().decode(chunk?.value);
    expect(text).toContain("event: revision");
    expect(text).toContain("id: 1");
    expect(text).toContain(`\"fileSpaceID\":\"${fixture.fileSpaceID}\"`);
    expect(text).toContain("\"revision\":1");
  });

  it("creates a folder as one revision and publishes a compatible control manifest", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);

    const response = await postJSON(
      fixture.app,
      `${fixture.basePath}/items`,
      {
        deviceID: "ios-test",
        idempotencyKey: "create-folder-documents",
        baseRevision: 0,
        kind: "folder",
        name: "Documents",
      },
      fixture.token,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      status: "committed",
      revision: 1,
      item: {
        kind: "folder",
        name: "Documents",
        parentItemID: null,
        version: 1,
      },
    });
    expect(objectStore.published).toHaveLength(0);
    const manifest = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as Record<string, unknown>;
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      workspace: "Test Workspace",
      revision: 1,
      files: [],
      directories: [{ path: "Documents" }],
    });
  });

  it("preserves legacy progressive files when the first server mutation publishes the manifest", async () => {
    const legacyChunks = [{ index: 0, offset: 0, length: 8, key: "chunks/file-1/0", status: "available" }];
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({
      schemaVersion: 1,
      workspace: "Test Workspace",
      files: [{
        fileID: "legacy-file-1",
        path: "Media/clip.mov",
        logicalSizeBytes: 8,
        modifiedTime: "2026-08-12T12:00:00.000Z",
        workspace: "Test Workspace",
        source: "Mac mini",
        type: "video/quicktime",
        bucket: "legacy-bucket",
        region: "ca-central-1",
        key: "legacy/direct-file",
        uploadStatus: "progressive",
        chunks: legacyChunks,
      }],
    }));
    const fixture = await createFixture(objectStore);

    const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test",
      idempotencyKey: "create-folder-documents",
      baseRevision: 0,
      kind: "folder",
      name: "Documents",
    }, fixture.token);

    expect(response.status).toBe(201);
    expect(objectStore.published).toHaveLength(0);
    const published = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { files: unknown[]; directories: unknown[] };
    expect(published.files).toContainEqual(expect.objectContaining({
      fileID: expect.stringContaining("legacy_file_") as string,
      version: 1,
      path: "Media/clip.mov",
      key: "legacy/direct-file",
      uploadStatus: "progressive",
      chunks: legacyChunks,
    }));
    expect(published.directories).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "Media" }),
      expect.objectContaining({ path: "Documents" }),
    ]));
  });

  it("upgrades inferred legacy directories with stable item IDs when changes are first requested", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({
      schemaVersion: 1,
      workspace: "Test Workspace",
      files: [{
        fileID: "legacy-file-1", path: "Projects/Current/notes.txt", logicalSizeBytes: 4,
        modifiedTime: "2026-08-12T12:00:00.000Z", key: "objects/notes.txt",
      }],
    }));
    const fixture = await createFixture(objectStore);

    const response = await fixture.app.request(`${fixture.basePath}/changes?after=0`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });

    expect(response.status).toBe(200);
    expect(objectStore.published).toHaveLength(0);
    const manifest = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { directories: Array<{ itemID: string; version: number; path: string }> };
    expect(manifest.directories).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "Projects", itemID: expect.any(String) as string, version: 1 }),
      expect.objectContaining({ path: "Projects/Current", itemID: expect.any(String) as string, version: 1 }),
    ]));
  });

  it("uploads and finalizes a new file once, exposes its change, and rejects stale or unauthorized writes", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const createBody = {
      deviceID: "ios-test", idempotencyKey: "create-report", baseRevision: 0,
      kind: "file", name: "Report.pdf", contentType: "application/pdf", sizeBytes: 42,
    };

    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, createBody, fixture.token);
    expect(prepared.status).toBe(201);
    const pending = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string; method: string } };
    expect(pending.upload).toMatchObject({ method: "PUT", objectKey: expect.stringContaining("uploads/") as string });
    expect(pending.upload).toMatchObject({ headers: { "Content-Type": "application/pdf", "Content-Length": "42" } });
    expect(objectStore.published).toHaveLength(0);
    expect(await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json()).toMatchObject({
      revision: 1,
      files: [],
    });
    const replay = await postJSON(fixture.app, `${fixture.basePath}/items`, createBody, fixture.token);
    expect((await replay.json() as { upload: { id: string } }).upload.id).toBe(pending.upload.id);

    objectStore.uploadedSizes.set(pending.upload.objectKey, 42);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finalize-report", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(200);
    await expect(finalized.json()).resolves.toMatchObject({ revision: 2, item: { id: pending.item.id, version: 1 } });
    expect(objectStore.published).toHaveLength(0);

    const changes = await fixture.app.request(`${fixture.basePath}/changes?after=0`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(changes.json()).resolves.toMatchObject({
      revision: 2, hasMore: false,
      changes: [
        { revision: 1, operation: "upsert", itemID: pending.item.id },
        { revision: 2, operation: "upsert", itemID: pending.item.id },
      ],
    });
    const stale = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "stale-folder", baseRevision: 0, kind: "folder", name: "Stale",
    }, fixture.token);
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ error: "version conflict", currentRevision: 2 });
    const wrongDevice = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "other-device", idempotencyKey: "wrong-device", baseRevision: 1, kind: "folder", name: "Private",
    }, fixture.token);
    expect(wrongDevice.status).toBe(403);
  });

  it("verifies upload length before committing file content", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "create-video", baseRevision: 0,
      kind: "file", name: "video.mov", sizeBytes: 100,
    }, fixture.token);
    const pending = await prepared.json() as { upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 99);

    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finalize-video", baseRevision: 0,
    }, fixture.token);

    expect(finalized.status).toBe(409);
    expect(objectStore.published).toHaveLength(0);
    expect(await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json()).toMatchObject({
      files: [],
    });
  });

  it("replaces content, renames and moves an item, then deletes it with ordered changes", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const folderResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "folder", baseRevision: 0, kind: "folder", name: "Archive",
    }, fixture.token);
    const folder = (await folderResponse.json() as { item: { id: string } }).item;
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "file", baseRevision: 1, kind: "file", name: "draft.txt", sizeBytes: 3,
    }, fixture.token);
    const pending = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 3);
    const createdResponse = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish-file", baseRevision: 2,
    }, fixture.token);
    const created = (await createdResponse.json() as { item: { id: string; version: number } }).item;

    const replacePrepared = await postJSON(fixture.app, `${fixture.basePath}/items/${created.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "replace", baseRevision: 3, baseVersion: 1, sizeBytes: 7,
      name: "replaced.txt", parentItemID: folder.id,
    }, fixture.token);
    const replacement = await replacePrepared.json() as { upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(replacement.upload.objectKey, 7);
    const replaced = await postJSON(fixture.app, `${fixture.basePath}/uploads/${replacement.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish-replace", baseRevision: 3,
    }, fixture.token);
    await expect(replaced.json()).resolves.toMatchObject({ revision: 4, item: { version: 2, sizeBytes: 7, name: "replaced.txt", parentItemID: folder.id } });

    const moved = await patchJSON(fixture.app, `${fixture.basePath}/items/${created.id}`, {
      deviceID: "ios-test", idempotencyKey: "move", baseRevision: 4, baseVersion: 2,
      name: "final.txt", parentItemID: folder.id,
    }, fixture.token);
    await expect(moved.json()).resolves.toMatchObject({ revision: 5, item: { version: 3, name: "final.txt", parentItemID: folder.id } });
    const deleted = await postJSON(fixture.app, `${fixture.basePath}/items/${created.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "delete", baseRevision: 5, baseVersion: 3,
    }, fixture.token);
    await expect(deleted.json()).resolves.toEqual({ status: "committed", itemID: created.id, revision: 6 });
    const changes = await fixture.app.request(`${fixture.basePath}/changes?after=3&limit=10`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(changes.json()).resolves.toMatchObject({
      revision: 6,
      changes: [
        { revision: 4, operation: "upsert" },
        { revision: 5, operation: "upsert" },
        { revision: 6, operation: "delete" },
      ],
    });
  });

  it("rejects deletion of a non-empty folder", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const parentResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "parent", baseRevision: 0, kind: "folder", name: "Parent",
    }, fixture.token);
    const parent = (await parentResponse.json() as { item: { id: string; version: number } }).item;
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "child", baseRevision: 1, kind: "folder", parentItemID: parent.id, name: "Child",
    }, fixture.token);
    const deleted = await postJSON(fixture.app, `${fixture.basePath}/items/${parent.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "delete-parent", baseRevision: 2, baseVersion: parent.version,
    }, fixture.token);
    expect(deleted.status).toBe(409);
  });

  it("trashes deleted items, restores them, and hard-deletes on empty trash", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const folderResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "folder", baseRevision: 0, kind: "folder", name: "Docs",
    }, fixture.token);
    const folder = (await folderResponse.json() as { item: { id: string; version: number } }).item;

    await expect((await postJSON(fixture.app, `${fixture.basePath}/items/${folder.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "trash-folder", baseRevision: 1, baseVersion: folder.version,
    }, fixture.token)).json()).resolves.toEqual({ status: "committed", itemID: folder.id, revision: 2 });

    await expect(fixture.storeSnapshot!()).resolves.toMatchObject({ items: [] });
    const trash = await fixture.app.request(`${fixture.basePath}/trash`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(trash.json()).resolves.toMatchObject({
      revision: 2,
      items: [{ id: folder.id, name: "Docs", deletedAt: "2026-08-13T12:00:00.000Z" }],
    });

    const restored = await postJSON(fixture.app, `${fixture.basePath}/items/${folder.id}/restore`, {
      deviceID: "ios-test", idempotencyKey: "restore-folder", baseRevision: 2, baseVersion: folder.version,
    }, fixture.token);
    const restoredBody = await restored.json() as { status: string; revision: number; item: { id: string; version: number; deletedAt?: string } };
    expect(restoredBody).toMatchObject({ status: "committed", revision: 3, item: { id: folder.id, version: 2 } });
    expect(restoredBody.item.deletedAt).toBeUndefined();
    await expect(fixture.storeSnapshot!()).resolves.toMatchObject({ items: [{ id: folder.id }] });

    await postJSON(fixture.app, `${fixture.basePath}/items/${folder.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "trash-again", baseRevision: 3, baseVersion: 2,
    }, fixture.token);
    const emptied = await postJSON(fixture.app, `${fixture.basePath}/trash/empty`, {}, fixture.token);
    await expect(emptied.json()).resolves.toEqual({ removed: 1 });
    const emptyTrash = await fixture.app.request(`${fixture.basePath}/trash`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(emptyTrash.json()).resolves.toMatchObject({ items: [] });
    const restoreGone = await postJSON(fixture.app, `${fixture.basePath}/items/${folder.id}/restore`, {
      deviceID: "ios-test", idempotencyKey: "restore-gone", baseRevision: 4, baseVersion: 2,
    }, fixture.token);
    expect(restoreGone.status).toBe(404);
  });

  it("lets a live item reuse a trashed name and rejects restoring over it", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const firstResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "first", baseRevision: 0, kind: "folder", name: "Docs",
    }, fixture.token);
    const first = (await firstResponse.json() as { item: { id: string; version: number } }).item;
    await postJSON(fixture.app, `${fixture.basePath}/items/${first.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "trash-first", baseRevision: 1, baseVersion: first.version,
    }, fixture.token);

    const replacement = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "second", baseRevision: 2, kind: "folder", name: "Docs",
    }, fixture.token);
    expect(replacement.status).toBe(201);

    const collided = await postJSON(fixture.app, `${fixture.basePath}/items/${first.id}/restore`, {
      deviceID: "ios-test", idempotencyKey: "restore-collision", baseRevision: 3, baseVersion: first.version,
    }, fixture.token);
    expect(collided.status).toBe(409);
  });

  it("finalizes after an unrelated commit and replays a committed finalize without another object check", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "prepare", baseRevision: 0, kind: "file", name: "late.txt", sizeBytes: 4,
    }, fixture.token);
    const pending = await prepared.json() as { upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "unrelated", baseRevision: 1, kind: "folder", name: "Other",
    }, fixture.token);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(200);
    await expect(finalized.json()).resolves.toMatchObject({ revision: 3 });
    expect(objectStore.verifications).toBe(1);
    const retried = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish", baseRevision: 0,
    }, fixture.token);
    expect(retried.status).toBe(200);
    await expect(retried.json()).resolves.toMatchObject({ revision: 3 });
    expect(objectStore.verifications).toBe(1);
    const fullRetry = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "prepare", baseRevision: 0, kind: "file", name: "late.txt", sizeBytes: 4,
    }, fixture.token);
    expect(fullRetry.status).toBe(201);
    await expect(fullRetry.json()).resolves.toMatchObject({ status: "committed", revision: 3 });
  });

  it("rejects moving a folder below its descendant", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const parentResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "cycle-parent", baseRevision: 0, kind: "folder", name: "Parent",
    }, fixture.token);
    const parent = (await parentResponse.json() as { item: { id: string; version: number } }).item;
    const childResponse = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "cycle-child", baseRevision: 1, kind: "folder", parentItemID: parent.id, name: "Child",
    }, fixture.token);
    const child = (await childResponse.json() as { item: { id: string } }).item;
    const moved = await patchJSON(fixture.app, `${fixture.basePath}/items/${parent.id}`, {
      deviceID: "ios-test", idempotencyKey: "cycle-move", baseRevision: 2, baseVersion: 1, parentItemID: child.id,
    }, fixture.token);
    expect(moved.status).toBe(409);
  });

  it("atomically initializes a brand-new empty filespace before its first mutation", async () => {
    const objectStore = new FakeFileSpaceObjectStore(null);
    const fixture = await createFixture(objectStore);
    const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "not-ready", baseRevision: 0, kind: "folder", name: "Documents",
    }, fixture.token);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ revision: 1 });
    expect(objectStore.published).toHaveLength(0);
    expect(await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json()).toMatchObject({ revision: 1 });
  });

  it("leaves the store unbootstrapped when the legacy control fence loses a race", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    objectStore.failClaim = true;
    const fixture = await createFixture(objectStore);
    const body = { deviceID: "ios-test", idempotencyKey: "race", baseRevision: 0, kind: "folder", name: "Documents" };
    const failed = await postJSON(fixture.app, `${fixture.basePath}/items`, body, fixture.token);
    expect(failed.status).toBe(503);
    expect(fixture.storeSnapshot).toBeDefined();
    await expect(fixture.storeSnapshot!()).resolves.toMatchObject({ revision: 0, items: [] });
    objectStore.failClaim = false;
    const retried = await postJSON(fixture.app, `${fixture.basePath}/items`, body, fixture.token);
    expect(retried.status).toBe(201);
    await expect(retried.json()).resolves.toMatchObject({ revision: 1 });
  });

  it("rejects idempotency keys reused with a different create payload", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "same-key", baseRevision: 0, kind: "folder", name: "One",
    }, fixture.token);
    const mismatch = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "same-key", baseRevision: 1, kind: "folder", name: "Two",
    }, fixture.token);
    expect(mismatch.status).toBe(409);
    await expect(mismatch.json()).resolves.toMatchObject({ code: "idempotency_mismatch" });
  });

  it("scopes generated legacy IDs to the filespace", () => {
    const manifest = { files: [{ path: "same.txt", logicalSizeBytes: 1, modifiedTime: "2026-08-12T12:00:00.000Z" }] };
    const first = importLegacyItems("filespace-one", manifest, () => {});
    const second = importLegacyItems("filespace-two", manifest, () => {});
    expect(first[0]?.id).not.toBe(second[0]?.id);
  });

  it("scopes reused explicit legacy IDs to the filespace", () => {
    const manifest = { files: [{ fileID: "shared-explicit-id", path: "same.txt", logicalSizeBytes: 1, modifiedTime: "2026-08-12T12:00:00.000Z" }] };
    const first = importLegacyItems("filespace-one", manifest, () => {});
    const second = importLegacyItems("filespace-two", manifest, () => {});
    expect(first[0]?.id).not.toBe(second[0]?.id);
  });

  it("serializes concurrent publications so an older revision cannot overwrite a newer one", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    objectStore.blockRevision = 1;
    const fixture = await createFixture(objectStore);
    const scope = {
      teamID: fixture.teamID,
      workspaceID: fixture.workspaceID,
      fileSpaceID: fixture.fileSpaceID,
      token: fixture.token,
      now: new Date("2026-08-13T12:00:00.000Z"),
      storage: testConfig.storage,
      minAccess: "read" as const,
    };
    const grantContext = await fixture.store.storageGrantContext(scope);
    const { publishControlManifest } = await import("./routes/app-helpers.js");
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "first", baseRevision: 0, kind: "folder", name: "First",
    }, fixture.token);
    const blocked = objectStore.waitUntilBlocked();
    const first = publishControlManifest(objectStore, fixture.store, grantContext, scope);
    await blocked;
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "second", baseRevision: 1, kind: "folder", name: "Second",
    }, fixture.token);
    const second = publishControlManifest(objectStore, fixture.store, grantContext, scope);
    objectStore.releaseBlockedPublication();
    await Promise.all([first, second]);
    expect(objectStore.published.map((entry) => entry.revision)).toEqual([1, 2]);
  });

  it("uses item versions for metadata changes when unrelated namespace revisions advanced", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const first = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "versioned", baseRevision: 0, kind: "folder", name: "Versioned",
    }, fixture.token);
    const item = (await first.json() as { item: { id: string } }).item;
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "unrelated-version", baseRevision: 1, kind: "folder", name: "Unrelated",
    }, fixture.token);
    const updated = await patchJSON(fixture.app, `${fixture.basePath}/items/${item.id}`, {
      deviceID: "ios-test", idempotencyKey: "versioned-update", baseRevision: 1, baseVersion: 1, name: "Still Valid",
    }, fixture.token);
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({ revision: 3, item: { version: 2, name: "Still Valid" } });
  });

  it("authorizes only current committed objects and revokes access after logical deletion", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "download-file", baseRevision: 0, kind: "file", name: "safe.txt", sizeBytes: 4,
    }, fixture.token);
    const pending = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "download-finalize", baseRevision: 0,
    }, fixture.token);
    const item = (await finalized.json() as { item: { id: string; version: number } }).item;
    const relativePath = pending.upload.objectKey.slice(fixture.objectPrefix.length + 1);
    const grantBody = {
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: "ios-test", target: "object", operation: "download", relativePath,
    };
    expect((await postJSON(fixture.app, "/v1/storage/grants", grantBody, fixture.token)).status).toBe(200);
    await postJSON(fixture.app, `${fixture.basePath}/items/${item.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "download-delete", baseRevision: 1, baseVersion: item.version,
    }, fixture.token);
    const revoked = await postJSON(fixture.app, "/v1/storage/grants", grantBody, fixture.token);
    expect(revoked.status).toBe(403);
    await expect(revoked.json()).resolves.toMatchObject({ code: "download_not_authorized" });
    expect(objectStore.deleted).toEqual([]);

    const emptied = await postJSON(fixture.app, `${fixture.basePath}/trash/empty`, {}, fixture.token);
    expect(emptied.status).toBe(200);
    expect(objectStore.deleted).toEqual([{ objectKey: pending.upload.objectKey, versionID: "test-version" }]);
  });

  it("rejects a finalize idempotency key reused for another upload", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepare = async (name: string, key: string, baseRevision: number) => {
      const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
        deviceID: "ios-test", idempotencyKey: key, baseRevision, kind: "file", name, sizeBytes: 1,
      }, fixture.token);
      return await response.json() as { upload: { id: string; objectKey: string } };
    };
    const first = await prepare("first.txt", "prepare-first", 0);
    const second = await prepare("second.txt", "prepare-second", 1);
    objectStore.uploadedSizes.set(first.upload.objectKey, 1);
    objectStore.uploadedSizes.set(second.upload.objectKey, 1);
    await postJSON(fixture.app, `${fixture.basePath}/uploads/${first.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "same-finalize", baseRevision: 0,
    }, fixture.token);
    const mismatch = await postJSON(fixture.app, `${fixture.basePath}/uploads/${second.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "same-finalize", baseRevision: 0,
    }, fixture.token);
    expect(mismatch.status).toBe(409);
    await expect(mismatch.json()).resolves.toMatchObject({ code: "idempotency_mismatch" });
  });

  it("rejects update and delete idempotency keys reused for another resource", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const createFolder = async (name: string, key: string, revision: number) => {
      const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
        deviceID: "ios-test", idempotencyKey: key, baseRevision: revision, kind: "folder", name,
      }, fixture.token);
      return (await response.json() as { item: { id: string; version: number } }).item;
    };
    const first = await createFolder("First", "create-first-mismatch", 0);
    const second = await createFolder("Second", "create-second-mismatch", 1);
    await patchJSON(fixture.app, `${fixture.basePath}/items/${first.id}`, {
      deviceID: "ios-test", idempotencyKey: "same-update", baseRevision: 2, baseVersion: 1, name: "First Updated",
    }, fixture.token);
    const updateMismatch = await patchJSON(fixture.app, `${fixture.basePath}/items/${second.id}`, {
      deviceID: "ios-test", idempotencyKey: "same-update", baseRevision: 3, baseVersion: 1, name: "Second Updated",
    }, fixture.token);
    expect(updateMismatch.status).toBe(409);
    await expect(updateMismatch.json()).resolves.toMatchObject({ code: "idempotency_mismatch" });
    await postJSON(fixture.app, `${fixture.basePath}/items/${first.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "same-delete", baseRevision: 3, baseVersion: 2,
    }, fixture.token);
    const deleteMismatch = await postJSON(fixture.app, `${fixture.basePath}/items/${second.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "same-delete", baseRevision: 4, baseVersion: 1,
    }, fixture.token);
    expect(deleteMismatch.status).toBe(409);
    await expect(deleteMismatch.json()).resolves.toMatchObject({ code: "idempotency_mismatch" });
  });

  it("publishes a bounded priority manifest to the server-owned key", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({ schemaVersion: 1, workspace: "Test Workspace", files: [{
      fileID: "priority-file", path: "movie.mov", logicalSizeBytes: 4, modifiedTime: "2026-08-13T12:00:00.000Z",
      key: "objects/movie", chunks: [{ index: 0, offset: 0, length: 4, key: "chunks/movie/0", status: "available" }],
    }] }));
    const fixture = await createFixture(objectStore);
    await fixture.app.request(`${fixture.basePath}/changes?after=0`, { headers: { Authorization: `Bearer ${fixture.token}` } });
    const control = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { files: Array<{ fileID: string }> };
    const fileID = control.files[0]!.fileID;
    const response = await fixture.app.request(`${fixture.basePath}/priority-requests`, {
      method: "POST",
      headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceID: "ios-test", idempotencyKey: "priority-one",
        request: { requestID: "priority-request", fileID, path: "movie.mov", requestedOffset: 0, requestedLength: 4,
          chunks: [{ index: 0, offset: 0, length: 4, key: "chunks/movie/0" }], requestingDeviceID: "ios-test", createdAt: "2026-08-13T12:00:00.000Z" },
      }),
    });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ status: "accepted", idempotencyKey: "priority-one", requestID: "priority-request" });
    expect(objectStore.published.at(-1)?.objectKey).toContain("priority.json");
  });

  it("merges concurrent priority requests without replacing the shared manifest", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({ schemaVersion: 1, workspace: "Test Workspace", files: [{
      fileID: "priority-file", path: "movie.mov", logicalSizeBytes: 8, modifiedTime: "2026-08-13T12:00:00.000Z",
      key: "objects/movie", chunks: [
        { index: 0, offset: 0, length: 4, key: "chunks/movie/0", status: "available" },
        { index: 1, offset: 4, length: 4, key: "chunks/movie/1", status: "available" },
      ],
    }] }));
    const fixture = await createFixture(objectStore);
    await fixture.app.request(`${fixture.basePath}/changes?after=0`, { headers: { Authorization: `Bearer ${fixture.token}` } });
    const fileID = (await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { files: Array<{ fileID: string }> }).files[0]!.fileID;
    const send = (index: number) => fixture.app.request(`${fixture.basePath}/priority-requests`, {
      method: "POST", headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ deviceID: "ios-test", idempotencyKey: `priority-${index}`, request: {
        requestID: `request-${index}`, fileID, path: "movie.mov", requestedOffset: index * 4, requestedLength: 4,
        chunks: [{ index, offset: index * 4, length: 4, key: `chunks/movie/${index}` }],
        requestingDeviceID: "ios-test", createdAt: "2026-08-13T12:00:00.000Z",
      } }),
    });
    const responses = await Promise.all([send(0), send(1)]);
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(objectStore.priorityRequests.map((request) => (request as { requestID: string }).requestID).sort()).toEqual(["request-0", "request-1"]);
  });

  it("reserves the existing team quota across pending uploads", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const size = 60_000_000_000;
    const first = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "quota-first", baseRevision: 0, kind: "file", name: "first.bin", sizeBytes: size,
    }, fixture.token);
    expect(first.status).toBe(201);
    const second = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "quota-second", baseRevision: 1, kind: "file", name: "second.bin", sizeBytes: size,
    }, fixture.token);
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toMatchObject({ code: "quota_exceeded" });
  });

  it("serializes concurrent memory mutations before checking the base revision", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const [first, second] = await Promise.all([
      postJSON(fixture.app, `${fixture.basePath}/items`, {
        deviceID: "ios-test", idempotencyKey: "revision-first", baseRevision: 0, kind: "folder", name: "First",
      }, fixture.token),
      postJSON(fixture.app, `${fixture.basePath}/items`, {
        deviceID: "ios-test", idempotencyKey: "revision-second", baseRevision: 0, kind: "folder", name: "Second",
      }, fixture.token),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const rejected = first.status === 409 ? first : second;
    await expect(rejected.json()).resolves.toMatchObject({ code: "revision_conflict", currentRevision: 1 });
    await expect(fixture.storeSnapshot!()).resolves.toMatchObject({ revision: 1, items: [{ kind: "folder" }] });
  });

  it("refreshes an expired idempotent prepare with the same upload identity", async () => {
    let currentTime = new Date("2026-08-13T12:00:00.000Z");
    const fixture = await createFixture(new FakeFileSpaceObjectStore(), () => currentTime);
    const body = { deviceID: "ios-test", idempotencyKey: "expiring", baseRevision: 0, kind: "file", name: "large.bin", sizeBytes: 4 };
    const first = await postJSON(fixture.app, `${fixture.basePath}/items`, body, fixture.token);
    const original = await first.json() as { upload: { id: string; objectKey: string; expiresAt: string } };
    currentTime = new Date("2026-08-13T12:16:00.000Z");
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "cleanup-trigger", baseRevision: 0, kind: "file", name: "other.bin", sizeBytes: 1,
    }, fixture.token);
    const replay = await postJSON(fixture.app, `${fixture.basePath}/items`, body, fixture.token);
    const refreshed = await replay.json() as { upload: { id: string; objectKey: string; expiresAt: string } };
    expect(refreshed.upload.id).toBe(original.upload.id);
    expect(refreshed.upload.objectKey).toBe(original.upload.objectKey);
    expect(Date.parse(refreshed.upload.expiresAt)).toBeGreaterThan(Date.parse(original.upload.expiresAt));
    const objectStore = fixture.objectStore!;
    objectStore.uploadedSizes.set(refreshed.upload.objectKey, 4);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${refreshed.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish-refreshed", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(200);
  });

  it("rejects expired prepare replay when another upload consumed its released quota", async () => {
    let currentTime = new Date("2026-08-13T12:00:00.000Z");
    const fixture = await createFixture(new FakeFileSpaceObjectStore(), () => currentTime);
    const expiredBody = {
      deviceID: "ios-test", idempotencyKey: "expired-reservation", baseRevision: 0,
      kind: "file", name: "expired.bin", sizeBytes: 20_000_000_000,
    };
    const first = await postJSON(fixture.app, `${fixture.basePath}/items`, expiredBody, fixture.token);
    const expired = await first.json() as { upload: { id: string } };
    currentTime = new Date("2026-08-13T12:16:00.000Z");
    const replacement = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "replacement-reservation", baseRevision: 1,
      kind: "file", name: "replacement.bin", sizeBytes: 90_000_000_000,
    }, fixture.token);
    expect(replacement.status).toBe(201);

    const replay = await postJSON(fixture.app, `${fixture.basePath}/items`, expiredBody, fixture.token);
    expect(replay.status).toBe(409);
    await expect(replay.json()).resolves.toMatchObject({ code: "quota_exceeded" });
    const finalize = await postJSON(fixture.app, `${fixture.basePath}/uploads/${expired.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "cannot-finalize-expired", baseRevision: 0,
    }, fixture.token);
    expect(finalize.status).toBe(404);
  });

  it("allows only capped deprecated legacy uploads while cutover compatibility is enabled", async () => {
    const fixture = await createFixture(
      new FakeFileSpaceObjectStore(),
      () => new Date("2026-08-13T12:00:00.000Z"),
      { ...testConfig, allowLegacyStorageUploads: true },
    );
    const grant = await postJSON(fixture.app, "/v1/storage/grants", {
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: "ios-test", target: "object", operation: "upload", relativePath: "legacy/file.bin",
      expiresInSeconds: 3600,
    }, fixture.token);
    expect(grant.status).toBe(200);
    expect(grant.headers.get("Deprecation")).toBe("true");
    expect(grant.headers.get("Warning")).toContain("Legacy storage uploads are deprecated");
    await expect(grant.json()).resolves.toMatchObject({ expiresAt: "2026-08-13T12:01:00.000Z" });

    const mutation = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "blocked-by-cutover", baseRevision: 0,
      kind: "folder", name: "Blocked",
    }, fixture.token);
    expect(mutation.status).toBe(503);
    await expect(mutation.json()).resolves.toMatchObject({ code: "cutover_pending" });
    expect(fixture.objectStore?.published).toHaveLength(0);

    const priority = await postJSON(fixture.app, `${fixture.basePath}/priority-requests`, {}, fixture.token);
    expect(priority.status).toBe(503);
    await expect(priority.json()).resolves.toMatchObject({ code: "cutover_pending" });
  });

  it("initializes an empty filespace once when first mutations compete", async () => {
    const objectStore = new FakeFileSpaceObjectStore(null);
    const fixture = await createFixture(objectStore);
    const responses = await Promise.all([
      postJSON(fixture.app, `${fixture.basePath}/items`, { deviceID: "ios-test", idempotencyKey: "init-a", baseRevision: 0, kind: "folder", name: "A" }, fixture.token),
      postJSON(fixture.app, `${fixture.basePath}/items`, { deviceID: "ios-test", idempotencyKey: "init-b", baseRevision: 0, kind: "folder", name: "B" }, fixture.token),
    ]);
    expect(responses.some((response) => response.status === 201)).toBe(true);
    expect(objectStore.initializeCount).toBe(1);
  });
});

describe("progressive uploads", () => {
  type ProgressivePrepare = {
    status: string;
    revision: number;
    item: { id: string; version: number; objectKey: string; uploadStatus: string; chunkSizeBytes: number; chunks: unknown[] };
    upload: { id: string; objectKey: string; expectedSizeBytes: number; chunkSizeBytes: number; chunkCount: number; expiresAt: string };
  };

  async function prepareProgressive(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    body: Record<string, unknown>,
  ): Promise<ProgressivePrepare> {
    const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "progressive-create", baseRevision: 0,
      kind: "file", name: "movie.mp4", contentType: "video/mp4", sizeBytes: 10, chunkSizeBytes: 4,
      ...body,
    }, fixture.token);
    expect(response.status, await response.clone().text()).toBe(201);
    return await response.json() as ProgressivePrepare;
  }

  it("commits a visible uploading item with stable metadata before any chunk arrives", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, {});

    expect(prepared).toMatchObject({
      status: "uploading",
      revision: 1,
      item: { version: 1, uploadStatus: "uploading", chunkSizeBytes: 4, chunks: [] },
      upload: { expectedSizeBytes: 10, chunkSizeBytes: 4, chunkCount: 3 },
    });
    expect(prepared.item.objectKey).toBe(prepared.upload.objectKey);

    const changes = await fixture.app.request(`${fixture.basePath}/changes?after=0`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(changes.json()).resolves.toMatchObject({
      revision: 1,
      changes: [{ revision: 1, operation: "upsert", itemID: prepared.item.id, item: { uploadStatus: "uploading" } }],
    });
    expect(objectStore.published).toHaveLength(0);
    expect(await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json()).toMatchObject({
      revision: 1,
      files: [{
        fileID: prepared.item.id,
        path: "movie.mp4",
        logicalSizeBytes: 10,
        uploadStatus: "uploading",
        chunkSizeBytes: 4,
        chunks: [],
        key: prepared.upload.objectKey,
      }],
    });

    const replay = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "progressive-create", baseRevision: 0,
      kind: "file", name: "movie.mp4", contentType: "video/mp4", sizeBytes: 10, chunkSizeBytes: 4,
    }, fixture.token);
    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toMatchObject({ status: "uploading", revision: 1, upload: { id: prepared.upload.id } });
  });

  it("issues immutable per-chunk grants and rejects malformed or unauthorized chunk requests", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, {});

    const grant = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks`, {
      deviceID: "ios-test", index: 2,
    }, fixture.token);
    expect(grant.status).toBe(200);
    await expect(grant.json()).resolves.toMatchObject({
      uploadID: prepared.upload.id,
      chunk: { index: 2, offset: 8, length: 2 },
      method: "PUT",
      objectKey: `${prepared.upload.objectKey}.chunk-000002`,
      headers: { "Content-Type": "video/mp4", "Content-Length": "2" },
    });

    const outOfRange = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks`, {
      deviceID: "ios-test", index: 3,
    }, fixture.token);
    expect(outOfRange.status).toBe(409);
    await expect(outOfRange.json()).resolves.toMatchObject({ code: "invalid_chunk_request" });

    const wrongDevice = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks`, {
      deviceID: "other-device", index: 0,
    }, fixture.token);
    expect(wrongDevice.status).toBe(403);

    const missingUpload = await postJSON(fixture.app, `${fixture.basePath}/uploads/upload_missing/chunks`, {
      deviceID: "ios-test", index: 0,
    }, fixture.token);
    expect(missingUpload.status).toBe(404);

    const negative = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks`, {
      deviceID: "ios-test", index: -1,
    }, fixture.token);
    expect(negative.status).toBe(400);

    const completeGrantOnWholeUpload = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/9/complete`, {
      deviceID: "ios-test", idempotencyKey: "bad-index",
    }, fixture.token);
    expect(completeGrantOnWholeUpload.status).toBe(409);
    await expect(completeGrantOnWholeUpload.json()).resolves.toMatchObject({ code: "invalid_chunk_request" });
  });

  it("verifies each chunk, publishes it as one revision, and replays completions idempotently", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, {});
    const chunkKey = (index: number) => `${prepared.upload.objectKey}.chunk-${String(index).padStart(6, "0")}`;

    const mismatch = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-0",
    }, fixture.token);
    expect(mismatch.status).toBe(409);
    await expect(mismatch.json()).resolves.toMatchObject({ code: "uploaded_object_mismatch" });

    objectStore.uploadedSizes.set(chunkKey(0), 4);
    const completed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-0",
    }, fixture.token);
    expect(completed.status).toBe(200);
    await expect(completed.json()).resolves.toMatchObject({
      status: "committed",
      revision: 2,
      chunk: { index: 0, offset: 0, length: 4, key: chunkKey(0), status: "available" },
      progress: { chunkCount: 3, availableChunkCount: 1, availableBytes: 4 },
    });
    expect(objectStore.published).toHaveLength(0);
    const manifest = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { revision: number; files: Array<{ uploadStatus: string; chunks: Array<{ index: number; key: string }> }> };
    expect(manifest.revision).toBe(2);
    expect(manifest.files[0]).toMatchObject({ uploadStatus: "uploading", chunks: [{ index: 0, key: chunkKey(0) }] });

    const verifications = objectStore.verifications;
    const replay = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-0",
    }, fixture.token);
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toMatchObject({ revision: 2, chunk: { index: 0 } });
    expect(objectStore.verifications).toBe(verifications);

    const duplicate = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-0-retry",
    }, fixture.token);
    expect(duplicate.status).toBe(200);
    await expect(duplicate.json()).resolves.toMatchObject({ revision: 2, progress: { availableChunkCount: 1 } });

    const reusedKey = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/1/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-0",
    }, fixture.token);
    expect(reusedKey.status).toBe(409);
    await expect(reusedKey.json()).resolves.toMatchObject({ code: "idempotency_mismatch" });
  });

  it("finalizes only once every chunk is present and preserves the chunk manifest", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, { sizeBytes: 6, chunkSizeBytes: 4 });
    const chunkKey = (index: number) => `${prepared.upload.objectKey}.chunk-${String(index).padStart(6, "0")}`;
    const complete = async (index: number, length: number) => {
      objectStore.uploadedSizes.set(chunkKey(index), length);
      const response = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/${index}/complete`, {
        deviceID: "ios-test", idempotencyKey: `chunk-${index}`,
      }, fixture.token);
      expect(response.status, await response.clone().text()).toBe(200);
    };

    await complete(0, 4);
    const early = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finalize-early", baseRevision: 0,
    }, fixture.token);
    expect(early.status).toBe(409);
    await expect(early.json()).resolves.toMatchObject({ code: "upload_incomplete" });

    await complete(1, 2);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finalize-done", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(200);
    const committed = await finalized.json() as { revision: number; item: { version: number; uploadStatus: string; chunks: unknown[] } };
    expect(committed).toMatchObject({
      revision: 4,
      item: { id: prepared.item.id, version: 1, uploadStatus: "complete", sizeBytes: 6, chunkSizeBytes: 4 },
    });
    expect(committed.item.chunks).toHaveLength(2);
    expect(objectStore.published).toHaveLength(0);
    const manifest = await (await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { files: Array<Record<string, unknown>> };
    expect(manifest.files[0]).toMatchObject({
      uploadStatus: "complete",
      logicalSizeBytes: 6,
      chunkSizeBytes: 4,
      chunks: [
        expect.objectContaining({ index: 0, offset: 0, length: 4, key: chunkKey(0) }),
        expect.objectContaining({ index: 1, offset: 4, length: 2, key: chunkKey(1) }),
      ],
    });

    const replayFinalize = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finalize-done", baseRevision: 0,
    }, fixture.token);
    expect(replayFinalize.status).toBe(200);
    await expect(replayFinalize.json()).resolves.toMatchObject({ revision: 4 });

    const prepareReplay = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "progressive-create", baseRevision: 0,
      kind: "file", name: "movie.mp4", contentType: "video/mp4", sizeBytes: 6, chunkSizeBytes: 4,
    }, fixture.token);
    expect(prepareReplay.status).toBe(201);
    await expect(prepareReplay.json()).resolves.toMatchObject({ status: "committed", revision: 4 });
  });

  it("accepts priority requests for uploading files using client-inferred chunk keys and absolute paths", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, { sizeBytes: 10, chunkSizeBytes: 4 });

    const response = await postJSON(fixture.app, `${fixture.basePath}/priority-requests`, {
      deviceID: "ios-test", idempotencyKey: "priority-progressive",
      request: {
        requestID: "request-progressive", fileID: prepared.item.id, path: "/movie.mp4",
        requestedOffset: 8, requestedLength: 2,
        chunks: [{ index: 2, offset: 8, length: 2, key: `${prepared.upload.objectKey}.chunk-000002` }],
        requestingDeviceID: "ios-test", createdAt: "2026-08-13T12:00:00.000Z",
      },
    }, fixture.token);
    expect(response.status, await response.clone().text()).toBe(201);

    const invalidChunk = await postJSON(fixture.app, `${fixture.basePath}/priority-requests`, {
      deviceID: "ios-test", idempotencyKey: "priority-invalid",
      request: {
        requestID: "request-invalid", fileID: prepared.item.id, path: "/movie.mp4",
        requestedOffset: 40, requestedLength: 2,
        chunks: [{ index: 10, offset: 40, length: 2, key: `${prepared.upload.objectKey}.chunk-000010` }],
        requestingDeviceID: "ios-test", createdAt: "2026-08-13T12:00:00.000Z",
      },
    }, fixture.token);
    expect(invalidChunk.status).toBe(409);
    await expect(invalidChunk.json()).resolves.toMatchObject({ code: "invalid_priority_request" });
  });

  it("authorizes downloads for published chunks only", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, {});
    const chunkKey = `${prepared.upload.objectKey}.chunk-000000`;
    const grantBody = (relativePath: string) => ({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: "ios-test", target: "object", operation: "download",
      relativePath,
    });
    const chunkRelativePath = chunkKey.slice(fixture.objectPrefix.length + 1);

    const missing = await postJSON(fixture.app, "/v1/storage/grants", grantBody(chunkRelativePath), fixture.token);
    expect(missing.status).toBe(403);

    objectStore.uploadedSizes.set(chunkKey, 4);
    await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "chunk-grant-0",
    }, fixture.token);
    const granted = await postJSON(fixture.app, "/v1/storage/grants", grantBody(chunkRelativePath), fixture.token);
    expect(granted.status, await granted.clone().text()).toBe(200);
  });

  it("replaces a file progressively with a version bump at prepare and a stable item ID", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const created = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "seed-file", baseRevision: 0, kind: "file", name: "movie.mp4", sizeBytes: 3,
    }, fixture.token);
    const pending = await created.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 3);
    await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "seed-finalize", baseRevision: 0,
    }, fixture.token);

    const stale = await postJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "progressive-replace-stale", baseRevision: 1, baseVersion: 9,
      sizeBytes: 8, chunkSizeBytes: 4,
    }, fixture.token);
    expect(stale.status).toBe(409);

    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "progressive-replace", baseRevision: 2, baseVersion: 1,
      sizeBytes: 8, chunkSizeBytes: 4,
    }, fixture.token);
    expect(prepared.status, await prepared.clone().text()).toBe(201);
    const replacement = await prepared.json() as ProgressivePrepare;
    expect(replacement).toMatchObject({
      status: "uploading",
      revision: 3,
      item: { id: pending.item.id, version: 2, uploadStatus: "uploading", sizeBytes: 8, chunkSizeBytes: 4, chunks: [] },
    });
    expect(replacement.upload.objectKey).not.toBe(pending.upload.objectKey);

    const chunkKey = (index: number) => `${replacement.upload.objectKey}.chunk-${String(index).padStart(6, "0")}`;
    for (const index of [0, 1]) {
      objectStore.uploadedSizes.set(chunkKey(index), 4);
      const completed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${replacement.upload.id}/chunks/${index}/complete`, {
        deviceID: "ios-test", idempotencyKey: `replace-chunk-${index}`,
      }, fixture.token);
      expect(completed.status, await completed.clone().text()).toBe(200);
    }
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${replacement.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "progressive-replace-finalize", baseRevision: 1,
    }, fixture.token);
    expect(finalized.status).toBe(200);
    await expect(finalized.json()).resolves.toMatchObject({
      revision: 6,
      item: { id: pending.item.id, version: 2, uploadStatus: "complete", sizeBytes: 8 },
    });
  });

  it("waits for an uploading file before preparing its replacement", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const original = await prepareProgressive(fixture, { sizeBytes: 6, chunkSizeBytes: 4 });

    const early = await postJSON(fixture.app, `${fixture.basePath}/items/${original.item.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "edit-while-uploading", baseRevision: 1,
      baseVersion: 1, sizeBytes: 6, chunkSizeBytes: 4,
    }, fixture.token);
    expect(early.status).toBe(409);

    for (const [index, length] of [[0, 4], [1, 2]]) {
      objectStore.uploadedSizes.set(`${original.upload.objectKey}.chunk-${String(index).padStart(6, "0")}`, length);
      const completed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${original.upload.id}/chunks/${index}/complete`, {
        deviceID: "ios-test", idempotencyKey: `original-chunk-${index}`,
      }, fixture.token);
      expect(completed.status).toBe(200);
    }
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${original.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "original-finalize", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(200);

    const retry = await postJSON(fixture.app, `${fixture.basePath}/items/${original.item.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "edit-while-uploading", baseRevision: 4,
      baseVersion: 1, sizeBytes: 6, chunkSizeBytes: 4,
    }, fixture.token);
    expect(retry.status).toBe(201);
    await expect(retry.json()).resolves.toMatchObject({ item: { id: original.item.id, version: 2, uploadStatus: "uploading" } });
  });

  it("reuses unchanged chunks in a progressive replacement", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const original = await prepareProgressive(fixture, { sizeBytes: 6, chunkSizeBytes: 4 });
    const originalKey = (index: number) => `${original.upload.objectKey}.chunk-${String(index).padStart(6, "0")}`;
    for (const [index, length] of [[0, 4], [1, 2]]) {
      objectStore.uploadedSizes.set(originalKey(index), length);
      const completed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${original.upload.id}/chunks/${index}/complete`, {
        deviceID: "ios-test", idempotencyKey: `reuse-original-${index}`,
      }, fixture.token);
      expect(completed.status).toBe(200);
    }
    const originalFinalize = await postJSON(fixture.app, `${fixture.basePath}/uploads/${original.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "reuse-original-finalize", baseRevision: 0,
    }, fixture.token);
    expect(originalFinalize.status).toBe(200);

    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items/${original.item.id}/uploads`, {
      deviceID: "ios-test", idempotencyKey: "reuse-replacement", baseRevision: 4, baseVersion: 1,
      sizeBytes: 6, chunkSizeBytes: 4, reuseChunkIndexes: [0],
    }, fixture.token);
    expect(prepared.status).toBe(201);
    const replacement = await prepared.json() as ProgressivePrepare;
    expect(replacement.item.chunks).toEqual([expect.objectContaining({ index: 0, key: originalKey(0) })]);
    const changedKey = `${replacement.upload.objectKey}.chunk-000001`;
    objectStore.uploadedSizes.set(changedKey, 2);
    const changed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${replacement.upload.id}/chunks/1/complete`, {
      deviceID: "ios-test", idempotencyKey: "reuse-changed-1",
    }, fixture.token);
    expect(changed.status).toBe(200);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${replacement.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "reuse-replacement-finalize", baseRevision: 4,
    }, fixture.token);
    expect(finalized.status).toBe(200);
    await expect(finalized.json()).resolves.toMatchObject({
      item: { version: 2, chunks: [
        expect.objectContaining({ index: 0, key: originalKey(0) }),
        expect.objectContaining({ index: 1, key: changedKey }),
      ] },
    });
  });

  it("does not resurrect an uploading file deleted before finalize", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const created = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "delete-during-upload", baseRevision: 0,
      kind: "file", name: "deleted.mov", sizeBytes: 4,
    }, fixture.token);
    const pending = await created.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    const deleted = await postJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}/delete`, {
      deviceID: "ios-test", idempotencyKey: "delete-before-finalize", baseRevision: 1, baseVersion: 1,
    }, fixture.token);
    expect(deleted.status).toBe(200);
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "late-finalize", baseRevision: 0,
    }, fixture.token);
    expect(finalized.status).toBe(409);
  });

  it("rejects a progressive create against a stale base revision", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "advance", baseRevision: 0, kind: "folder", name: "Advance",
    }, fixture.token);
    const stale = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "progressive-stale", baseRevision: 0,
      kind: "file", name: "movie.mp4", sizeBytes: 10, chunkSizeBytes: 4,
    }, fixture.token);
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: "revision_conflict", currentRevision: 1 });
  });

  it("keeps unrelated mutations flowing while an upload is in progress", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const prepared = await prepareProgressive(fixture, {});
    const folder = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "unrelated-folder", baseRevision: prepared.revision, kind: "folder", name: "Other",
    }, fixture.token);
    expect(folder.status).toBe(201);
    await expect(folder.json()).resolves.toMatchObject({ revision: 2 });

    objectStore.uploadedSizes.set(`${prepared.upload.objectKey}.chunk-000000`, 4);
    const completed = await postJSON(fixture.app, `${fixture.basePath}/uploads/${prepared.upload.id}/chunks/0/complete`, {
      deviceID: "ios-test", idempotencyKey: "interleaved-chunk",
    }, fixture.token);
    expect(completed.status).toBe(200);
    await expect(completed.json()).resolves.toMatchObject({ revision: 3 });
  });
});

describe("folder grants and copy links", () => {
  async function addMember(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    email: string,
    deviceID: string,
  ): Promise<{ userID: string; token: string; deviceID: string }> {
    const now = new Date("2026-08-13T12:00:00.000Z");
    const user = await fixture.store.createUser({ email });
    const session = await fixture.store.createSession({ userID: user.id, deviceID, expiresAt: "2027-01-01T00:00:00.000Z" });
    const invite = await fixture.store.createInvite({
      teamID: fixture.teamID, email, defaultAccess: "write", token: fixture.token, now,
    });
    await fixture.store.acceptInvite({ inviteID: invite.id, token: session.token, now, storage: testConfig.storage });
    return { userID: user.id, token: session.token, deviceID };
  }

  async function createOwnerFolder(
    fixture: Awaited<ReturnType<typeof createFixture>>,
    name: string,
    baseRevision: number,
    parentItemID?: string,
  ): Promise<{ id: string; version: number }> {
    const response = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: `folder-${name}`, baseRevision, kind: "folder", name,
      ...(parentItemID ? { parentItemID } : {}),
    }, fixture.token);
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json() as { item: { id: string; version: number } }).item;
  }

  it("lets a folder write grant work when the Space grant is none and hides unshared siblings", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "member@example.com", "mac-member");
    const shoots = await createOwnerFolder(fixture, "Shoots", 0);
    await createOwnerFolder(fixture, "Private", 1);

    const revoke = await fixture.app.request(`/v1/teams/${fixture.teamID}/file-spaces/${fixture.fileSpaceID}/grants`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "none" }),
    });
    expect(revoke.status).toBe(200);

    const granted = await fixture.app.request(`${fixture.basePath}/items/${shoots.id}/grants`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "write" }),
    });
    expect(granted.status, await granted.clone().text()).toBe(200);

    const state = await fixture.app.request(`/v1/teams/${fixture.teamID}`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    await expect(state.json()).resolves.toMatchObject({ fileSpaces: [{ id: fixture.fileSpaceID }] });

    const inside = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: member.deviceID, idempotencyKey: "member-inside", baseRevision: 2,
      kind: "folder", parentItemID: shoots.id, name: "Inside",
    }, member.token);
    expect(inside.status, await inside.clone().text()).toBe(201);

    const rootDenied = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: member.deviceID, idempotencyKey: "member-root", baseRevision: 3, kind: "folder", name: "Root",
    }, member.token);
    expect(rootDenied.status).toBe(403);

    const memberSnapshot = await fixture.app.request(`${fixture.basePath}/items`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    const memberItems = (await memberSnapshot.json() as { items: Array<{ name: string }> }).items.map((item) => item.name).sort();
    expect(memberItems).toEqual(["Inside", "Shoots"]);

    const ownerSnapshot = await fixture.app.request(`${fixture.basePath}/items`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    const ownerItems = (await ownerSnapshot.json() as { items: Array<{ name: string }> }).items.map((item) => item.name).sort();
    expect(ownerItems).toEqual(["Inside", "Private", "Shoots"]);

    const grants = await fixture.app.request(`${fixture.basePath}/items/${shoots.id}/grants`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    await expect(grants.json()).resolves.toEqual({ grants: [{ userID: member.userID, access: "write" }] });
  });

  it("keeps ancestor shell folders visible for a nested folder grant", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "shell@example.com", "mac-shell");
    const outer = await createOwnerFolder(fixture, "Outer", 0);
    const nested = await createOwnerFolder(fixture, "Nested", 1, outer.id);
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z"),
    });
    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: nested.id, userID: member.userID, access: "read",
      token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z"),
    });
    const snapshot = await fixture.app.request(`${fixture.basePath}/items`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    const names = (await snapshot.json() as { items: Array<{ name: string }> }).items.map((item) => item.name).sort();
    expect(names).toEqual(["Nested", "Outer"]);
  });

  it("serves downloads and filtered sync manifests to folder members without leaking siblings", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const member = await addMember(fixture, "download-member@example.com", "member-device");
    const folder = await createOwnerFolder(fixture, "Shared", 0);
    const privateFolder = await createOwnerFolder(fixture, "Private", 1);
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "member-file", baseRevision: 2,
      kind: "file", parentItemID: folder.id, name: "clip.txt", sizeBytes: 4,
    }, fixture.token);
    const pending = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    expect((await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "member-finalize", baseRevision: 2,
    }, fixture.token)).status).toBe(200);
    const now = new Date("2026-08-13T12:00:00.000Z");
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "read", token: fixture.token, now,
    });
    const grantBody = {
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: member.deviceID, target: "object", operation: "download",
      relativePath: pending.upload.objectKey.slice(fixture.objectPrefix.length + 1),
    };
    expect((await postJSON(fixture.app, "/v1/storage/grants", grantBody, member.token)).status).toBe(200);
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now,
    });
    const grantPath = `${fixture.basePath}/items/${folder.id}/grants`;
    expect((await fixture.app.request(grantPath, {
      method: "PUT", headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "write" }),
    })).status).toBe(200);
    expect((await postJSON(fixture.app, "/v1/storage/grants", grantBody, member.token)).status).toBe(200);
    const changes = await fixture.app.request(`${fixture.basePath}/changes?after=0&limit=1`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    expect(changes.status).toBe(200);
    await expect(changes.json()).resolves.toMatchObject({ changes: [], snapshotRequired: true });
    const events = await fixture.app.request(`${fixture.basePath}/events?after=0`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    const reader = events.body!.getReader();
    const event = await reader.read();
    expect(new TextDecoder().decode(event.value)).toContain("event: revision");
    await reader.cancel();

    const manifestGrantResponse = await postJSON(fixture.app, "/v1/storage/grants", {
      ...grantBody, target: "control", relativePath: undefined,
    }, member.token);
    expect(manifestGrantResponse.status).toBe(200);
    const manifestGrant = await manifestGrantResponse.json() as { url: string; headers: Record<string, string> };
    const manifest = await fixture.app.request(manifestGrant.url, { headers: manifestGrant.headers });
    expect(manifest.status).toBe(200);
    const manifestBody = await manifest.text();
    expect(manifestBody).toContain("Shared/clip.txt");
    expect(manifestBody).not.toContain("Private");
    const head = await fixture.app.request(manifestGrant.url, { method: "HEAD", headers: manifestGrant.headers });
    expect(head.status).toBe(200);
    expect(head.headers.get("ETag")).toBe(manifest.headers.get("ETag"));
    expect(await head.text()).toBe("");
    expect((await fixture.app.request(manifestGrant.url)).status).toBe(401);

    for (const parentItemID of [null, privateFolder.id]) {
      const moved = await patchJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}`, {
        deviceID: member.deviceID, idempotencyKey: `forbidden-move-${parentItemID}`, baseRevision: 3, baseVersion: 1, parentItemID,
      }, member.token);
      expect(moved.status).toBe(403);
      const replaced = await postJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}/uploads`, {
        deviceID: member.deviceID, idempotencyKey: `forbidden-replace-${parentItemID}`, baseRevision: 3, baseVersion: 1, sizeBytes: 4, parentItemID,
      }, member.token);
      expect(replaced.status).toBe(403);
    }
    await fixture.app.request(grantPath, {
      method: "PUT", headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "none" }),
    });
    expect((await fixture.app.request(manifestGrant.url, { headers: manifestGrant.headers })).status).toBe(404);
  });

  it("allows read-only members to request progressive chunks only for visible files", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({ schemaVersion: 1, workspace: "Test Workspace", files: ["Shared", "Private"].map((folder) => ({
      fileID: `${folder}-file`, path: `${folder}/movie.mov`, logicalSizeBytes: 4, modifiedTime: "2026-08-13T12:00:00.000Z",
      key: `objects/${folder}`, chunks: [{ index: 0, offset: 0, length: 4, key: `chunks/${folder}/0`, status: "available" }],
    })) }));
    const fixture = await createFixture(objectStore);
    const member = await addMember(fixture, "priority-reader@example.com", "reader-device");
    await fixture.app.request(`${fixture.basePath}/changes?after=0`, { headers: { Authorization: `Bearer ${fixture.token}` } });
    const snapshot = await fixture.app.request(`${fixture.basePath}/items`, { headers: { Authorization: `Bearer ${fixture.token}` } });
    const items = (await snapshot.json() as { items: Array<{ id: string; name: string; parentItemID?: string }> }).items;
    const shared = items.find((item) => item.name === "Shared")!;
    const privateFolder = items.find((item) => item.name === "Private")!;
    const send = (folder: typeof shared, key: string) => postJSON(fixture.app, `${fixture.basePath}/priority-requests`, {
      deviceID: member.deviceID, idempotencyKey: key,
      request: { requestID: key, fileID: items.find((item) => item.parentItemID === folder.id)!.id,
        path: `${folder.name}/movie.mov`, requestedOffset: 0, requestedLength: 4,
        chunks: [{ index: 0, offset: 0, length: 4, key: `chunks/${folder.name}/0` }],
        requestingDeviceID: member.deviceID, createdAt: "2026-08-13T12:00:00.000Z" },
    }, member.token);
    const scope = { teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z") };
    await fixture.store.setFileSpaceGrant({ ...scope, access: "read" });
    expect((await send(shared, "space-reader-priority")).status).toBe(201);
    await fixture.store.setFileSpaceGrant({ ...scope, access: "none" });
    await fixture.store.setFileSpaceItemGrant({ ...scope, workspaceID: fixture.workspaceID, itemID: shared.id, access: "read" });
    expect((await send(shared, "folder-reader-priority")).status).toBe(201);
    expect((await send(privateFolder, "private-priority")).status).toBe(404);
    expect(objectStore.priorityRequests).toHaveLength(2);
  });

  it("rechecks replacement destination access after the upload is prepared", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const member = await addMember(fixture, "replacement-member@example.com", "replacement-device");
    const source = await createOwnerFolder(fixture, "Source", 0);
    const destination = await createOwnerFolder(fixture, "Destination", 1);
    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "replacement-source", baseRevision: 2,
      kind: "file", parentItemID: source.id, name: "clip.txt", sizeBytes: 4,
    }, fixture.token);
    const original = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(original.upload.objectKey, 4);
    expect((await postJSON(fixture.app, `${fixture.basePath}/uploads/${original.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "replacement-original-finalize", baseRevision: 2,
    }, fixture.token)).status).toBe(200);
    const replacement = await postJSON(fixture.app, `${fixture.basePath}/items/${original.item.id}/uploads`, {
      deviceID: member.deviceID, idempotencyKey: "replacement-prepare", baseRevision: 3, baseVersion: 1,
      parentItemID: destination.id, sizeBytes: 4,
    }, member.token);
    expect(replacement.status).toBe(201);
    const pending = await replacement.json() as { upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: destination.id, userID: member.userID, access: "read", token: fixture.token,
      now: new Date("2026-08-13T12:00:00.000Z"),
    });
    const finalized = await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: member.deviceID, idempotencyKey: "replacement-finalize", baseRevision: 3,
    }, member.token);
    expect(finalized.status).toBe(403);
    const snapshot = await fixture.app.request(`${fixture.basePath}/items`, { headers: { Authorization: `Bearer ${fixture.token}` } });
    expect((await snapshot.json() as { items: Array<{ id: string; parentItemID?: string }> }).items.find((item) => item.id === original.item.id)?.parentItemID).toBe(source.id);
  });

  it("blocks writes inside a read-granted folder while Space write access stays intact", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "reader@example.com", "mac-reader");
    const shoots = await createOwnerFolder(fixture, "Shoots", 0);
    const inner = await createOwnerFolder(fixture, "Inner", 1, shoots.id);

    const granted = await fixture.app.request(`${fixture.basePath}/items/${shoots.id}/grants`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${fixture.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "read" }),
    });
    expect(granted.status).toBe(200);

    const createDenied = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: member.deviceID, idempotencyKey: "reader-inside", baseRevision: 2,
      kind: "folder", parentItemID: shoots.id, name: "Denied",
    }, member.token);
    expect(createDenied.status).toBe(403);

    const deleteDenied = await postJSON(fixture.app, `${fixture.basePath}/items/${inner.id}/delete`, {
      deviceID: member.deviceID, idempotencyKey: "reader-delete", baseRevision: 2, baseVersion: inner.version,
    }, member.token);
    expect(deleteDenied.status).toBe(403);

    const rootAllowed = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: member.deviceID, idempotencyKey: "reader-root", baseRevision: 2, kind: "folder", name: "Elsewhere",
    }, member.token);
    expect(rootAllowed.status, await rootAllowed.clone().text()).toBe(201);
  });

  it("lets only owners set folder grants", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "grantee@example.com", "mac-grantee");
    const shoots = await createOwnerFolder(fixture, "Shoots", 0);
    const denied = await fixture.app.request(`${fixture.basePath}/items/${shoots.id}/grants`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${member.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ userID: member.userID, access: "write" }),
    });
    expect(denied.status).toBe(403);
  });

  it("creates session-gated links that redirect files, describe folders, and expire", async () => {
    let currentTime = new Date("2026-08-13T12:00:00.000Z");
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore, () => currentTime);
    const member = await addMember(fixture, "linker@example.com", "mac-linker");

    const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "link-file", baseRevision: 0, kind: "file", name: "safe.txt", sizeBytes: 4,
    }, fixture.token);
    const pending = await prepared.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
    objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
    await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "link-finalize", baseRevision: 0,
    }, fixture.token);

    const created = await postJSON(fixture.app, `${fixture.basePath}/items/${pending.item.id}/links`, {}, fixture.token);
    expect(created.status, await created.clone().text()).toBe(201);
    const link = await created.json() as { url: string; path: string; expiresAt: string };
    expect(link.path).toBe("/safe.txt");
    expect(link.url).toContain("/v1/links/");
    expect(link.expiresAt).toBe("2026-08-14T12:00:00.000Z");
    const linkPath = new URL(link.url).pathname;

    const unauthenticated = await fixture.app.request(linkPath);
    expect(unauthenticated.status).toBe(401);

    const followed = await fixture.app.request(linkPath, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    expect(followed.status).toBe(302);
    expect(followed.headers.get("location")).toContain(pending.upload.objectKey);

    const folder = await createOwnerFolder(fixture, "Shoots", 2);
    const folderLinkResponse = await postJSON(fixture.app, `${fixture.basePath}/items/${folder.id}/links`, {
      expiresInSeconds: 60,
    }, fixture.token);
    const folderLink = await folderLinkResponse.json() as { url: string };
    const folderFollowed = await fixture.app.request(new URL(folderLink.url).pathname, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    expect(folderFollowed.status).toBe(200);
    await expect(folderFollowed.json()).resolves.toEqual({ kind: "folder", path: "/Shoots" });

    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now: currentTime,
    });
    const revoked = await fixture.app.request(linkPath, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    expect(revoked.status).toBe(404);

    currentTime = new Date("2026-08-14T12:00:00.001Z");
    const expired = await fixture.app.request(linkPath, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    expect(expired.status).toBe(404);
  });

  it("requires effective read to create a link", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "nolink@example.com", "mac-nolink");
    const shoots = await createOwnerFolder(fixture, "Shoots", 0);
    const other = await createOwnerFolder(fixture, "Other", 1);
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z"),
    });
    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: shoots.id, userID: member.userID, access: "read",
      token: fixture.token, now: new Date("2026-08-13T12:00:00.000Z"),
    });
    const allowed = await postJSON(fixture.app, `${fixture.basePath}/items/${shoots.id}/links`, {}, member.token);
    expect(allowed.status, await allowed.clone().text()).toBe(201);
    const denied = await postJSON(fixture.app, `${fixture.basePath}/items/${other.id}/links`, {}, member.token);
    expect(denied.status).toBe(404);
  });

  it("routes full-access control grants to the manifest endpoint with revision ETags, HEAD, and 304", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    await createOwnerFolder(fixture, "Docs", 0);

    const grantResponse = await postJSON(fixture.app, "/v1/storage/grants", {
      teamID: fixture.teamID,
      workspaceID: fixture.workspaceID,
      fileSpaceID: fixture.fileSpaceID,
      deviceID: "ios-test",
      target: "control",
      operation: "download",
    }, fixture.token);
    expect(grantResponse.status).toBe(200);
    const grant = await grantResponse.json() as { url: string; headers: Record<string, string> };
    expect(grant.url).toContain(`${fixture.basePath}/manifests/control`);
    expect(grant.headers).toEqual({ Authorization: `Bearer ${fixture.token}` });

    const originalSnapshot = fixture.store.fileSpaceSnapshot.bind(fixture.store);
    let snapshotCalls = 0;
    fixture.store.fileSpaceSnapshot = async (input) => {
      snapshotCalls += 1;
      return originalSnapshot(input);
    };

    const head = await fixture.app.request(grant.url, { method: "HEAD", headers: grant.headers });
    expect(head.status).toBe(200);
    expect(head.headers.get("ETag")).toBe('"rev-1-full"');
    expect(await head.text()).toBe("");
    expect(snapshotCalls).toBe(0);

    const notModified = await fixture.app.request(grant.url, {
      headers: { ...grant.headers, "If-None-Match": '"rev-1-full"' },
    });
    expect(notModified.status).toBe(304);
    expect(snapshotCalls).toBe(0);

    const manifest = await fixture.app.request(grant.url, { headers: grant.headers });
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("ETag")).toBe('"rev-1-full"');
    expect(snapshotCalls).toBe(1);
    await expect(manifest.json()).resolves.toMatchObject({
      revision: 1,
      directories: [{ path: "Docs" }],
    });
  });

  it("changes the restricted control manifest ETag when folder grants change", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const member = await addMember(fixture, "etag-member@example.com", "etag-device");
    const first = await createOwnerFolder(fixture, "First", 0);
    const second = await createOwnerFolder(fixture, "Second", 1);
    const now = new Date("2026-08-13T12:00:00.000Z");
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now,
    });
    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: first.id, userID: member.userID, access: "read", token: fixture.token, now,
    });
    const head1 = await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      method: "HEAD", headers: { Authorization: `Bearer ${member.token}` },
    });
    expect(head1.status).toBe(200);
    const etag1 = head1.headers.get("ETag");
    expect(etag1).toMatch(/^"rev-2-[0-9a-f]{16}"$/);

    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: second.id, userID: member.userID, access: "read", token: fixture.token, now,
    });
    const head2 = await fixture.app.request(`${fixture.basePath}/manifests/control`, {
      method: "HEAD", headers: { Authorization: `Bearer ${member.token}` },
    });
    expect(head2.headers.get("ETag")).not.toBe(etag1);
  });

  it("authorizes downloads via findAuthorizedObjectIdentity without calling fileSpaceSnapshot", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const fixture = await createFixture(objectStore);
    const member = await addMember(fixture, "direct-grant@example.com", "direct-device");
    const shared = await createOwnerFolder(fixture, "Shared", 0);
    const privateFolder = await createOwnerFolder(fixture, "Private", 1);
    const uploadFile = async (parentItemID: string, name: string, revision: number, key: string) => {
      const prepared = await postJSON(fixture.app, `${fixture.basePath}/items`, {
        deviceID: "ios-test", idempotencyKey: key, baseRevision: revision,
        kind: "file", parentItemID, name, sizeBytes: 4,
      }, fixture.token);
      const pending = await prepared.json() as { upload: { id: string; objectKey: string } };
      objectStore.uploadedSizes.set(pending.upload.objectKey, 4);
      expect((await postJSON(fixture.app, `${fixture.basePath}/uploads/${pending.upload.id}/finalize`, {
        deviceID: "ios-test", idempotencyKey: `${key}-fin`, baseRevision: revision,
      }, fixture.token)).status).toBe(200);
      return pending.upload.objectKey;
    };
    const sharedKey = await uploadFile(shared.id, "ok.txt", 2, "ok");
    const privateKey = await uploadFile(privateFolder.id, "secret.txt", 4, "secret");
    const now = new Date("2026-08-13T12:00:00.000Z");
    await fixture.store.setFileSpaceGrant({
      teamID: fixture.teamID, fileSpaceID: fixture.fileSpaceID, userID: member.userID,
      access: "none", token: fixture.token, now,
    });
    await fixture.store.setFileSpaceItemGrant({
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      itemID: shared.id, userID: member.userID, access: "read", token: fixture.token, now,
    });

    const originalSnapshot = fixture.store.fileSpaceSnapshot.bind(fixture.store);
    let snapshotCalls = 0;
    fixture.store.fileSpaceSnapshot = async (input) => {
      snapshotCalls += 1;
      return originalSnapshot(input);
    };

    const allowed = await postJSON(fixture.app, "/v1/storage/grants", {
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: member.deviceID, target: "object", operation: "download",
      relativePath: sharedKey.slice(fixture.objectPrefix.length + 1),
    }, member.token);
    expect(allowed.status).toBe(200);

    const denied = await postJSON(fixture.app, "/v1/storage/grants", {
      teamID: fixture.teamID, workspaceID: fixture.workspaceID, fileSpaceID: fixture.fileSpaceID,
      deviceID: member.deviceID, target: "object", operation: "download",
      relativePath: privateKey.slice(fixture.objectPrefix.length + 1),
    }, member.token);
    expect(denied.status).toBe(403);
    expect(snapshotCalls).toBe(0);
  });

  it("paginates /items with parentItemID, limit, and cursor while preserving the default response", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const rootA = await createOwnerFolder(fixture, "RootA", 0);
    await createOwnerFolder(fixture, "RootB", 1);
    await createOwnerFolder(fixture, "Child", 2, rootA.id);

    const defaultRes = await fixture.app.request(`${fixture.basePath}/items`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    });
    const defaultBody = await defaultRes.json() as Record<string, unknown>;
    expect(Object.keys(defaultBody).sort()).toEqual(["items", "revision"]);
    expect((defaultBody.items as unknown[]).length).toBe(3);

    const page1 = await (await fixture.app.request(`${fixture.basePath}/items?parentItemID=root&limit=1`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { revision: number; items: Array<{ id: string; parentItemID: string | null }>; nextCursor: string | null };
    expect(page1.revision).toBe(3);
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]!.parentItemID).toBeNull();
    expect(page1.nextCursor).toBe(page1.items[0]!.id);

    const page2 = await (await fixture.app.request(`${fixture.basePath}/items?parentItemID=root&limit=1&cursor=${encodeURIComponent(page1.nextCursor!)}`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { items: Array<{ id: string; parentItemID: string | null }>; nextCursor: string | null };
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]!.id).not.toBe(page1.items[0]!.id);
    expect(page2.nextCursor).toBeNull();

    const childPage = await (await fixture.app.request(`${fixture.basePath}/items?parentItemID=${encodeURIComponent(rootA.id)}`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })).json() as { items: Array<{ name: string }>; nextCursor: string | null };
    expect(childPage.items.map((item) => item.name)).toEqual(["Child"]);
    expect(childPage.nextCursor).toBeNull();
  });

  it("supports case-sensitive filespaces and symlink creation", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const csResponse = await postJSON(
      fixture.app,
      `/v1/teams/${fixture.teamID}/workspaces/${fixture.workspaceID}/file-spaces`,
      { name: "Linux Workspace", deviceID: "ios-test", caseSensitive: true },
      fixture.token,
    );
    expect(csResponse.status).toBe(200);
    const cs = await csResponse.json() as { fileSpace: { id: string; caseSensitive: boolean } };
    expect(cs.fileSpace.caseSensitive).toBe(true);
    const csBase = `/v1/teams/${fixture.teamID}/workspaces/${fixture.workspaceID}/file-spaces/${cs.fileSpace.id}`;

    const upper = await postJSON(fixture.app, `${csBase}/items`, {
      deviceID: "ios-test", idempotencyKey: "upper", baseRevision: 0,
      kind: "folder", name: "README",
    }, fixture.token);
    expect(upper.status).toBe(201);
    const lower = await postJSON(fixture.app, `${csBase}/items`, {
      deviceID: "ios-test", idempotencyKey: "lower", baseRevision: 1,
      kind: "folder", name: "readme",
    }, fixture.token);
    expect(lower.status).toBe(201);

    const symlink = await postJSON(fixture.app, `${csBase}/items`, {
      deviceID: "ios-test", idempotencyKey: "sym", baseRevision: 2,
      kind: "symlink", name: "latest", linkTarget: "./README", mode: 0o120777,
    }, fixture.token);
    expect(symlink.status).toBe(201);
    await expect(symlink.json()).resolves.toMatchObject({
      status: "committed",
      revision: 3,
      item: {
        kind: "symlink",
        branchID: "main",
        name: "latest",
        linkTarget: "./README",
        mode: 0o120777,
      },
    });

    const defaultUpper = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "ci-upper", baseRevision: 0,
      kind: "folder", name: "Docs",
    }, fixture.token);
    expect(defaultUpper.status).toBe(201);
    const defaultLower = await postJSON(fixture.app, `${fixture.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "ci-lower", baseRevision: 1,
      kind: "folder", name: "docs",
    }, fixture.token);
    expect(defaultLower.status).toBe(409);
  });
});
