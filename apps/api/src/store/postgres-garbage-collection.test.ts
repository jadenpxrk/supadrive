import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMigrations } from "../db/migrations.js";
import { PostgresDatabase } from "../db/postgres.js";
import { postgresItemMutationHost } from "./postgres-item-mutation-host.js";
import { PostgresAccountStore } from "./postgres-account-store.js";

const databaseURL = process.env.SUPADRIVE_TEST_DATABASE_URL;
const realDatabase = describe.skipIf(!databaseURL);

const storage = {
  bucket: "supadrive-gc-test",
  region: "us-east-1",
  prefix: "tenants",
};

realDatabase("Postgres garbage collection", () => {
  let database: PostgresDatabase;
  let store: PostgresAccountStore;

  beforeAll(async () => {
    database = PostgresDatabase.fromConnectionString(databaseURL!);
    await runMigrations(database);
    store = new PostgresAccountStore(database);
  });

  afterAll(async () => {
    await database.close();
  });

  it("allows only one worker to claim a candidate", async () => {
    const fileSpaceID = `gc_test_${randomUUID()}`;
    const objectKey = `${storage.prefix}/team/workspace/${fileSpaceID}/objects/file`;
    await insertCandidate(database, fileSpaceID, objectKey);
    try {
      const now = new Date("2026-08-13T12:00:00.000Z");
      const [first, second] = await Promise.all([
        store.claimFileSpaceGarbageCandidates({
          limit: 1, now, claimToken: "gc_worker_a", claimExpiresAt: new Date("2026-08-13T12:10:00.000Z"),
        }),
        store.claimFileSpaceGarbageCandidates({
          limit: 1, now, claimToken: "gc_worker_b", claimExpiresAt: new Date("2026-08-13T12:10:00.000Z"),
        }),
      ]);

      expect([first.length, second.length].sort()).toEqual([0, 1]);
    } finally {
      await deleteCandidates(database, fileSpaceID);
    }
  });

  it("keeps an attempted candidate fenced after retry clears its lease", async () => {
    const fileSpaceID = `gc_test_${randomUUID()}`;
    const objectKey = `${storage.prefix}/team/workspace/${fileSpaceID}/uploads/file`;
    await insertCandidate(database, fileSpaceID, objectKey);
    try {
      const now = new Date("2026-08-13T12:00:00.000Z");
      const [candidate] = await store.claimFileSpaceGarbageCandidates({
        limit: 1, now, claimToken: "gc_worker_fence", claimExpiresAt: new Date("2026-08-13T12:10:00.000Z"),
      });
      expect(candidate).toBeDefined();
      await store.retryFileSpaceGarbageCandidate({ candidate: candidate!, now, error: "temporary outage" });

      await expect(database.transaction(async (client) => {
        const host = postgresItemMutationHost(client, {
          fileSpaceID,
          teamID: "team",
          now,
          storage,
        });
        await host.clearGarbageCandidate(objectKey);
      })).rejects.toThrow("upload object is no longer available");
    } finally {
      await deleteCandidates(database, fileSpaceID);
    }
  });

  it("does not purge a Space cancelled while the expiry scan is in flight", async () => {
    const user = await store.createUser({ email: `gc-cancel-${randomUUID()}@example.com` });
    const account = await store.createTeam({
      ownerUserID: user.id,
      name: `GC Cancel ${randomUUID()}`,
      workspaceName: "GC Workspace",
      deviceID: "gc-device",
      sessionExpiresAt: "2027-01-01T00:00:00.000Z",
      storage,
    });
    const fileSpace = await store.createFileSpace({
      teamID: account.team.id,
      workspaceID: account.workspace.id,
      name: `GC Space ${randomUUID()}`,
      deviceID: "gc-device",
      token: account.sessionToken!,
      now: new Date("2026-08-13T11:59:00.000Z"),
      storage,
    });
    const fileSpaceID = fileSpace.fileSpace.id;
    await database.query("UPDATE supadrive_file_spaces SET purge_at = $2 WHERE id = $1", [fileSpaceID, "2026-08-13T12:00:00.000Z"]);

    let releaseCancellation!: () => void;
    let signalCancellation!: () => void;
    const cancellationStarted = new Promise<void>((resolve) => { signalCancellation = resolve; });
    const cancellationRelease = new Promise<void>((resolve) => { releaseCancellation = resolve; });
    const cancellation = database.transaction(async (client) => {
      await client.query("UPDATE supadrive_file_spaces SET purge_at = NULL WHERE id = $1", [fileSpaceID]);
      signalCancellation();
      await cancellationRelease;
    });
    await cancellationStarted;

    const purge = store.purgeExpiredFileSpaces(new Date("2026-08-13T12:01:00.000Z"), storage);
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseCancellation();
    await Promise.all([cancellation, purge]);

    await expect(database.query<{ purge_at: string | null }>(
      "SELECT purge_at FROM supadrive_file_spaces WHERE id = $1", [fileSpaceID],
    )).resolves.toMatchObject({ rows: [{ purge_at: null }] });
    await database.query("DELETE FROM supadrive_file_spaces WHERE id = $1", [fileSpaceID]);
  });

  it("does not delete a restored item when empty-trash races the restore", async () => {
    const user = await store.createUser({ email: `gc-restore-${randomUUID()}@example.com` });
    const account = await store.createTeam({
      ownerUserID: user.id,
      name: `GC Restore ${randomUUID()}`,
      workspaceName: "GC Workspace",
      deviceID: "gc-device",
      sessionExpiresAt: "2027-01-01T00:00:00.000Z",
      storage,
    });
    const fileSpace = await store.createFileSpace({
      teamID: account.team.id,
      workspaceID: account.workspace.id,
      name: `GC Space ${randomUUID()}`,
      deviceID: "gc-device",
      token: account.sessionToken!,
      now: new Date("2026-08-13T11:59:00.000Z"),
      storage,
    });
    const fileSpaceID = fileSpace.fileSpace.id;
    const itemID = `gc_item_${randomUUID()}`;
    const objectKey = `${storage.prefix}/${account.team.id}/${account.workspace.id}/${fileSpaceID}/objects/restored`;
    await database.query(`
      INSERT INTO supadrive_file_space_items (
        id, file_space_id, kind, name, name_key, version, modified_at, object_key, object_version_id, deleted_at, chunks
      ) VALUES ($1, $2, 'file', 'restored.txt', 'restored.txt', 1, $3, $4, 'version-1', $5, '[]')
    `, [itemID, fileSpaceID, "2026-08-13T11:59:00.000Z", objectKey, "2026-08-13T12:00:00.000Z"]);
    const scope = {
      teamID: account.team.id,
      workspaceID: account.workspace.id,
      fileSpaceID,
      token: account.sessionToken!,
      now: new Date("2026-08-13T12:01:00.000Z"),
      storage,
    };

    let releaseRestoreLock!: () => void;
    let signalRestoreLock!: () => void;
    const restoreLockStarted = new Promise<void>((resolve) => { signalRestoreLock = resolve; });
    const restoreLockRelease = new Promise<void>((resolve) => { releaseRestoreLock = resolve; });
    const restoreLock = database.transaction(async (client) => {
      await client.query("SELECT 1 FROM supadrive_file_space_items WHERE id = $1 FOR UPDATE", [itemID]);
      signalRestoreLock();
      await restoreLockRelease;
    });
    await restoreLockStarted;

    const restore = store.restoreFileSpaceItem({
      ...scope,
      itemID,
      idempotencyKey: "gc-restore-race",
      requestFingerprint: "gc-restore-race",
      baseRevision: 0,
      baseVersion: 1,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const empty = store.emptyFileSpaceTrash(scope);
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseRestoreLock();
    const [restored, emptied] = await Promise.all([restore, empty, restoreLock]);
    expect(restored.status).toBe("committed");
    expect(emptied.removed).toBe(0);

    await expect(database.query<{ deleted_at: string | null }>(
      "SELECT deleted_at FROM supadrive_file_space_items WHERE id = $1", [itemID],
    )).resolves.toMatchObject({ rows: [{ deleted_at: null }] });
    await expect(database.query(
      "SELECT object_key FROM supadrive_file_space_garbage_candidates WHERE file_space_id = $1", [fileSpaceID],
    )).resolves.toMatchObject({ rows: [] });
    await database.query("DELETE FROM supadrive_file_spaces WHERE id = $1", [fileSpaceID]);
  });

  it("queues every expected progressive chunk when an upload expires before completion", async () => {
    const user = await store.createUser({ email: `gc-progressive-${randomUUID()}@example.com` });
    const account = await store.createTeam({
      ownerUserID: user.id,
      name: `GC Progressive ${randomUUID()}`,
      workspaceName: "GC Workspace",
      deviceID: "gc-device",
      sessionExpiresAt: "2027-01-01T00:00:00.000Z",
      storage,
    });
    const fileSpace = await store.createFileSpace({
      teamID: account.team.id,
      workspaceID: account.workspace.id,
      name: `GC Space ${randomUUID()}`,
      deviceID: "gc-device",
      token: account.sessionToken!,
      now: new Date("2026-08-13T11:59:00.000Z"),
      storage,
    });
    const scope = {
      teamID: account.team.id,
      workspaceID: account.workspace.id,
      fileSpaceID: fileSpace.fileSpace.id,
      token: account.sessionToken!,
      storage,
    };
    const prepared = await store.createFileSpaceItem({
      ...scope,
      deviceID: "gc-device",
      idempotencyKey: "gc-progressive-prepare",
      requestFingerprint: "gc-progressive-prepare",
      baseRevision: 0,
      kind: "file",
      parentItemID: null,
      name: "abandoned.bin",
      sizeBytes: 6,
      chunkSizeBytes: 4,
      modifiedAt: "2026-08-13T11:59:00.000Z",
      objectPrefix: fileSpace.appConfig.objectPrefix!,
      now: new Date("2026-08-13T11:59:00.000Z"),
    });
    if (prepared.status !== "uploading") throw new Error("expected progressive upload");

    // The first chunk may already exist in object storage, while the client
    // has not yet posted its completion mutation, so the item still has no
    // recorded chunks. A later quota check expires the upload.
    await store.createFileSpaceItem({
      ...scope,
      deviceID: "gc-device",
      idempotencyKey: "gc-progressive-trigger",
      requestFingerprint: "gc-progressive-trigger",
      baseRevision: prepared.revision!,
      kind: "file",
      parentItemID: null,
      name: "next.bin",
      sizeBytes: 1,
      modifiedAt: "2026-08-14T00:00:00.000Z",
      objectPrefix: fileSpace.appConfig.objectPrefix!,
      now: new Date("2026-08-14T00:00:00.000Z"),
    });

    const expectedKeys = [
      `${prepared.upload.objectKey}.chunk-000000`,
      `${prepared.upload.objectKey}.chunk-000001`,
    ];
    await expect(database.query<{ object_key: string }>(
      "SELECT object_key FROM supadrive_file_space_garbage_candidates WHERE file_space_id = $1",
      [fileSpace.fileSpace.id],
    )).resolves.toMatchObject({ rows: expectedKeys.map((object_key) => ({ object_key })) });
    await database.query("DELETE FROM supadrive_file_spaces WHERE id = $1", [fileSpace.fileSpace.id]);
  });
});

async function insertCandidate(database: PostgresDatabase, fileSpaceID: string, objectKey: string): Promise<void> {
  await database.query(`
    INSERT INTO supadrive_file_space_garbage_candidates (
      file_space_id, team_id, object_key, object_version_id, reason, unreferenced_at,
      bucket, region, endpoint_url, storage_prefix, attempts, next_attempt_at
    ) VALUES ($1, $2, $3, '', 'test', $4, $5, $6, NULL, $7, 0, $4)
  `, [fileSpaceID, "team", objectKey, "2026-08-13T12:00:00.000Z", storage.bucket, storage.region,
    `${storage.prefix}/team/workspace/${fileSpaceID}`]);
}

async function deleteCandidates(database: PostgresDatabase, fileSpaceID: string): Promise<void> {
  await database.query("DELETE FROM supadrive_file_space_garbage_candidates WHERE file_space_id = $1", [fileSpaceID]);
}
