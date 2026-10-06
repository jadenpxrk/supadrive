import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PostgresRequestRateLimiter } from "../security/postgres-rate-limiter.js";
import { sessionTokenDigest } from "../services/session.js";
import { PostgresAccountStore } from "../store/postgres-account-store.js";
import { migrations, runMigrations } from "./migrations.js";
import { PostgresDatabase } from "./postgres.js";

const databaseURL = process.env.SUPADRIVE_TEST_DATABASE_URL;
const storage = { bucket: "review-test", region: "us-east-1", prefix: "tenants" };

describe.skipIf(!databaseURL)("review regressions on real PostgreSQL", () => {
  let admin: PostgresDatabase;
  let database: PostgresDatabase;
  let schema: string;

  beforeEach(async () => {
    admin = PostgresDatabase.fromConnectionString(databaseURL!);
    schema = `supadrive_review_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE SCHEMA ${schema}`);
    const scopedURL = new URL(databaseURL!);
    scopedURL.searchParams.set("options", `-c search_path=${schema}`);
    database = PostgresDatabase.fromConnectionString(scopedURL.toString());
  });

  afterEach(async () => {
    await database?.close();
    if (schema) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin?.close();
  });

  it("serializes startup, retains the earliest existing owner, and migrates idle plaintext sessions", async () => {
    await database.query("CREATE TABLE supadrive_schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL)");
    for (const migration of migrations.slice(0, 13)) {
      for (const sql of Array.isArray(migration.sql) ? migration.sql : [migration.sql]) await database.query(sql);
      await migration.run?.(database);
      await database.query("INSERT INTO supadrive_schema_migrations VALUES ($1, NOW())", [migration.id]);
    }
    await database.query(`
      INSERT INTO supadrive_users (id, email, created_at) VALUES
        ('z-early', 'early@example.com', '2026-01-01'), ('a-late', 'late@example.com', '2026-02-01');
      INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
        VALUES ('team', 'Team', 'starter', 0, '2026-01-01');
      INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at) VALUES
        ('team', 'z-early', 'owner', '2026-01-01'), ('team', 'a-late', 'owner', '2026-02-01');
      INSERT INTO supadrive_sessions (token, user_id, device_id, expires_at, created_at)
        VALUES ('bw_test_legacy_session', 'z-early', 'mac', '2027-01-01', '2026-01-01');
      INSERT INTO supadrive_workspaces (id, team_id, name, created_at)
        VALUES ('workspace', 'team', 'Workspace', '2026-01-01');
      INSERT INTO supadrive_storage_locations (team_id, bucket, region, endpoint_url, prefix)
        VALUES ('team', 'trusted-bucket', 'auto', 'https://trusted.r2.cloudflarestorage.com', 'tenants');
      INSERT INTO supadrive_file_space_garbage_candidates
        (file_space_id, object_key, object_version_id, reason, unreferenced_at, bucket, region, endpoint_url) VALUES
        ('purged-space', 'tenants/team/workspace/purged-space/objects/file', '', 'filespace_deleted', '2026-01-01', 'untrusted-bucket', 'auto', 'https://untrusted.invalid'),
        ('purged-space', 'tenants/another-team/workspace/another-space/objects/file', '', 'filespace_deleted', '2026-01-01', 'untrusted-bucket', 'auto', 'https://untrusted.invalid')
    `);
    const starts = await Promise.all([runMigrations(database), runMigrations(database)]);
    expect(starts.map((result) => result.length).sort((a, b) => a - b)).toEqual([0, migrations.length - 13]);
    expect((await database.query("SELECT user_id FROM supadrive_team_memberships WHERE role = 'owner'")).rows)
      .toEqual([{ user_id: "z-early" }]);
    const garbage = (await database.query("SELECT team_id, bucket, endpoint_url FROM supadrive_file_space_garbage_candidates ORDER BY object_key")).rows;
    expect(garbage[0].team_id).toBeNull();
    expect(garbage[1]).toEqual({ team_id: "team", bucket: "trusted-bucket", endpoint_url: "https://trusted.r2.cloudflarestorage.com" });
    const stored = (await database.query<{ token: string }>("SELECT token FROM supadrive_sessions")).rows[0].token;
    expect(stored).toBe(sessionTokenDigest("bw_test_legacy_session"));
    const store = new PostgresAccountStore(database);
    await expect(store.restoreSession({ token: stored, deviceID: "mac", now: new Date("2026-09-01"), storage }))
      .rejects.toThrow("session expired");
    await expect(store.restoreSession({ token: "bw_test_legacy_session", deviceID: "mac", now: new Date("2026-09-01"), storage }))
      .resolves.toMatchObject({ user: { id: "z-early" } });
  });

  it("does not admit concurrent guesses or new addresses beyond the configured bounds", async () => {
    await runMigrations(database);
    const first = new PostgresRequestRateLimiter(database, 10);
    const second = new PostgresRequestRateLimiter(database, 10);
    const policy = { limit: 5, windowMs: 60_000 };
    const guesses = await Promise.all(Array.from({ length: 40 }, (_, index) =>
      (index % 2 ? first : second).consume("same-address", policy)));
    expect(guesses.filter((result) => result.allowed)).toHaveLength(5);
    const addresses = await Promise.all(Array.from({ length: 40 }, (_, index) => first.consume(`address-${index}`, policy)));
    expect(addresses.filter((result) => result.allowed)).toHaveLength(9);
    expect(Number((await database.query("SELECT count(*) FROM supadrive_rate_limit_windows")).rows[0].count)).toBe(10);
    await database.query("UPDATE supadrive_rate_limit_windows SET expires_at = '2000-01-01' WHERE key <> 'same-address'");
    await first.cleanup();
    expect((await first.consume("new-address", policy)).allowed).toBe(true);
    expect((await second.consume("same-address", policy)).allowed).toBe(false);
  });

  it("uses the same team-first lock order for acceptance and expired-invite replacement", async () => {
    await runMigrations(database);
    const store = new PostgresAccountStore(database);
    const owner = await store.createUser({ email: "owner@example.com" });
    const member = await store.createUser({ email: "member@example.com" });
    const team = await store.createTeam({ ownerUserID: owner.id, name: "Team", workspaceName: "Team", deviceID: "owner-mac", sessionExpiresAt: "2027-01-01", storage });
    const session = await store.createSession({ userID: member.id, deviceID: "member-mac", expiresAt: "2027-01-01" });
    const invite = await store.createInvite({ teamID: team.team.id, email: member.email, defaultAccess: "read", token: team.sessionToken!, now: new Date("2026-01-01") });
    const expiry = new Date(invite.expiresAt).getTime();
    const results = await Promise.allSettled([
      store.acceptInvite({ inviteID: invite.id, token: session.token, now: new Date(expiry - 1), storage }),
      store.createInvite({ teamID: team.team.id, email: member.email, defaultAccess: "read", token: team.sessionToken!, now: new Date(expiry + 1) }),
    ]);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    for (const result of results) {
      if (result.status === "rejected") expect(String(result.reason)).toMatch(/invite not found|already a member/);
    }
  });
});
