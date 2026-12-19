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
