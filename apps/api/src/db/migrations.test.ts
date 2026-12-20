import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { migrations, runMigrations } from "./migrations.js";
import { PostgresDatabase } from "./postgres.js";

describe("database migrations", () => {
  it("takes the migration advisory lock and makes repeated startup idempotent", async () => {
    const database = testDatabase();
    try {
      await expect(runMigrations(database)).resolves.toEqual(migrations.map((migration) => migration.id));
      await expect(runMigrations(database)).resolves.toEqual([]);
      await database.query(`INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
        VALUES ('ownerless-team', 'Unowned', 'starter', 0, '2026-01-01')`);
      await expect(migrations.find((migration) => migration.id === "014_single_team_owner")!.run!(database))
        .rejects.toThrow("team ownerless-team has no owner");
    } finally {
      await database.close();
    }
  });

  it("backfills managed filespace keys and adds lock and key version tables", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      await database.query(`INSERT INTO supadrive_users (id, email, created_at) VALUES ('user-1', 'owner@example.com', '2026-01-01')`);
      await database.query(`INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at) VALUES ('team-a', 'Team A', 'starter', 0, '2026-01-01')`);
      await database.query(`INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at) VALUES ('team-a', 'user-1', 'owner', '2026-01-01')`);
      await database.query(`INSERT INTO supadrive_workspaces (id, team_id, name, created_at) VALUES ('workspace-a', 'team-a', 'Main', '2026-01-01')`);
      await database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at, encryption_mode, kms_key_arn, wrapped_dek, dek_version)
        VALUES
          ('fs-kms', 'team-a', 'workspace-a', 'Vault', 'user-1', '2026-01-01', 'managed_kms', 'arn:aws:kms:us-east-1:111122223333:key/a', 'local:wrapped', 1),
          ('fs-plain', 'team-a', 'workspace-a', 'Plain', 'user-1', '2026-01-01', 'none', NULL, NULL, 1)
      `);
      const backfill = migrations.find((migration) => migration.id === "025_dek_rotation_and_locks")!.sql as string[];
      await database.query(backfill[1]!);
      await database.query(backfill[1]!);
      const keys = await database.query<{ file_space_id: string; dek_version: number; wrapped_dek: string; kms_key_arn: string | null }>(
        "SELECT file_space_id, dek_version, wrapped_dek, kms_key_arn FROM supadrive_file_space_keys",
      );
      expect(keys.rows.map((row) => ({ ...row, dek_version: Number(row.dek_version) }))).toEqual([
        { file_space_id: "fs-kms", dek_version: 1, wrapped_dek: "local:wrapped", kms_key_arn: "arn:aws:kms:us-east-1:111122223333:key/a" },
      ]);
      await database.query(`
        INSERT INTO supadrive_file_space_items (id, file_space_id, kind, name, name_key, version, modified_at, encrypted, dek_version)
        VALUES ('item-1', 'fs-kms', 'file', 'a.txt', 'a.txt', 1, '2026-01-01', true, 2)
      `);
      await database.query(`
        INSERT INTO supadrive_blobs (file_space_id, object_key, content_sha256, size_bytes, ref_count, created_at, dek_version)
        VALUES ('fs-kms', 'objects/a', 'sha-a', 1, 1, '2026-01-01', 2)
      `);
      expect((await database.query<{ dek_version: number }>("SELECT dek_version FROM supadrive_blobs")).rows.map((row) => Number(row.dek_version))).toEqual([2]);
      await database.query(`
        INSERT INTO supadrive_file_locks (file_space_id, branch_id, item_id, owner_id, lock_type, expires_at)
        VALUES ('fs-kms', 'main', 'item-1', 'vm-a', 'write', '2026-01-01T00:00:30Z')
      `);
      const lock = await database.query<{ range_start: number; range_end: number }>("SELECT range_start, range_end FROM supadrive_file_locks");
      expect(lock.rows.map((row) => [Number(row.range_start), Number(row.range_end)])).toEqual([[0, -1]]);
      await expect(database.query(`
        INSERT INTO supadrive_file_locks (file_space_id, branch_id, item_id, owner_id, lock_type, expires_at)
        VALUES ('fs-kms', 'main', 'item-1', 'vm-b', 'exclusive', '2026-01-01T00:00:30Z')
      `)).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it("enforces same-team and same-filespace relationships", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      await database.query(`
        INSERT INTO supadrive_users (id, email, created_at)
        VALUES ('user-1', 'tenant@example.com', '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
        VALUES
          ('team-a', 'Team A', 'starter', 0, '2026-01-01T00:00:00.000Z'),
          ('team-b', 'Team B', 'starter', 0, '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at)
        VALUES ('team-a', 'user-1', 'owner', '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_workspaces (id, team_id, name, created_at)
        VALUES
          ('workspace-a', 'team-a', 'Workspace A', '2026-01-01T00:00:00.000Z'),
          ('workspace-b', 'team-b', 'Workspace B', '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at)
        VALUES ('filespace-a', 'team-a', 'workspace-a', 'Space A', 'user-1', '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_file_space_items
          (id, file_space_id, kind, name, name_key, version, modified_at)
        VALUES
          ('item-a', 'filespace-a', 'folder', 'Folder A', 'folder a', 1, '2026-01-01T00:00:00.000Z')
      `);

      await expect(database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at)
        VALUES ('filespace-mismatch', 'team-a', 'workspace-b', 'Mismatch', 'user-1', '2026-01-01T00:00:00.000Z')
      `)).rejects.toThrow();

      await database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at)
        VALUES ('filespace-b', 'team-a', 'workspace-a', 'Space B', 'user-1', '2026-01-01T00:00:00.000Z')
      `);
      await database.query(`
        INSERT INTO supadrive_file_space_items
          (id, file_space_id, kind, name, name_key, version, modified_at)
        VALUES
          ('item-b', 'filespace-b', 'folder', 'Folder B', 'folder b', 1, '2026-01-01T00:00:00.000Z')
      `);

      await expect(database.query(`
        INSERT INTO supadrive_file_space_items
          (id, file_space_id, parent_item_id, kind, name, name_key, version, modified_at)
        VALUES
          ('child-a', 'filespace-a', 'item-b', 'file', 'Child A', 'child a', 1, '2026-01-01T00:00:00.000Z')
      `)).rejects.toThrow();

      await expect(database.query(`
        INSERT INTO supadrive_folder_grants
          (file_space_id, folder_item_id, user_id, access, created_at)
        VALUES
          ('filespace-a', 'item-b', 'user-1', 'read', '2026-01-01T00:00:00.000Z')
      `)).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it("backfills used_bytes and upload indexing columns in migration 027", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      await database.query(`INSERT INTO supadrive_users (id, email, created_at) VALUES ('user-1', 'scale@example.com', '2026-01-01T00:00:00.000Z')`);
      await database.query(`INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at) VALUES ('team-a', 'Team A', 'starter', 1000, '2026-01-01T00:00:00.000Z')`);
      await database.query(`INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at) VALUES ('team-a', 'user-1', 'owner', '2026-01-01T00:00:00.000Z')`);
      await database.query(`INSERT INTO supadrive_workspaces (id, team_id, name, created_at) VALUES ('workspace-a', 'team-a', 'Main', '2026-01-01T00:00:00.000Z')`);
      await database.query(`
        INSERT INTO supadrive_file_spaces (id, team_id, workspace_id, name, created_by, created_at, used_bytes)
        VALUES
          ('fs-1', 'team-a', 'workspace-a', 'One', 'user-1', '2026-01-01T00:00:00.000Z', 0),
          ('fs-2', 'team-a', 'workspace-a', 'Two', 'user-1', '2026-01-01T00:00:00.000Z', 0)
      `);
      await database.query(`
        INSERT INTO supadrive_file_space_items (id, file_space_id, kind, name, name_key, version, size_bytes, modified_at)
        VALUES
          ('i-1', 'fs-1', 'file', 'a.bin', 'a.bin', 1, 120, '2026-01-01T00:00:00.000Z'),
          ('i-2', 'fs-1', 'file', 'b.bin', 'b.bin', 1, 80, '2026-01-01T00:00:00.000Z'),
          ('i-3', 'fs-1', 'folder', 'dir', 'dir', 1, NULL, '2026-01-01T00:00:00.000Z'),
          ('i-4', 'fs-2', 'file', 'c.bin', 'c.bin', 1, 50, '2026-01-01T00:00:00.000Z')
      `);
      const uploadJson = JSON.stringify({
        id: "up-1",
        fileSpaceID: "fs-1",
        operation: "create",
        item: { id: "i-1" },
        objectKey: "objects/up-1",
        expectedSizeBytes: 120,
        reservedBytes: 120,
        baseRevision: 0,
        prepareIdempotencyKey: "k-1",
        prepareRequestFingerprint: "fp-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-01T00:15:00.000Z",
      });
      await database.query(`
        INSERT INTO supadrive_file_space_uploads (id, file_space_id, upload)
        VALUES ('up-1', 'fs-1', $1)
      `, [uploadJson]);

      await migrations.find((migration) => migration.id === "027_scale_indexes_and_quota")!.run!(database);

      const spaces = await database.query<{ id: string; used_bytes: number | string }>(
        "SELECT id, used_bytes FROM supadrive_file_spaces ORDER BY id",
      );
      expect(spaces.rows.map((row) => ({ id: row.id, usedBytes: Number(row.used_bytes) }))).toEqual([
        { id: "fs-1", usedBytes: 200 },
        { id: "fs-2", usedBytes: 50 },
      ]);
      const uploads = await database.query<{
        id: string;
        team_id: string | null;
        expires_at: Date | string | null;
        reserved_bytes: number | string;
        item_id: string | null;
      }>("SELECT id, team_id, expires_at, reserved_bytes, item_id FROM supadrive_file_space_uploads");
      expect(uploads.rows).toHaveLength(1);
      expect(uploads.rows[0]).toMatchObject({
        id: "up-1",
        team_id: "team-a",
        item_id: "i-1",
      });
      expect(Number(uploads.rows[0]!.reserved_bytes)).toBe(120);
      expect(new Date(uploads.rows[0]!.expires_at!).toISOString()).toBe("2026-01-01T00:15:00.000Z");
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
