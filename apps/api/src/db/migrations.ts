import type { Database, Queryable } from "./postgres.js";
import { sessionTokenDigest } from "../services/session.js";
import { joinPrefix } from "../store/account-store.js";

type Migration = {
  id: string;
  sql: string | string[];
  run?: (client: Queryable) => Promise<void>;
};

export const migrations: Migration[] = [
  {
    id: "001_account_core",
    sql: `
      CREATE TABLE supadrive_users (
        id text PRIMARY KEY,
        email text NOT NULL UNIQUE,
        name text,
        created_at timestamptz NOT NULL
      );

      CREATE TABLE supadrive_login_codes (
        email text PRIMARY KEY,
        code text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL,
        CONSTRAINT supadrive_login_codes_email_fkey
          FOREIGN KEY (email) REFERENCES supadrive_users(email) ON DELETE CASCADE
      );

      CREATE TABLE supadrive_sessions (
        token text PRIMARY KEY,
        user_id text NOT NULL REFERENCES supadrive_users(id) ON DELETE CASCADE,
        device_id text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL
      );

      CREATE INDEX supadrive_sessions_user_id_idx ON supadrive_sessions(user_id);
      CREATE INDEX supadrive_sessions_device_id_idx ON supadrive_sessions(device_id);

      CREATE TABLE supadrive_teams (
        id text PRIMARY KEY,
        name text NOT NULL,
        plan text NOT NULL,
        quota_bytes bigint NOT NULL,
        created_at timestamptz NOT NULL
      );

      CREATE TABLE supadrive_team_memberships (
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        user_id text NOT NULL REFERENCES supadrive_users(id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('owner', 'member')),
        created_at timestamptz NOT NULL,
        PRIMARY KEY (team_id, user_id)
      );

      CREATE INDEX supadrive_team_memberships_user_id_idx ON supadrive_team_memberships(user_id);

      CREATE TABLE supadrive_workspaces (
        id text PRIMARY KEY,
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        name text NOT NULL,
        created_at timestamptz NOT NULL
      );

      CREATE INDEX supadrive_workspaces_team_id_idx ON supadrive_workspaces(team_id);

      CREATE TABLE supadrive_file_spaces (
        id text PRIMARY KEY,
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        workspace_id text NOT NULL REFERENCES supadrive_workspaces(id) ON DELETE CASCADE,
        name text NOT NULL,
        created_by text NOT NULL REFERENCES supadrive_users(id),
        created_at timestamptz NOT NULL
      );

      CREATE INDEX supadrive_file_spaces_team_id_idx ON supadrive_file_spaces(team_id);
      CREATE INDEX supadrive_file_spaces_workspace_id_idx ON supadrive_file_spaces(workspace_id);

      CREATE TABLE supadrive_storage_locations (
        team_id text PRIMARY KEY REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        bucket text NOT NULL,
        region text NOT NULL,
        endpoint_url text,
        prefix text NOT NULL
      );
    `,
  },
  {
    id: "002_unverified_login_codes",
    sql: `
      ALTER TABLE supadrive_login_codes
      DROP CONSTRAINT supadrive_login_codes_email_fkey
    `,
  },
  {
    id: "003_filespace_name_uniqueness",
    sql: [
      `
      DELETE FROM supadrive_file_spaces
      WHERE id IN (
        SELECT duplicate.id
        FROM supadrive_file_spaces AS duplicate
        INNER JOIN supadrive_file_spaces AS canonical
          ON duplicate.workspace_id = canonical.workspace_id
         AND lower(trim(duplicate.name)) = lower(trim(canonical.name))
         AND (
           duplicate.created_at > canonical.created_at
           OR (
             duplicate.created_at = canonical.created_at
             AND duplicate.id > canonical.id
           )
         )
      )
      `,
      `
      CREATE UNIQUE INDEX supadrive_file_spaces_workspace_normalized_name_key
      ON supadrive_file_spaces (workspace_id, lower(trim(name)))
      `,
    ],
  },
  {
    id: "004_filespace_items",
    sql: `
      CREATE TABLE supadrive_file_space_revisions (
        file_space_id text PRIMARY KEY REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        revision bigint NOT NULL DEFAULT 0,
        bootstrapped boolean NOT NULL DEFAULT false
      );

      INSERT INTO supadrive_file_space_revisions (file_space_id, revision)
      SELECT id, 0 FROM supadrive_file_spaces;

      CREATE TABLE supadrive_file_space_items (
        id text PRIMARY KEY,
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        parent_item_id text REFERENCES supadrive_file_space_items(id),
        kind text NOT NULL CHECK (kind IN ('file', 'folder')),
        name text NOT NULL,
        version bigint NOT NULL,
        size_bytes bigint,
        content_type text,
        modified_at timestamptz NOT NULL,
        object_key text,
        source text,
        workspace text,
        bucket text,
        region text,
        endpoint text,
        tags jsonb,
        upload_status text,
        chunks jsonb
      );

      CREATE INDEX supadrive_file_space_items_file_space_id_idx
      ON supadrive_file_space_items(file_space_id);

      CREATE UNIQUE INDEX supadrive_file_space_items_sibling_name_key
      ON supadrive_file_space_items(file_space_id, coalesce(parent_item_id, ''), lower(name));

      CREATE TABLE supadrive_file_space_changes (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        revision bigint NOT NULL,
        operation text NOT NULL CHECK (operation IN ('upsert', 'delete')),
        item_id text NOT NULL,
        item jsonb,
        PRIMARY KEY (file_space_id, revision)
      );

      CREATE TABLE supadrive_file_space_idempotency (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        idempotency_key text NOT NULL,
        operation text NOT NULL,
        result jsonb NOT NULL,
        PRIMARY KEY (file_space_id, idempotency_key)
      );

      CREATE TABLE supadrive_file_space_uploads (
        id text PRIMARY KEY,
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        upload jsonb NOT NULL
      );

    `,
  },
  {
    id: "005_filespace_mutation_safety",
    sql: `
      ALTER TABLE supadrive_file_space_revisions
      ADD COLUMN published_revision bigint NOT NULL DEFAULT -1;

      ALTER TABLE supadrive_file_space_items
      ADD COLUMN object_etag text,
      ADD COLUMN object_version_id text;

      ALTER TABLE supadrive_file_space_idempotency
      ADD COLUMN request_fingerprint text NOT NULL DEFAULT '';

      CREATE TABLE supadrive_file_space_garbage_candidates (
        file_space_id text NOT NULL CONSTRAINT supadrive_file_space_garbage_candidates_file_space_id_fkey
          REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        object_key text NOT NULL,
        object_version_id text NOT NULL DEFAULT '',
        reason text NOT NULL,
        unreferenced_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, object_key, object_version_id)
      );
    `,
  },
  {
    id: "006_filespace_priority_and_layout",
    sql: `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN IF NOT EXISTS chunk_size_bytes bigint;

      CREATE TABLE IF NOT EXISTS supadrive_file_space_priority_requests (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        request_id text NOT NULL,
        request jsonb NOT NULL,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, request_id)
      );

      CREATE INDEX IF NOT EXISTS supadrive_file_space_priority_requests_created_at_idx
      ON supadrive_file_space_priority_requests(file_space_id, created_at);
    `,
  },
  {
    id: "007_file_provider_push_tokens",
    sql: `
      CREATE TABLE supadrive_file_provider_push_tokens (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        device_id text NOT NULL,
        token text NOT NULL,
        environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, device_id)
      );
    `,
  },
  {
    id: "008_workspace_membership",
    sql: `
      CREATE TABLE IF NOT EXISTS supadrive_team_invites (
        id text PRIMARY KEY,
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        email text NOT NULL,
        role text NOT NULL CHECK (role IN ('owner', 'member')),
        default_access text NOT NULL CHECK (default_access IN ('read', 'write')),
        invited_by_user_id text NOT NULL REFERENCES supadrive_users(id),
        expires_at timestamptz NOT NULL,
        accepted_at timestamptz,
        created_at timestamptz NOT NULL
      );

      CREATE INDEX IF NOT EXISTS supadrive_team_invites_team_id_idx ON supadrive_team_invites(team_id);
      CREATE INDEX IF NOT EXISTS supadrive_team_invites_email_idx ON supadrive_team_invites(email);

      CREATE TABLE IF NOT EXISTS supadrive_file_space_grants (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        user_id text NOT NULL REFERENCES supadrive_users(id) ON DELETE CASCADE,
        access text NOT NULL CHECK (access IN ('read', 'write')),
        created_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, user_id)
      );

      CREATE INDEX IF NOT EXISTS supadrive_file_space_grants_team_user_idx
        ON supadrive_file_space_grants(team_id, user_id);

      INSERT INTO supadrive_file_space_grants (file_space_id, team_id, user_id, access, created_at)
      SELECT fs.id, fs.team_id, m.user_id, 'write', NOW()
      FROM supadrive_file_spaces fs
      JOIN supadrive_team_memberships m ON m.team_id = fs.team_id
      ON CONFLICT DO NOTHING;
    `,
  },
  {
    id: "009_filespace_trash",
    sql: [
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN IF NOT EXISTS deleted_at timestamptz
      `,
      `
      DROP INDEX IF EXISTS supadrive_file_space_items_sibling_name_key
      `,
      // Trashed rows keep their name but must not block a live replacement, so
      // sibling uniqueness applies to live rows only (deleted rows key on id).
      `
      CREATE UNIQUE INDEX supadrive_file_space_items_sibling_name_key
      ON supadrive_file_space_items(file_space_id, coalesce(parent_item_id, ''), lower(name),
        (CASE WHEN deleted_at IS NULL THEN '' ELSE id END))
      `,
    ],
  },
  {
    id: "010_folder_grants",
    sql: `
      CREATE TABLE supadrive_folder_grants (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        folder_item_id text NOT NULL REFERENCES supadrive_file_space_items(id) ON DELETE CASCADE,
        user_id text NOT NULL REFERENCES supadrive_users(id) ON DELETE CASCADE,
        access text NOT NULL CHECK (access IN ('read', 'write')),
        created_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, folder_item_id, user_id)
      );

      CREATE INDEX supadrive_folder_grants_space_user_idx
      ON supadrive_folder_grants(file_space_id, user_id);
    `,
  },
  {
    id: "011_item_links",
    sql: `
      CREATE TABLE supadrive_file_space_item_links (
        id text PRIMARY KEY,
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        item_id text NOT NULL REFERENCES supadrive_file_space_items(id) ON DELETE CASCADE,
        created_by_user_id text NOT NULL REFERENCES supadrive_users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL
      );

      CREATE INDEX supadrive_file_space_item_links_item_idx
      ON supadrive_file_space_item_links(file_space_id, item_id);
    `,
  },
  {
    id: "012_filespace_purge_at",
    sql: `
      ALTER TABLE supadrive_file_spaces
      ADD COLUMN purge_at timestamptz;

      CREATE INDEX supadrive_file_spaces_purge_at_idx
      ON supadrive_file_spaces (purge_at)
      WHERE purge_at IS NOT NULL;
    `,
  },
  {
    id: "013_object_garbage_collection",
    sql: `
      ALTER TABLE supadrive_file_space_garbage_candidates
      DROP CONSTRAINT supadrive_file_space_garbage_candidates_file_space_id_fkey;

      ALTER TABLE supadrive_file_space_garbage_candidates
      ADD COLUMN bucket text,
      ADD COLUMN region text,
      ADD COLUMN endpoint_url text;

      CREATE INDEX supadrive_file_space_garbage_candidates_unreferenced_idx
      ON supadrive_file_space_garbage_candidates (unreferenced_at);
    `,
  },
  {
    id: "014_single_team_owner",
    sql: [
      `
      UPDATE supadrive_team_memberships
      SET role = 'member'
      FROM (
        SELECT candidate.team_id, candidate.user_id AS owner_user_id
        FROM supadrive_team_memberships candidate
        LEFT JOIN supadrive_team_memberships earlier
          ON earlier.team_id = candidate.team_id AND earlier.role = 'owner'
          AND (earlier.created_at < candidate.created_at
            OR (earlier.created_at = candidate.created_at AND earlier.user_id < candidate.user_id))
        WHERE candidate.role = 'owner' AND earlier.user_id IS NULL
      ) AS canonical
      WHERE supadrive_team_memberships.team_id = canonical.team_id
        AND supadrive_team_memberships.role = 'owner'
        AND supadrive_team_memberships.user_id <> canonical.owner_user_id
      `,
      `
      CREATE UNIQUE INDEX supadrive_team_memberships_single_owner_idx
      ON supadrive_team_memberships((CASE WHEN role = 'owner' THEN team_id ELSE NULL END))
      `,
    ],
    async run(client) {
      const ownerless = (await client.query<{ id: string }>(`
        SELECT team.id FROM supadrive_teams team
        LEFT JOIN supadrive_team_memberships owner ON owner.team_id = team.id AND owner.role = 'owner'
        WHERE owner.user_id IS NULL LIMIT 1
      `)).rows[0];
      if (ownerless) throw new Error(`team ${ownerless.id} has no owner; assign an owner before running migrations`);
    },
  },
  {
    id: "015_unique_pending_team_invites",
    sql: [
      `
      DELETE FROM supadrive_team_invites
      WHERE accepted_at IS NULL AND expires_at <= NOW()
      `,
      `
      DELETE FROM supadrive_team_invites
      WHERE accepted_at IS NULL
        AND id IN (
          SELECT duplicate.id
          FROM supadrive_team_invites AS duplicate
          JOIN supadrive_team_invites AS canonical
            ON canonical.team_id = duplicate.team_id
            AND canonical.email = duplicate.email
            AND (
              canonical.created_at > duplicate.created_at
              OR (canonical.created_at = duplicate.created_at AND canonical.id < duplicate.id)
            )
          WHERE duplicate.accepted_at IS NULL
            AND canonical.accepted_at IS NULL
        )
      `,
      `
      CREATE UNIQUE INDEX supadrive_team_invites_one_pending_idx
      ON supadrive_team_invites(
        team_id,
        (CASE WHEN accepted_at IS NULL THEN email ELSE NULL END)
      )
      `,
    ],
  },
  {
    id: "016_tenant_relationship_constraints",
    sql: [
      `
      CREATE UNIQUE INDEX supadrive_workspaces_id_team_id_key
      ON supadrive_workspaces (id, team_id)
      `,
      `
      CREATE UNIQUE INDEX supadrive_file_space_items_id_file_space_id_key
      ON supadrive_file_space_items (id, file_space_id)
      `,
      `
      ALTER TABLE supadrive_file_spaces
      ADD CONSTRAINT supadrive_file_spaces_workspace_team_fkey
      FOREIGN KEY (workspace_id, team_id)
      REFERENCES supadrive_workspaces (id, team_id)
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD CONSTRAINT supadrive_file_space_items_parent_file_space_fkey
      FOREIGN KEY (parent_item_id, file_space_id)
      REFERENCES supadrive_file_space_items (id, file_space_id)
      `,
      `
      ALTER TABLE supadrive_folder_grants
      ADD CONSTRAINT supadrive_folder_grants_folder_file_space_fkey
      FOREIGN KEY (folder_item_id, file_space_id)
      REFERENCES supadrive_file_space_items (id, file_space_id)
      `,
    ],
  },
  {
    id: "017_shared_rate_limits",
    sql: `
      CREATE TABLE supadrive_rate_limit_windows (
        key text PRIMARY KEY,
        count bigint NOT NULL CHECK (count > 0),
        expires_at timestamptz NOT NULL
      );

      CREATE INDEX supadrive_rate_limit_windows_expires_at_idx
      ON supadrive_rate_limit_windows (expires_at);
    `,
  },
  {
    id: "018_migrate_session_digests",
    sql: [],
    async run(client) {
      for (;;) {
        const rows = (await client.query<{ token: string }>(`
          SELECT token FROM supadrive_sessions WHERE token NOT LIKE 'sha256:%' ORDER BY token LIMIT 500
        `)).rows;
        if (rows.length === 0) return;
        for (const { token } of rows) {
          await client.query("UPDATE supadrive_sessions SET token = $2 WHERE token = $1", [token, sessionTokenDigest(token)]);
        }
      }
    },
  },
  {
    id: "019_claimed_object_garbage",
    sql: `
      ALTER TABLE supadrive_file_space_garbage_candidates
        ADD COLUMN team_id text,
        ADD COLUMN storage_prefix text,
        ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        ADD COLUMN next_attempt_at timestamptz,
        ADD COLUMN claim_token text,
        ADD COLUMN claim_expires_at timestamptz,
        ADD COLUMN last_error text,
        ADD COLUMN completed_at timestamptz;

      UPDATE supadrive_file_space_garbage_candidates
      SET next_attempt_at = unreferenced_at WHERE next_attempt_at IS NULL;

      ALTER TABLE supadrive_file_space_garbage_candidates ALTER COLUMN next_attempt_at SET NOT NULL;

      CREATE INDEX supadrive_file_space_garbage_candidates_ready_idx
      ON supadrive_file_space_garbage_candidates (next_attempt_at, unreferenced_at, object_key)
      WHERE completed_at IS NULL;

      CREATE INDEX supadrive_file_space_garbage_candidates_claim_idx
      ON supadrive_file_space_garbage_candidates (claim_expires_at) WHERE completed_at IS NULL;
    `,
    async run(client) {
      const locations = (await client.query<{
        team_id: string; workspace_id: string; prefix: string | null;
        bucket: string; region: string; endpoint_url: string | null;
      }>(`
        SELECT w.team_id, w.id AS workspace_id, s.prefix, s.bucket, s.region, s.endpoint_url
        FROM supadrive_workspaces w JOIN supadrive_storage_locations s ON s.team_id = w.team_id
      `)).rows;
      const candidates = (await client.query<{ file_space_id: string; object_key: string; object_version_id: string }>(`
        SELECT file_space_id, object_key, object_version_id FROM supadrive_file_space_garbage_candidates
        WHERE team_id IS NULL
      `)).rows;
      for (const candidate of candidates) {
        // Old rows may outlive their Space. Recover only canonical keys whose
        // workspace and storage location are still known to the server.
        const location = locations.find((location) => candidate.object_key.startsWith(
          `${joinPrefix(location.prefix ?? "", location.team_id, location.workspace_id, candidate.file_space_id)}/`,
        ));
        if (!location) continue;
        await client.query(`
          UPDATE supadrive_file_space_garbage_candidates
          SET team_id = $4, storage_prefix = $5, bucket = $6, region = $7, endpoint_url = $8
          WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
        `, [candidate.file_space_id, candidate.object_key, candidate.object_version_id,
          location.team_id, joinPrefix(location.prefix ?? "", location.team_id, location.workspace_id, candidate.file_space_id),
          location.bucket, location.region, location.endpoint_url]);
      }
    },
  },
];

export async function runMigrations(database: Database): Promise<string[]> {
  return await database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(1112688469, 1296978823)");

    await client.query(`
      CREATE TABLE IF NOT EXISTS supadrive_schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL
      )
    `);

    const applied = await client.query<{ id: string }>("SELECT id FROM supadrive_schema_migrations");
    const appliedIDs = new Set(applied.rows.map((row) => row.id));
    const appliedNow: string[] = [];

    for (const migration of migrations) {
      if (appliedIDs.has(migration.id)) {
        continue;
      }
      const statements = Array.isArray(migration.sql) ? migration.sql : [migration.sql];
      for (const statement of statements) {
        await client.query(statement);
      }
      await migration.run?.(client);
      await client.query("INSERT INTO supadrive_schema_migrations (id, applied_at) VALUES ($1, $2)", [migration.id, new Date().toISOString()]);
      appliedNow.push(migration.id);
    }

    return appliedNow;
  });
}
