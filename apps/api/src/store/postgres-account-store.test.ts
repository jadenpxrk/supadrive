import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { migrations, runMigrations } from "../db/migrations.js";
import { PostgresDatabase } from "../db/postgres.js";
import { sessionExpiry } from "../services/session.js";
import { PostgresAccountStore } from "./postgres-account-store.js";
import { objectKeyHasReference } from "./postgres-account-rows.js";

const storage = {
  bucket: "supadrive-test",
  region: "us-east-1",
  prefix: "tenants",
};

describe("PostgresAccountStore", () => {
  it("stores session digests and revokes one or all sessions", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "sessions@example.com" });
      const first = await store.createSession({
        userID: user.id, deviceID: "first-device", expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const second = await store.createSession({
        userID: user.id, deviceID: "second-device", expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const stored = (await database.query<{ token: string }>(`
        SELECT token FROM supadrive_sessions WHERE user_id = $1 ORDER BY device_id
      `, [user.id])).rows.map((row) => row.token);
      expect(stored).toHaveLength(2);
      expect(stored.every((token) => token.startsWith("sha256:"))).toBe(true);
      expect(stored).not.toContain(first.token);
      expect(stored).not.toContain(second.token);
      for (const token of stored) {
        await expect(store.restoreSession({ token, deviceID: "first-device", now: new Date("2026-01-01"), storage }))
          .rejects.toThrow("session expired");
      }
      const sameDevice = await store.createSession({
        userID: user.id, deviceID: "first-device", expiresAt: "2027-01-01T00:00:00.000Z",
      });

      await store.revokeSession({ token: first.token, now: new Date("2026-01-01T00:00:00.000Z") });
      await expect(store.restoreSession({
        token: first.token, deviceID: "first-device", now: new Date("2026-01-01T00:00:00.000Z"), storage,
      })).rejects.toThrow("session expired");
      await expect(store.restoreSession({
        token: sameDevice.token, deviceID: "first-device", now: new Date("2026-01-01"), storage,
      })).rejects.toThrow("session expired");
      await store.revokeAllSessions({ token: second.token, now: new Date("2026-01-01T00:00:00.000Z") });
      await expect(store.restoreSession({
        token: second.token, deviceID: "second-device", now: new Date("2026-01-01T00:00:00.000Z"), storage,
      })).rejects.toThrow("session expired");
    } finally {
      await database.close();
    }
  });

  it("migrates idle legacy sessions before any authentication", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "legacy-session@example.com" });
      const token = "bw_legacy_plaintext_token";
      await database.query(`
        INSERT INTO supadrive_sessions (token, user_id, device_id, expires_at, created_at)
        VALUES ($1, $2, $3, $4, $5)
      `, [token, user.id, "legacy-device", "2027-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
      await database.query("DELETE FROM supadrive_schema_migrations WHERE id = '018_migrate_session_digests'");
      await runMigrations(database);
      await expect(store.restoreSession({
        token, deviceID: "legacy-device", now: new Date("2026-01-01T00:00:00.000Z"), storage,
      })).resolves.toMatchObject({ user: { id: user.id }, sessionToken: token });
      await expect(database.query<{ token: string }>(`
        SELECT token FROM supadrive_sessions WHERE user_id = $1
      `, [user.id])).resolves.toMatchObject({ rows: [{ token: expect.stringMatching(/^sha256:/) }] });
    } finally {
      await database.close();
    }
  });

  it("upgrades a database that already recorded migration 005", async () => {
    const database = testDatabase();
    try {
      for (const migration of migrations.slice(0, 5)) {
        for (const statement of Array.isArray(migration.sql) ? migration.sql : [migration.sql]) {
          await database.query(statement);
        }
      }
      await database.query(`CREATE TABLE supadrive_schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL
      )`);
      for (const migration of migrations.slice(0, 5)) {
        await database.query(
          "INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)",
          [migration.id, "2026-08-13T12:00:00.000Z"],
        );
      }

      await expect(runMigrations(database)).resolves.toEqual(["006_filespace_priority_and_layout", "007_file_provider_push_tokens", "008_workspace_membership", "009_filespace_trash", "010_folder_grants", "011_item_links", "012_filespace_purge_at", "013_object_garbage_collection", "014_single_team_owner", "015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "upgrade@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Upgrade Team", workspaceName: "Upgrade Workspace",
        deviceID: "upgrade-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Upgrade Space",
        deviceID: "upgrade-device", token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      await expect(store.createFileSpaceItem({
        ...scope, deviceID: "upgrade-device", idempotencyKey: "upgrade-folder", requestFingerprint: "upgrade-folder",
        baseRevision: 0, kind: "folder", parentItemID: null, name: "Documents",
        modifiedAt: "2026-08-13T12:00:00.000Z", objectPrefix: fileSpace.appConfig.objectPrefix!,
      })).resolves.toMatchObject({ status: "committed", revision: 1 });
      await expect(store.claimPriorityPublication({
        ...scope, idempotencyKey: "upgrade-priority", requestFingerprint: "upgrade-priority",
        request: {
          requestID: "request-1", fileID: "file-1", path: "movie.mov", requestedOffset: 0,
          requestedLength: 4, chunks: [{ index: 0, offset: 0, length: 4, key: "chunks/movie/0" }],
          requestingDeviceID: "upgrade-device", createdAt: "2026-08-13T12:00:00.000Z",
        },
      })).resolves.toMatchObject({ status: "new", requests: [{ requestID: "request-1" }] });
      await store.registerFileProviderPushToken({ ...scope, deviceID: "upgrade-device", pushToken: "ab".repeat(32), environment: "sandbox" });
      await expect(store.fileProviderPushTokens(scope)).resolves.toEqual([{
        deviceID: "upgrade-device", token: "ab".repeat(32), environment: "sandbox",
      }]);
      await expect(database.query("SELECT chunk_size_bytes FROM supadrive_file_space_items")).resolves.toMatchObject({
        rows: [{ chunk_size_bytes: null }],
      });
    } finally {
      await database.close();
    }
  });

  it("records workspace membership when invite tables already exist", async () => {
    const database = testDatabase();
    try {
      for (const migration of migrations.slice(0, 7)) {
        for (const statement of Array.isArray(migration.sql) ? migration.sql : [migration.sql]) {
          await database.query(statement);
        }
      }
      await database.query(`CREATE TABLE supadrive_schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL
      )`);
      for (const migration of migrations.slice(0, 7)) {
        await database.query(
          "INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)",
          [migration.id, "2026-08-20T12:00:00.000Z"],
        );
      }
      const membershipSql = migrations[7]!.sql;
      for (const statement of Array.isArray(membershipSql) ? membershipSql : [membershipSql]) {
        await database.query(statement);
      }

      await expect(runMigrations(database)).resolves.toEqual(["008_workspace_membership", "009_filespace_trash", "010_folder_grants", "011_item_links", "012_filespace_purge_at", "013_object_garbage_collection", "014_single_team_owner", "015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      await expect(runMigrations(database)).resolves.toEqual([]);
    } finally {
      await database.close();
    }
  });

  it("demotes duplicate owners before adding the one-owner database constraint", async () => {
    const database = testDatabase();
    try {
      for (const migration of migrations.slice(0, 13)) {
        for (const statement of Array.isArray(migration.sql) ? migration.sql : [migration.sql]) {
          await database.query(statement);
        }
      }
      await database.query(`CREATE TABLE supadrive_schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL
      )`);
      for (const migration of migrations.slice(0, 13)) {
        await database.query("INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)", [
          migration.id, "2026-08-20T12:00:00.000Z",
        ]);
      }
      await database.query(`
        INSERT INTO supadrive_users (id, email, created_at) VALUES
          ('user-a', 'a@example.com', '2026-01-01T00:00:00.000Z'),
          ('user-b', 'b@example.com', '2026-01-01T00:00:00.000Z');
        INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
          VALUES ('team-1', 'Team', 'Supadrive Starter', 0, '2026-01-01T00:00:00.000Z');
        INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at) VALUES
          ('team-1', 'user-a', 'owner', '2026-01-01T00:00:00.000Z'),
          ('team-1', 'user-b', 'owner', '2026-01-01T00:00:01.000Z')
      `);

      await expect(runMigrations(database)).resolves.toEqual(["014_single_team_owner", "015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      await expect(database.query<{ role: string }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = 'team-1' ORDER BY user_id
      `)).resolves.toMatchObject({ rows: [{ role: "owner" }, { role: "member" }] });
      await expect(database.query(`
        UPDATE supadrive_team_memberships SET role = 'owner' WHERE team_id = 'team-1' AND user_id = 'user-b'
      `)).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it("removes duplicate pending invites before adding the database constraint", async () => {
    const database = testDatabase();
    try {
      for (const migration of migrations.slice(0, 14)) {
        for (const statement of Array.isArray(migration.sql) ? migration.sql : [migration.sql]) {
          await database.query(statement);
        }
      }
      await database.query(`CREATE TABLE supadrive_schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL
      )`);
      for (const migration of migrations.slice(0, 14)) {
        await database.query("INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)", [
          migration.id, "2026-08-20T12:00:00.000Z",
        ]);
      }
      await database.query(`
        INSERT INTO supadrive_users (id, email, created_at)
          VALUES ('user-1', 'owner@example.com', '2026-01-01T00:00:00.000Z');
        INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
          VALUES ('team-1', 'Team', 'Supadrive Starter', 0, '2026-01-01T00:00:00.000Z');
        INSERT INTO supadrive_team_invites (
          id, team_id, email, role, default_access, invited_by_user_id, expires_at, created_at
        ) VALUES
          ('invite-old', 'team-1', 'person@example.com', 'member', 'write', 'user-1', '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
          ('invite-new', 'team-1', 'person@example.com', 'member', 'write', 'user-1', '2099-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
          ('invite-expired', 'team-1', 'expired@example.com', 'member', 'write', 'user-1', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')
      `);

      await expect(runMigrations(database)).resolves.toEqual(["015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      await expect(database.query<{ id: string }>(`
        SELECT id FROM supadrive_team_invites ORDER BY id
      `)).resolves.toMatchObject({ rows: [{ id: "invite-new" }] });
      await expect(database.query(`
        INSERT INTO supadrive_team_invites (
          id, team_id, email, role, default_access, invited_by_user_id, expires_at, created_at
        ) VALUES (
          'invite-duplicate', 'team-1', 'person@example.com', 'member', 'write', 'user-1',
          '2099-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z'
        )
      `)).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it("removes duplicate filespace names before enforcing uniqueness", async () => {
    const database = testDatabase();
    try {
      const firstMigrationSql = migrations[0]!.sql;
      for (const statement of Array.isArray(firstMigrationSql) ? firstMigrationSql : [firstMigrationSql]) {
        await database.query(statement);
      }
      await database.query(`
        CREATE TABLE supadrive_schema_migrations (
          id text PRIMARY KEY,
          applied_at timestamptz NOT NULL
        )
      `);
      await database.query("INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)", ["001_account_core", "2026-06-12T11:00:00.000Z"]);
      await database.query("INSERT INTO supadrive_users (id, email, created_at) VALUES ($1, $2, $3)", ["user-1", "person@example.com", "2026-06-12T11:00:00.000Z"]);
      await database.query("INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at) VALUES ($1, $2, $3, $4, $5)", ["team-1", "Team", "Supadrive Starter", 0, "2026-06-12T11:00:00.000Z"]);
      await database.query("INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)", ["team-1", "user-1", "owner", "2026-06-12T11:00:00.000Z"]);
      await database.query("INSERT INTO supadrive_workspaces (id, team_id, name, created_at) VALUES ($1, $2, $3, $4)", ["workspace-1", "team-1", "Workspace", "2026-06-12T11:00:00.000Z"]);
      await database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at)
        VALUES
          ('filespace-oldest', 'team-1', 'workspace-1', 'Home', 'user-1', '2026-06-12T11:00:00.000Z'),
          ('filespace-newer', 'team-1', 'workspace-1', ' home ', 'user-1', '2026-06-12T11:01:00.000Z')
      `);

      expect(await runMigrations(database)).toEqual(["002_unverified_login_codes", "003_filespace_name_uniqueness", "004_filespace_items", "005_filespace_mutation_safety", "006_filespace_priority_and_layout", "007_file_provider_push_tokens", "008_workspace_membership", "009_filespace_trash", "010_folder_grants", "011_item_links", "012_filespace_purge_at", "013_object_garbage_collection", "014_single_team_owner", "015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      await expect(database.query("SELECT id FROM supadrive_file_spaces ORDER BY id")).resolves.toMatchObject({
        rows: [{ id: "filespace-oldest" }],
      });
      await expect(database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at)
        VALUES ('filespace-another', 'team-1', 'workspace-1', 'HOME', 'user-1', '2026-06-12T11:02:00.000Z')
      `)).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it("persists progressive uploads across prepare, chunk publication, and finalize", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "progressive@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Progressive Team", workspaceName: "Progressive Workspace",
        deviceID: "mac-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Progressive Space",
        deviceID: "mac-device", token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });

      const prepareInput = {
        ...scope, deviceID: "mac-device", idempotencyKey: "progressive-create", requestFingerprint: "progressive-create",
        baseRevision: 0, kind: "file" as const, parentItemID: null, name: "movie.mp4",
        contentType: "video/mp4", sizeBytes: 6, chunkSizeBytes: 4,
        modifiedAt: "2026-08-13T12:00:00.000Z", objectPrefix: fileSpace.appConfig.objectPrefix!,
      };
      const prepared = await store.createFileSpaceItem(prepareInput);
      if (prepared.status !== "uploading") throw new Error("expected an uploading progressive prepare");
      expect(prepared.revision).toBe(1);
      expect(prepared.item).toMatchObject({ uploadStatus: "uploading", chunkSizeBytes: 4, chunks: [] });
      expect(prepared.upload.progressive).toEqual({ chunkSizeBytes: 4 });
      expect(prepared.upload.reservedBytes).toBe(0);

      await expect(store.finalizeFileUpload({
        ...scope, uploadID: prepared.upload.id, idempotencyKey: "final-early",
        baseRevision: 0, requestFingerprint: "final-early",
      })).rejects.toThrow("upload is missing chunks");

      const firstChunk = await store.completeChunkUpload({
        ...scope, uploadID: prepared.upload.id, index: 0,
        idempotencyKey: "chunk-0", requestFingerprint: "chunk-0",
      });
      expect(firstChunk).toMatchObject({
        revision: 2,
        chunk: { index: 0, offset: 0, length: 4, key: `${prepared.upload.objectKey}.chunk-000000` },
      });
      const chunkReplay = await store.completeChunkUpload({
        ...scope, uploadID: prepared.upload.id, index: 0,
        idempotencyKey: "chunk-0", requestFingerprint: "chunk-0",
      });
      expect(chunkReplay.revision).toBe(2);

      const prepareReplay = await store.createFileSpaceItem(prepareInput);
      if (prepareReplay.status !== "uploading") throw new Error("expected an uploading progressive replay");
      expect(prepareReplay.item.chunks).toHaveLength(1);

      await store.completeChunkUpload({
        ...scope, uploadID: prepared.upload.id, index: 1,
        idempotencyKey: "chunk-1", requestFingerprint: "chunk-1",
      });
      const finalized = await store.finalizeFileUpload({
        ...scope, uploadID: prepared.upload.id, idempotencyKey: "final",
        baseRevision: 0, requestFingerprint: "final",
      });
      expect(finalized).toMatchObject({ revision: 4, item: { uploadStatus: "complete", version: 1 } });
      expect(finalized.item.chunks).toHaveLength(2);

      const snapshot = await store.fileSpaceSnapshot(scope);
      expect(snapshot.revision).toBe(4);
      expect(snapshot.items[0]).toMatchObject({ uploadStatus: "complete", chunkSizeBytes: 4 });
      expect(snapshot.items[0]?.chunks).toHaveLength(2);
      const finalizedPrepareReplay = await store.createFileSpaceItem(prepareInput);
      expect(finalizedPrepareReplay).toMatchObject({ status: "committed", revision: 4 });
    } finally {
      await database.close();
    }
  });

  it("persists the account, workspace, filespace, and session flow", async () => {
    const database = testDatabase();
    try {
      expect(await runMigrations(database)).toEqual(["001_account_core", "002_unverified_login_codes", "003_filespace_name_uniqueness", "004_filespace_items", "005_filespace_mutation_safety", "006_filespace_priority_and_layout", "007_file_provider_push_tokens", "008_workspace_membership", "009_filespace_trash", "010_folder_grants", "011_item_links", "012_filespace_purge_at", "013_object_garbage_collection", "014_single_team_owner", "015_unique_pending_team_invites", "016_tenant_relationship_constraints", "017_shared_rate_limits", "018_migrate_session_digests", "019_claimed_object_garbage", "020_metadata_foundation", "021_access_keys", "022_blobs_branches_versions", "023_encryption_and_byo_storage", "024_slabs_and_e2ee_client", "025_dek_rotation_and_locks", "026_spacefs_parity", "027_scale_indexes_and_quota"]);
      expect(await runMigrations(database)).toEqual([]);

      const store = new PostgresAccountStore(database);
      await store.createLoginCode({
        email: "new-person@example.com",
        code: "654321",
        expiresAt: "2026-06-12T12:00:00.000Z",
      });
      await expect(store.consumeLoginCode({
        email: "new-person@example.com",
        code: "654321",
        now: new Date("2026-06-12T11:55:00.000Z"),
      })).resolves.toMatchObject({ email: "new-person@example.com" });

      const user = await store.createUser({ email: "person@example.com" });
      expect((await store.createUser({ email: "person@example.com" })).id).toBe(user.id);

      await store.createLoginCode({
        email: user.email,
        code: "123456",
        expiresAt: "2026-06-12T12:00:00.000Z",
      });
      await expect(store.consumeLoginCode({
        email: user.email,
        code: "000000",
        now: new Date("2026-06-12T11:00:00.000Z"),
      })).rejects.toThrow("invalid sign-in code");
      await expect(store.consumeLoginCode({
        email: user.email,
        code: "123456",
        now: new Date("2026-06-12T11:00:00.000Z"),
      })).resolves.toEqual(user);

      const created = await store.createTeam({
        ownerUserID: user.id,
        name: "Design Team",
        workspaceName: "Design Team",
        deviceID: "mac-supadrive",
        sessionExpiresAt: sessionExpiry(new Date("2026-06-12T11:00:00.000Z"), 3600),
        storage,
      });
      expect(created.appConfig.bucket).toBe("supadrive-test");
      expect(created.sessionToken).toMatch(/^bw_/);
      const sessionToken = created.sessionToken!;

      const fileSpace = await store.createFileSpace({
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        name: "Shared media",
        deviceID: "mac-supadrive",
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(fileSpace.appConfig.fileSpaceID).toBe(fileSpace.fileSpace.id);

      const duplicateFileSpace = await store.createFileSpace({
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        name: " shared MEDIA ",
        deviceID: "mac-supadrive",
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(duplicateFileSpace.fileSpace.id).toBe(fileSpace.fileSpace.id);

      const restored = await new PostgresAccountStore(database).restoreSession({
        token: sessionToken,
        deviceID: "mac-supadrive",
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(restored.user.email).toBe(user.email);
      expect(restored.teams).toHaveLength(1);

      const state = await store.teamState({
        teamID: created.team.id,
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(state.workspaces).toHaveLength(1);
      expect(state.fileSpaces).toHaveLength(1);
      expect(state.fileSpaces[0]?.appConfig.fileSpaceID).toBe(fileSpace.fileSpace.id);
      expect(state.fileSpaces[0]?.appConfig.bucket).toBe("supadrive-test");

      await database.query("DELETE FROM supadrive_storage_locations WHERE team_id = $1", [created.team.id]);
      const fallbackState = await store.teamState({
        teamID: created.team.id,
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(fallbackState.fileSpaces[0]?.appConfig.bucket).toBe("supadrive-test");
      expect(fallbackState.fileSpaces[0]?.appConfig.region).toBe("us-east-1");

      await database.query(`
        INSERT INTO supadrive_storage_locations (team_id, bucket, region, endpoint_url, prefix)
        VALUES ($1, '', '', NULL, '')
      `, [created.team.id]);
      const emptyStorageState = await store.teamState({
        teamID: created.team.id,
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(emptyStorageState.fileSpaces[0]?.appConfig.bucket).toBe("supadrive-test");
      expect(emptyStorageState.fileSpaces[0]?.appConfig.region).toBe("us-east-1");

      const grantContext = await store.storageGrantContext({
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        fileSpaceID: fileSpace.fileSpace.id,
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      });
      expect(grantContext.appConfig.objectPrefix).toContain(fileSpace.fileSpace.id);

      const fileScope = {
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        fileSpaceID: fileSpace.fileSpace.id,
        token: sessionToken,
        now: new Date("2026-06-12T11:05:00.000Z"),
        storage,
      };
      await store.bootstrapFileSpace({ ...fileScope, manifest: null });
      const folderMutation = await store.createFileSpaceItem({
        ...fileScope,
        deviceID: "mac-supadrive",
        idempotencyKey: "create-folder",
        baseRevision: 0,
        kind: "folder",
        parentItemID: null,
        name: "Documents",
        modifiedAt: "2026-06-12T11:05:00.000Z",
        objectPrefix: grantContext.appConfig.objectPrefix!,
        requestFingerprint: "create-folder-fingerprint",
      });
      expect(folderMutation).toMatchObject({ status: "committed", revision: 1, item: { name: "Documents" } });
      await expect(store.fileSpaceChanges({ ...fileScope, after: 0, limit: 10 })).resolves.toMatchObject({
        revision: 1,
        changes: [{ revision: 1, operation: "upsert" }],
      });

      const expiringUpload = {
        ...fileScope, deviceID: "mac-supadrive", idempotencyKey: "expiring-upload",
        requestFingerprint: "expiring-upload", baseRevision: 1, kind: "file" as const,
        parentItemID: null, name: "expired.bin", sizeBytes: 20_000_000_000,
        modifiedAt: "2026-06-12T11:05:00.000Z", objectPrefix: grantContext.appConfig.objectPrefix!,
      };
      await store.createFileSpaceItem(expiringUpload);
      const afterExpiry = new Date("2026-06-12T11:21:00.000Z");
      await store.createFileSpaceItem({
        ...fileScope, now: afterExpiry, deviceID: "mac-supadrive", idempotencyKey: "quota-saturating-upload",
        requestFingerprint: "quota-saturating-upload", baseRevision: 2, kind: "file",
        parentItemID: null, name: "replacement.bin", sizeBytes: 90_000_000_000,
        modifiedAt: afterExpiry.toISOString(), objectPrefix: grantContext.appConfig.objectPrefix!,
      });
      await expect(store.createFileSpaceItem({ ...expiringUpload, now: afterExpiry })).rejects.toThrow("team storage quota exceeded");

      const secondFileSpace = await store.createFileSpace({
        teamID: created.team.id, workspaceID: created.workspace.id, name: "Second Space",
        deviceID: "mac-supadrive", token: sessionToken, now: fileScope.now, storage,
      });
      const legacyManifest = {
        files: [{ path: "same.txt", logicalSizeBytes: 1, modifiedTime: "2026-06-12T11:05:00.000Z" }],
      };
      const secondLegacyScope = { ...fileScope, fileSpaceID: secondFileSpace.fileSpace.id };
      // The first Space is already bootstrapped, so use two new Spaces for the scoped-ID proof.
      const thirdFileSpace = await store.createFileSpace({
        teamID: created.team.id, workspaceID: created.workspace.id, name: "Third Space",
        deviceID: "mac-supadrive", token: sessionToken, now: fileScope.now, storage,
      });
      const thirdLegacyScope = { ...fileScope, fileSpaceID: thirdFileSpace.fileSpace.id };
      await store.bootstrapFileSpace({ ...secondLegacyScope, manifest: legacyManifest });
      await store.bootstrapFileSpace({ ...thirdLegacyScope, manifest: legacyManifest });
      const secondID = (await store.fileSpaceSnapshot(secondLegacyScope)).items[0]?.id;
      const thirdID = (await store.fileSpaceSnapshot(thirdLegacyScope)).items[0]?.id;
      expect(secondID).toBeTruthy();
      expect(secondID).not.toBe(thirdID);
    } finally {
      await database.close();
    }
  });

  it("deletes a filespace and cascades catalog rows", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "delete-space@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Delete Team", workspaceName: "Delete Workspace",
        deviceID: "delete-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Disposable",
        deviceID: "delete-device", token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      const scope = {
        teamID: account.team.id,
        workspaceID: account.workspace.id,
        fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!,
        now: new Date("2026-08-13T12:01:00.000Z"),
        storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      await store.createFileSpaceItem({
        ...scope,
        deviceID: "delete-device",
        idempotencyKey: "folder",
        baseRevision: 0,
        kind: "folder",
        parentItemID: null,
        name: "Keep",
        modifiedAt: "2026-08-13T12:01:00.000Z",
        requestFingerprint: "folder",
        objectPrefix: "objects",
      });

      await store.deleteFileSpace(scope);
      await expect(store.teamState({
        teamID: account.team.id,
        token: account.sessionToken!,
        now: new Date("2026-08-13T12:02:00.000Z"),
        storage,
      })).resolves.toMatchObject({ fileSpaces: [] });
      await expect(database.query("SELECT id FROM supadrive_file_space_items WHERE file_space_id = $1", [
        fileSpace.fileSpace.id,
      ])).resolves.toMatchObject({ rows: [] });
      await expect(store.fileSpaceGarbageCandidates({ fileSpaceID: fileSpace.fileSpace.id }))
        .resolves.toEqual(expect.arrayContaining([
          expect.objectContaining({ objectKey: fileSpace.appConfig.controlKey }),
          expect.objectContaining({ objectKey: fileSpace.appConfig.priorityKey }),
        ]));
      await expect(store.deleteFileSpace(scope)).rejects.toThrow("filespace not found");
    } finally {
      await database.close();
    }
  });

  it("trashes deleted items, restores them, and hard-deletes on empty trash", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "trash@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Trash Team", workspaceName: "Trash Workspace",
        deviceID: "trash-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Trash Space",
        deviceID: "trash-device", token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      const scope = {
        teamID: account.team.id,
        workspaceID: account.workspace.id,
        fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!,
        now: new Date("2026-08-13T12:01:00.000Z"),
        storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      const created = await store.createFileSpaceItem({
        ...scope, deviceID: "trash-device", idempotencyKey: "folder", baseRevision: 0,
        kind: "folder", parentItemID: null, name: "Docs",
        modifiedAt: "2026-08-13T12:01:00.000Z", requestFingerprint: "folder", objectPrefix: "objects",
      });
      if (created.status !== "committed") throw new Error("folder should commit");

      await expect(store.updateFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "missing-parent", baseRevision: 1,
        baseVersion: 1, parentItemID: "missing-parent", modifiedAt: "2026-08-13T12:01:00.000Z",
        requestFingerprint: "missing-parent",
      })).rejects.toThrow("item not found");

      await expect(store.deleteFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "trash", baseRevision: 1, baseVersion: 1, requestFingerprint: "trash",
      })).resolves.toMatchObject({ status: "committed", revision: 2 });
      await expect(store.fileSpaceSnapshot(scope)).resolves.toMatchObject({ items: [] });
      await expect(store.fileSpaceTrash(scope)).resolves.toMatchObject({
        revision: 2,
        items: [{ id: created.item.id, name: "Docs", deletedAt: "2026-08-13T12:01:00.000Z" }],
      });

      const restored = await store.restoreFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "restore", baseRevision: 2, baseVersion: 1, requestFingerprint: "restore",
      });
      expect(restored).toMatchObject({ status: "committed", revision: 3, item: { id: created.item.id, version: 2 } });
      expect(restored.item.deletedAt).toBeUndefined();
      await expect(store.fileSpaceSnapshot(scope)).resolves.toMatchObject({ items: [{ id: created.item.id }] });

      await store.deleteFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "trash-again", baseRevision: 3, baseVersion: 2, requestFingerprint: "trash-again",
      });
      const replacement = await store.createFileSpaceItem({
        ...scope, deviceID: "trash-device", idempotencyKey: "replacement", baseRevision: 4,
        kind: "folder", parentItemID: null, name: "Docs",
        modifiedAt: "2026-08-13T12:02:00.000Z", requestFingerprint: "replacement", objectPrefix: "objects",
      });
      expect(replacement.status).toBe("committed");
      await expect(store.restoreFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "restore-collision", baseRevision: 5, baseVersion: 2, requestFingerprint: "restore-collision",
      })).rejects.toThrow("resource already exists");

      await expect(store.emptyFileSpaceTrash(scope)).resolves.toEqual({ removed: 1 });
      await expect(store.fileSpaceTrash(scope)).resolves.toMatchObject({ items: [] });
      await expect(store.restoreFileSpaceItem({
        ...scope, itemID: created.item.id, idempotencyKey: "restore-gone", baseRevision: 5, baseVersion: 2, requestFingerprint: "restore-gone",
      })).rejects.toThrow("item not found");
    } finally {
      await database.close();
    }
  });

  it("enforces folder grants, snapshot filtering, and item links", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const owner = await store.createUser({ email: "grant-owner@example.com" });
      const account = await store.createTeam({
        ownerUserID: owner.id, name: "Grant Team", workspaceName: "Grant Workspace",
        deviceID: "owner-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Grant Space",
        deviceID: "owner-device", token: account.sessionToken!, now, storage,
      });
      const member = await store.createUser({ email: "grant-member@example.com" });
      const memberSession = await store.createSession({ userID: member.id, deviceID: "member-device", expiresAt: "2027-01-01T00:00:00.000Z" });
      const invite = await store.createInvite({
        teamID: account.team.id, email: member.email, defaultAccess: "write", token: account.sessionToken!, now,
      });
      await store.acceptInvite({ inviteID: invite.id, token: memberSession.token, now, storage });

      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      const createFolder = async (name: string, baseRevision: number, parentItemID: string | null) => {
        const result = await store.createFileSpaceItem({
          ...scope, deviceID: "owner-device", idempotencyKey: `folder-${name}`, requestFingerprint: `folder-${name}`,
          baseRevision, kind: "folder", parentItemID, name,
          modifiedAt: now.toISOString(), objectPrefix: fileSpace.appConfig.objectPrefix!,
        });
        if (result.status !== "committed") throw new Error("folder should commit");
        return result.item;
      };
      const shoots = await createFolder("Shoots", 0, null);
      await createFolder("Private", 1, null);

      await store.setFileSpaceGrant({
        teamID: account.team.id, fileSpaceID: fileSpace.fileSpace.id, userID: member.id,
        access: "none", token: account.sessionToken!, now,
      });
      await store.setFileSpaceItemGrant({
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        itemID: shoots.id, userID: member.id, access: "write", token: account.sessionToken!, now,
      });
      await expect(store.fileSpaceItemGrants({
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        itemID: shoots.id, token: account.sessionToken!, now,
      })).resolves.toEqual([{ userID: member.id, access: "write" }]);
      await expect(store.setFileSpaceItemGrant({
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        itemID: shoots.id, userID: member.id, access: "write", token: memberSession.token, now,
      })).rejects.toThrow("forbidden");

      await expect(store.teamState({ teamID: account.team.id, token: memberSession.token, now, storage }))
        .resolves.toMatchObject({ fileSpaces: [{ id: fileSpace.fileSpace.id }] });

      const memberScope = { ...scope, token: memberSession.token };
      const inside = await store.createFileSpaceItem({
        ...memberScope, deviceID: "member-device", idempotencyKey: "member-inside", requestFingerprint: "member-inside",
        baseRevision: 2, kind: "folder", parentItemID: shoots.id, name: "Inside",
        modifiedAt: now.toISOString(), objectPrefix: fileSpace.appConfig.objectPrefix!,
      });
      expect(inside.status).toBe("committed");
      await expect(store.createFileSpaceItem({
        ...memberScope, deviceID: "member-device", idempotencyKey: "member-root", requestFingerprint: "member-root",
        baseRevision: 3, kind: "folder", parentItemID: null, name: "Root",
        modifiedAt: now.toISOString(), objectPrefix: fileSpace.appConfig.objectPrefix!,
      })).rejects.toThrow("forbidden");

      const memberSnapshot = await store.fileSpaceSnapshot(memberScope);
      expect(memberSnapshot.items.map((item) => item.name).sort()).toEqual(["Inside", "Shoots"]);
      await expect(store.storageGrantContext({ ...memberScope, minAccess: "read" }))
        .resolves.toMatchObject({ fullSpaceAccess: false });
      await expect(store.fileSpaceChanges({ ...memberScope, after: 0, limit: 10 }))
        .resolves.toMatchObject({ changes: [], snapshotRequired: true });
      const ownerSnapshot = await store.fileSpaceSnapshot(scope);
      expect(ownerSnapshot.items.map((item) => item.name).sort()).toEqual(["Inside", "Private", "Shoots"]);

      const link = await store.createFileSpaceItemLink({
        ...memberScope, itemID: shoots.id, expiresAt: "2026-08-14T12:00:00.000Z",
      });
      expect(link.path).toBe("/Shoots");
      await expect(store.resolveFileSpaceItemLink({
        linkID: link.id, token: memberSession.token, now, storage,
      })).resolves.toEqual({ kind: "folder", path: "/Shoots" });
      await expect(store.resolveFileSpaceItemLink({
        linkID: link.id, token: memberSession.token, now: new Date("2026-08-14T12:00:00.001Z"), storage,
      })).rejects.toThrow("link not found");
      await expect(store.resolveFileSpaceItemLink({
        linkID: "lnk_missing", token: memberSession.token, now, storage,
      })).rejects.toThrow("link not found");
    } finally {
      await database.close();
    }
  });

  it("rebinds existing teams onto hosted R2 storage", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const user = await store.createUser({ email: "r2@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "R2 Team", workspaceName: "R2 Workspace",
        deviceID: "r2-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const fileSpace = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "R2 Space",
        deviceID: "r2-device", token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      await store.rebindHostedStorage({
        bucket: "supadrive-r2",
        region: "auto",
        endpointURL: "https://example.r2.cloudflarestorage.com",
        prefix: "tenants",
      });
      const grant = await store.storageGrantContext({
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
        token: account.sessionToken!, now: new Date("2026-08-13T12:00:00.000Z"), storage,
      });
      expect(grant.appConfig).toMatchObject({
        bucket: "supadrive-r2",
        region: "auto",
        endpointURL: "https://example.r2.cloudflarestorage.com",
      });
    } finally {
      await database.close();
    }
  });

  it("supports case-sensitive spaces, symlinks, paginated listings, and indexed download lookups", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const user = await store.createUser({ email: "meta@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Meta Team", workspaceName: "Meta Workspace",
        deviceID: "meta-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const created = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Case Space",
        deviceID: "meta-device", token: account.sessionToken!, now, storage, caseSensitive: true,
      });
      expect(created.fileSpace.caseSensitive).toBe(true);
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: created.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      const upper = await store.createFileSpaceItem({
        ...scope, deviceID: "meta-device", idempotencyKey: "u", requestFingerprint: "u",
        baseRevision: 0, kind: "folder", parentItemID: null, name: "README", modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      const lower = await store.createFileSpaceItem({
        ...scope, deviceID: "meta-device", idempotencyKey: "l", requestFingerprint: "l",
        baseRevision: 1, kind: "folder", parentItemID: null, name: "readme", modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      const symlink = await store.createFileSpaceItem({
        ...scope, deviceID: "meta-device", idempotencyKey: "s", requestFingerprint: "s",
        baseRevision: 2, kind: "symlink", parentItemID: upper.item.id, name: "link",
        linkTarget: "../readme", mode: 0o120777, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(symlink.item).toMatchObject({ kind: "symlink", branchID: "main", linkTarget: "../readme", mode: 0o120777 });

      const rootPage1 = await store.listFileSpaceItems({ ...scope, parentItemID: null, limit: 1 });
      expect(rootPage1.items).toHaveLength(1);
      expect(rootPage1.nextCursor).toBe(rootPage1.items[0]!.id);
      const rootPage2 = await store.listFileSpaceItems({ ...scope, parentItemID: null, cursor: rootPage1.nextCursor!, limit: 1 });
      expect(rootPage2.items).toHaveLength(1);
      expect(rootPage2.nextCursor).toBeNull();
      expect([rootPage1.items[0]!.id, rootPage2.items[0]!.id].sort()).toEqual([upper.item.id, lower.item.id].sort());

      const filePrepared = await store.createFileSpaceItem({
        ...scope, deviceID: "meta-device", idempotencyKey: "f", requestFingerprint: "f",
        baseRevision: 3, kind: "file", parentItemID: upper.item.id, name: "a.bin", sizeBytes: 4,
        chunkSizeBytes: 2, modifiedAt: now.toISOString(), objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(filePrepared.status).toBe("uploading");
      if (filePrepared.status === "uploading") {
        await store.completeChunkUpload({
          ...scope, uploadID: filePrepared.upload.id, index: 0, idempotencyKey: "c0", requestFingerprint: "c0",
        });
        await expect(store.findAuthorizedObjectIdentity({ ...scope, objectKey: filePrepared.item.objectKey! }))
          .resolves.toEqual({ versionID: undefined, etag: undefined });
        await expect(store.findAuthorizedObjectIdentity({ ...scope, objectKey: `${filePrepared.item.objectKey!}.chunk-000000` }))
          .resolves.toEqual({});
        await expect(store.findAuthorizedObjectIdentity({ ...scope, objectKey: "missing/key" }))
          .resolves.toBeNull();
      }
    } finally {
      await database.close();
    }
  });

  it("resolves nested paths and inode link counts across case modes", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const user = await store.createUser({ email: "paths@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Path Team", workspaceName: "Path Workspace",
        deviceID: "path-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const sensitive = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Sensitive",
        deviceID: "path-device", token: account.sessionToken!, now, storage, caseSensitive: true,
      });
      const insensitive = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Insensitive",
        deviceID: "path-device", token: account.sessionToken!, now, storage, caseSensitive: false,
      });
      const sensitiveScope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: sensitive.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      const insensitiveScope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: insensitive.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      await store.bootstrapFileSpace({ ...sensitiveScope, manifest: null });
      await store.bootstrapFileSpace({ ...insensitiveScope, manifest: null });

      const docs = await store.createFileSpaceItem({
        ...sensitiveScope, deviceID: "path-device", idempotencyKey: "docs", requestFingerprint: "docs",
        baseRevision: 0, kind: "folder", parentItemID: null, name: "Docs",
        modifiedAt: now.toISOString(), objectPrefix: sensitive.appConfig.objectPrefix!,
      });
      const file = await store.createFileSpaceItem({
        ...sensitiveScope, deviceID: "path-device", idempotencyKey: "file", requestFingerprint: "file",
        baseRevision: 1, kind: "file", parentItemID: docs.item.id, name: "Report.txt",
        sizeBytes: 12, reuseObjectKey: `${sensitive.appConfig.objectPrefix}/report`,
        modifiedAt: now.toISOString(), objectPrefix: sensitive.appConfig.objectPrefix!,
      });
      const linked = await store.linkFileSpaceItem({
        ...sensitiveScope, itemID: file.item.id, parentItemID: docs.item.id, name: "Alias.txt",
        idempotencyKey: "link", requestFingerprint: "link", modifiedAt: now.toISOString(),
      });
      expect(linked.item.inodeID).toBeTruthy();

      const resolved = await store.resolveFileSpacePaths({
        ...sensitiveScope,
        paths: [
          ["Docs", "Report.txt"],
          ["docs", "report.txt"],
          ["Docs", "Missing.txt"],
          ["Docs", "Report.txt", "child"],
          ["Docs", "Alias.txt"],
          [],
        ],
        includeLinkCounts: true,
      });
      expect(resolved.revision).toBe(linked.revision);
      expect(resolved.items.map((item) => item?.id ?? null)).toEqual([
        file.item.id,
        null,
        null,
        null,
        linked.item.id,
        null,
      ]);
      expect(resolved.linkCounts).toEqual({ [linked.item.inodeID!]: 2 });
      await expect(store.fileSpaceInodeLinkCounts({
        ...sensitiveScope,
        inodeIDs: [linked.item.inodeID!, linked.item.inodeID!, "missing-inode"],
      })).resolves.toEqual({ [linked.item.inodeID!]: 2 });

      const ciDir = await store.createFileSpaceItem({
        ...insensitiveScope, deviceID: "path-device", idempotencyKey: "ci-dir", requestFingerprint: "ci-dir",
        baseRevision: 0, kind: "folder", parentItemID: null, name: "Media",
        modifiedAt: now.toISOString(), objectPrefix: insensitive.appConfig.objectPrefix!,
      });
      const ciResolved = await store.resolveFileSpacePaths({
        ...insensitiveScope,
        paths: [["MEDIA"], ["media"]],
      });
      expect(ciResolved.items.map((item) => item?.id ?? null)).toEqual([ciDir.item.id, ciDir.item.id]);
    } finally {
      await database.close();
    }
  });

  it("maintains incremental used_bytes across mutations, trash, branch deletion, and quota boundaries", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const user = await store.createUser({ email: "quota@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Quota Team", workspaceName: "Quota Workspace",
        deviceID: "quota-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      await database.query("UPDATE supadrive_teams SET quota_bytes = 100 WHERE id = $1", [account.team.id]);
      const created = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Quota Space",
        deviceID: "quota-device", token: account.sessionToken!, now, storage,
      });
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: created.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      await store.bootstrapFileSpace({ ...scope, manifest: null });
      const readUsedBytes = async () => Number((await database.query<{ used_bytes: number | string }>(
        "SELECT used_bytes FROM supadrive_file_spaces WHERE id = $1",
        [created.fileSpace.id],
      )).rows[0]!.used_bytes);

      const first = await store.createFileSpaceItem({
        ...scope, deviceID: "quota-device", idempotencyKey: "f1", requestFingerprint: "f1",
        baseRevision: 0, kind: "file", parentItemID: null, name: "one.bin", sizeBytes: 60,
        reuseObjectKey: `${created.appConfig.objectPrefix}/one`, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(await readUsedBytes()).toBe(60);

      await expect(store.createFileSpaceItem({
        ...scope, deviceID: "quota-device", idempotencyKey: "over", requestFingerprint: "over",
        baseRevision: 1, kind: "file", parentItemID: null, name: "over.bin", sizeBytes: 41,
        reuseObjectKey: `${created.appConfig.objectPrefix}/over`, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      })).rejects.toThrow("team storage quota exceeded");
      expect(await readUsedBytes()).toBe(60);

      const grown = await store.prepareFileReplacement({
        ...scope, deviceID: "quota-device", idempotencyKey: "grow", requestFingerprint: "grow",
        baseRevision: 1, baseVersion: 1, itemID: first.item.id, sizeBytes: 100,
        reuseObjectKey: `${created.appConfig.objectPrefix}/one-v2`, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(grown.status).toBe("committed");
      expect(await readUsedBytes()).toBe(100);

      const shrunk = await store.prepareFileReplacement({
        ...scope, deviceID: "quota-device", idempotencyKey: "shrink", requestFingerprint: "shrink",
        baseRevision: 2, baseVersion: 2, itemID: first.item.id, sizeBytes: 40,
        reuseObjectKey: `${created.appConfig.objectPrefix}/one-v3`, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(shrunk.status).toBe("committed");
      expect(await readUsedBytes()).toBe(40);

      await store.createBranch({ ...scope, name: "feature" });
      await store.createFileSpaceItem({
        ...scope, branchID: "feature", deviceID: "quota-device", idempotencyKey: "br-f", requestFingerprint: "br-f",
        baseRevision: 3, kind: "file", parentItemID: null, name: "branch.bin", sizeBytes: 30,
        reuseObjectKey: `${created.appConfig.objectPrefix}/br`, modifiedAt: now.toISOString(),
        objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(await readUsedBytes()).toBe(70);
      await store.deleteBranch({ ...scope, branchID: "feature" });
      expect(await readUsedBytes()).toBe(40);

      await store.deleteFileSpaceItem({
        ...scope, itemID: first.item.id, idempotencyKey: "del", requestFingerprint: "del",
        baseRevision: 4, baseVersion: 3,
      });
      expect(await readUsedBytes()).toBe(40);
      await store.emptyFileSpaceTrash(scope);
      expect(await readUsedBytes()).toBe(0);
    } finally {
      await database.close();
    }
  });

  it("throttles access key last_used_at updates to once per 60 seconds", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const t0 = new Date("2026-08-13T12:00:00.000Z");
      const user = await store.createUser({ email: "key-throttle@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Key Team", workspaceName: "Key Workspace",
        deviceID: "key-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const created = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Key Space",
        deviceID: "key-device", token: account.sessionToken!, now: t0, storage,
      });
      const accessKey = await store.createAccessKey({
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: created.fileSpace.id,
        name: "cli", access: "write", expiresAt: null, token: account.sessionToken!, now: t0,
      });
      const readLastUsed = async () => {
        const row = (await database.query<{ last_used_at: Date | string | null }>(
          "SELECT last_used_at FROM supadrive_access_keys WHERE id = $1",
          [accessKey.id],
        )).rows[0]!;
        return row.last_used_at ? new Date(row.last_used_at).toISOString() : null;
      };

      expect(await readLastUsed()).toBeNull();
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: created.fileSpace.id,
        token: accessKey.secret, storage,
      };
      await store.storageGrantContext({ ...scope, now: t0 });
      expect(await readLastUsed()).toBe(t0.toISOString());

      const t30 = new Date(t0.getTime() + 30_000);
      await store.storageGrantContext({ ...scope, now: t30 });
      expect(await readLastUsed()).toBe(t0.toISOString());

      const t60 = new Date(t0.getTime() + 60_000);
      await store.storageGrantContext({ ...scope, now: t60 });
      expect(await readLastUsed()).toBe(t60.toISOString());
    } finally {
      await database.close();
    }
  });

  it("retries replica reads on primary when replica lags behind a recent write", async () => {
    const primary = testDatabase();
    const replica = testDatabase();
    try {
      await runMigrations(primary);
      await runMigrations(replica);
      const readQuerySpy = { replicaCalls: 0, primaryFallbackCalls: 0 };
      const routedDatabase = new PostgresDatabase(
        {
          query: async (text, params) => {
            if (text.includes("supadrive_file_space_revisions")) {
              readQuerySpy.primaryFallbackCalls += 1;
            }
            return await primary.query(text, params);
          },
          connect: async () => {
            throw new Error("unused");
          },
          end: async () => {},
        },
        [
          {
            query: async (text, params) => {
              if (text.includes("supadrive_file_space_revisions")) {
                readQuerySpy.replicaCalls += 1;
                return { rows: [{ revision: 0, bootstrapped: true, published_revision: 0 }], rowCount: 1, command: "SELECT", oid: 0, fields: [] };
              }
              return await replica.query(text, params);
            },
            connect: async () => {
              throw new Error("unused");
            },
            end: async () => {},
          },
        ],
      );
      const backingStore = new PostgresAccountStore(primary);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const user = await backingStore.createUser({ email: "replica@example.com" });
      const account = await backingStore.createTeam({
        ownerUserID: user.id, name: "Replica Team", workspaceName: "Replica Workspace",
        deviceID: "replica-device", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const created = await backingStore.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Replica Space",
        deviceID: "replica-device", token: account.sessionToken!, now, storage,
      });
      const scope = {
        teamID: account.team.id, workspaceID: account.workspace.id, fileSpaceID: created.fileSpace.id,
        token: account.sessionToken!, now, storage,
      };
      await backingStore.bootstrapFileSpace({ ...scope, manifest: null });
      const folder = await backingStore.createFileSpaceItem({
        ...scope, deviceID: "replica-device", idempotencyKey: "rf1", requestFingerprint: "rf1",
        baseRevision: 0, kind: "folder", parentItemID: null, name: "Fresh",
        modifiedAt: now.toISOString(), objectPrefix: created.appConfig.objectPrefix!,
      });
      expect(folder.revision).toBe(1);

      const fencedStore = new PostgresAccountStore(routedDatabase);
      const context = await backingStore.storageGrantContext({ ...scope, minAccess: "read" });
      readQuerySpy.replicaCalls = 0;
      readQuerySpy.primaryFallbackCalls = 0;
      const changes = await fencedStore.fileSpaceChanges({ ...scope, after: 1, limit: 10, resolvedContext: context });
      expect(changes.revision).toBe(1);
      expect(readQuerySpy.replicaCalls).toBe(1);
      expect(readQuerySpy.primaryFallbackCalls).toBe(1);

      const fencedWithLocalWrite = new PostgresAccountStore(new PostgresDatabase(
        {
          query: async (text, params) => {
            if (text.includes("supadrive_file_space_revisions")) {
              readQuerySpy.primaryFallbackCalls += 1;
            }
            return await primary.query(text, params);
          },
          connect: async () => ({
            query: primary.query.bind(primary),
            release: () => {},
          }) as never,
          end: async () => {},
        },
        [
          {
            query: async (text, params) => {
              if (text.includes("supadrive_file_space_revisions")) {
                readQuerySpy.replicaCalls += 1;
                return { rows: [{ revision: 0, bootstrapped: true, published_revision: 0 }], rowCount: 1, command: "SELECT", oid: 0, fields: [] };
              }
              return await replica.query(text, params);
            },
            connect: async () => {
              throw new Error("unused");
            },
            end: async () => {},
          },
        ],
      ));
      const second = await fencedWithLocalWrite.createFileSpaceItem({
        ...scope, deviceID: "replica-device", idempotencyKey: "rf2", requestFingerprint: "rf2",
        baseRevision: 1, kind: "folder", parentItemID: null, name: "Second",
        modifiedAt: now.toISOString(), objectPrefix: created.appConfig.objectPrefix!,
        resolvedContext: context,
      });
      expect(second.revision).toBe(2);
      readQuerySpy.replicaCalls = 0;
      readQuerySpy.primaryFallbackCalls = 0;
      const state = await fencedWithLocalWrite.fileSpaceBootstrapState({ ...scope, resolvedContext: context });
      expect(state.revision).toBe(2);
      expect(readQuerySpy.replicaCalls).toBe(1);
      expect(readQuerySpy.primaryFallbackCalls).toBe(1);
    } finally {
      await primary.close();
      await replica.close();
    }
  });

  it("rejects unauthorized access keys targeting another tenant's expired filespace with forbidden", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const userA = await store.createUser({ email: "a@example.com" });
      const teamA = await store.createTeam({
        ownerUserID: userA.id, name: "Team A", workspaceName: "WS A",
        deviceID: "dev-a", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const spaceA = await store.createFileSpace({
        teamID: teamA.team.id, workspaceID: teamA.workspace.id, name: "Space A",
        deviceID: "dev-a", token: teamA.sessionToken!, now, storage,
      });
      const keyA = await store.createAccessKey({
        teamID: teamA.team.id, workspaceID: teamA.workspace.id, fileSpaceID: spaceA.fileSpace.id,
        name: "key-a", access: "write", expiresAt: null, token: teamA.sessionToken!, now,
      });
      const userB = await store.createUser({ email: "b@example.com" });
      const teamB = await store.createTeam({
        ownerUserID: userB.id, name: "Team B", workspaceName: "WS B",
        deviceID: "dev-b", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const spaceB = await store.createFileSpace({
        teamID: teamB.team.id, workspaceID: teamB.workspace.id, name: "Space B",
        deviceID: "dev-b", token: teamB.sessionToken!, now, storage,
      });
      await database.query("UPDATE supadrive_file_spaces SET purge_at = $2 WHERE id = $1", [
        spaceB.fileSpace.id, new Date(now.getTime() - 1000).toISOString(),
      ]);

      await expect(store.storageGrantContext({
        teamID: teamB.team.id, workspaceID: teamB.workspace.id, fileSpaceID: spaceB.fileSpace.id,
        token: keyA.secret, now, storage,
      })).rejects.toThrow("forbidden");

      const stillPresent = await database.query("SELECT id FROM supadrive_file_spaces WHERE id = $1", [spaceB.fileSpace.id]);
      expect(stillPresent.rowCount).toBe(1);
    } finally {
      await database.close();
    }
  });

  it("retains chunk object keys referenced only by file versions", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-08-13T12:00:00.000Z");
      const user = await store.createUser({ email: "chunks@example.com" });
      const account = await store.createTeam({
        ownerUserID: user.id, name: "Chunk Team", workspaceName: "Chunk WS",
        deviceID: "chunk-dev", sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const created = await store.createFileSpace({
        teamID: account.team.id, workspaceID: account.workspace.id, name: "Chunk Space",
        deviceID: "chunk-dev", token: account.sessionToken!, now, storage,
      });
      const chunkKey = `${created.appConfig.objectPrefix}/obj.chunk-000000`;
      await database.query(`
        INSERT INTO supadrive_file_versions (id, file_space_id, branch_id, item_id, version, revision, name, kind, chunks, created_at)
        VALUES ('ver-1', $1, 'main', 'item-1', 1, 1, 'big.bin', 'file', $2::jsonb, $3)
      `, [created.fileSpace.id, JSON.stringify([{ index: 0, offset: 0, length: 4, key: chunkKey }]), now.toISOString()]);

      await expect(objectKeyHasReference(database, created.fileSpace.id, chunkKey)).resolves.toBe(true);
      await expect(objectKeyHasReference(database, created.fileSpace.id, `${created.appConfig.objectPrefix}/obj.chunk-000001`)).resolves.toBe(false);
    } finally {
      await database.close();
    }
  });
});

function testDatabase(): PostgresDatabase {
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
