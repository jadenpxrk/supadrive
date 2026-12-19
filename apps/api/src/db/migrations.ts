import { randomUUID } from "node:crypto";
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
  {
    id: "020_metadata_foundation",
    sql: [
      `
      ALTER TABLE supadrive_file_spaces
      ADD COLUMN case_sensitive boolean NOT NULL DEFAULT false
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN branch_id text NOT NULL DEFAULT 'main'
      `,
      `
      ALTER TABLE supadrive_file_space_items
      DROP CONSTRAINT IF EXISTS supadrive_file_space_items_kind_check
      `,
      `
      ALTER TABLE supadrive_file_space_items
      DROP CONSTRAINT IF EXISTS supadrive_file_space_items_constraint_1
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD CONSTRAINT supadrive_file_space_items_kind_check
      CHECK (kind IN ('file', 'folder', 'symlink'))
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN mode integer
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN link_target text
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN name_key text
      `,
      `
      UPDATE supadrive_file_space_items
      SET name_key = lower(name)
      WHERE name_key IS NULL
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ALTER COLUMN name_key SET NOT NULL
      `,
      `
      DROP INDEX IF EXISTS supadrive_file_space_items_sibling_name_key
      `,
      `
      CREATE UNIQUE INDEX supadrive_file_space_items_sibling_name_key
      ON supadrive_file_space_items(file_space_id, branch_id, coalesce(parent_item_id, ''), name_key)
      WHERE deleted_at IS NULL
      `,
      `
      CREATE INDEX supadrive_file_space_items_branch_parent_id_idx
      ON supadrive_file_space_items(file_space_id, branch_id, parent_item_id, id)
      `,
      `
      CREATE INDEX supadrive_file_space_items_file_space_object_key_idx
      ON supadrive_file_space_items(file_space_id, object_key)
      WHERE object_key IS NOT NULL
      `,
    ],
  },
  {
    id: "021_access_keys",
    sql: [
      `
      CREATE TABLE supadrive_access_keys (
        id text PRIMARY KEY,
        team_id text NOT NULL REFERENCES supadrive_teams(id) ON DELETE CASCADE,
        workspace_id text NOT NULL REFERENCES supadrive_workspaces(id) ON DELETE CASCADE,
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        branch_id text,
        name text NOT NULL,
        key_prefix text NOT NULL,
        key_hash text NOT NULL UNIQUE,
        access text NOT NULL CHECK (access IN ('read', 'write')),
        created_by text NOT NULL REFERENCES supadrive_users(id),
        created_at timestamptz NOT NULL,
        expires_at timestamptz,
        revoked_at timestamptz,
        last_used_at timestamptz
      )
      `,
      `
      CREATE INDEX supadrive_access_keys_file_space_idx
      ON supadrive_access_keys(file_space_id, created_at)
      `,
      `
      CREATE INDEX supadrive_access_keys_team_idx
      ON supadrive_access_keys(team_id, file_space_id)
      `,
    ],
  },
  {
    id: "022_blobs_branches_versions",
    sql: [
      `
      CREATE TABLE supadrive_blobs (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        object_key text NOT NULL,
        content_sha256 text,
        size_bytes bigint NOT NULL DEFAULT 0,
        ref_count integer NOT NULL DEFAULT 1 CHECK (ref_count >= 0),
        created_at timestamptz NOT NULL,
        PRIMARY KEY (file_space_id, object_key)
      )
      `,
      `
      CREATE INDEX supadrive_blobs_sha256_idx
      ON supadrive_blobs(file_space_id, content_sha256)
      WHERE content_sha256 IS NOT NULL
      `,
      `
      CREATE TABLE supadrive_branches (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        id text NOT NULL,
        parent_branch_id text,
        base_revision bigint NOT NULL DEFAULT 0,
        head_revision bigint NOT NULL DEFAULT 0,
        created_by text,
        created_at timestamptz NOT NULL,
        deleted_at timestamptz,
        PRIMARY KEY (file_space_id, id)
      )
      `,
      `
      CREATE TABLE supadrive_branch_tombstones (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        branch_id text NOT NULL,
        item_id text NOT NULL,
        deleted_at timestamptz NOT NULL,
        revision bigint NOT NULL,
        PRIMARY KEY (file_space_id, branch_id, item_id)
      )
      `,
      `
      CREATE TABLE supadrive_file_versions (
        id text PRIMARY KEY,
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        branch_id text NOT NULL DEFAULT 'main',
        item_id text NOT NULL,
        version bigint NOT NULL,
        revision bigint NOT NULL,
        name text NOT NULL,
        parent_item_id text,
        kind text NOT NULL CHECK (kind IN ('file', 'folder', 'symlink')),
        size_bytes bigint,
        content_type text,
        mode integer,
        link_target text,
        object_key text,
        object_etag text,
        object_version_id text,
        content_sha256 text,
        chunk_size_bytes integer,
        chunks jsonb,
        created_at timestamptz NOT NULL
      )
      `,
      `
      CREATE INDEX supadrive_file_versions_item_idx
      ON supadrive_file_versions(file_space_id, branch_id, item_id, version DESC)
      `,
      `
      CREATE INDEX supadrive_file_versions_branch_rev_idx
      ON supadrive_file_versions(file_space_id, branch_id, revision)
      `,
      `
      CREATE INDEX supadrive_file_versions_object_key_idx
      ON supadrive_file_versions(file_space_id, object_key)
      WHERE object_key IS NOT NULL
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN content_sha256 text
      `,
      `
      ALTER TABLE supadrive_file_space_items
      ADD COLUMN origin_item_id text
      `,
    ],
    async run(client) {
      const spaces = (await client.query<{
        id: string;
        created_by: string;
        created_at: Date | string;
        revision: number | string | null;
      }>(`
        SELECT fs.id, fs.created_by, fs.created_at, r.revision
        FROM supadrive_file_spaces fs
        LEFT JOIN supadrive_file_space_revisions r ON r.file_space_id = fs.id
      `)).rows;
      for (const space of spaces) {
        const rev = Number(space.revision ?? 0);
        await client.query(`
          INSERT INTO supadrive_branches (file_space_id, id, parent_branch_id, base_revision, head_revision, created_by, created_at)
          VALUES ($1, 'main', NULL, 0, $2, $3, $4)
          ON CONFLICT (file_space_id, id) DO NOTHING
        `, [space.id, rev, space.created_by, space.created_at instanceof Date ? space.created_at.toISOString() : space.created_at]);
      }

      const items = (await client.query<{
        id: string;
        file_space_id: string;
        branch_id: string;
        parent_item_id: string | null;
        kind: string;
        name: string;
        mode: number | null;
        link_target: string | null;
        version: number | string;
        size_bytes: number | string | null;
        content_type: string | null;
        modified_at: Date | string;
        object_key: string | null;
        object_etag: string | null;
        object_version_id: string | null;
        chunk_size_bytes: number | string | null;
        chunks: Array<Record<string, unknown>> | null;
      }>(`
        SELECT id, file_space_id, branch_id, parent_item_id, kind, name, mode, link_target,
               version, size_bytes, content_type, modified_at, object_key, object_etag,
               object_version_id, chunk_size_bytes, chunks
        FROM supadrive_file_space_items
        WHERE deleted_at IS NULL
      `)).rows;

      for (const item of items) {
        const createdAt = item.modified_at instanceof Date ? item.modified_at.toISOString() : item.modified_at;
        await client.query(`
          INSERT INTO supadrive_file_versions (
            id, file_space_id, branch_id, item_id, version, revision, name, parent_item_id, kind,
            size_bytes, content_type, mode, link_target, object_key, object_etag, object_version_id,
            content_sha256, chunk_size_bytes, chunks, created_at
          ) VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NULL, $16, $17, $18)
        `, [
          `ver_${randomUUID().replace(/-/g, "")}`,
          item.file_space_id,
          item.branch_id ?? "main",
          item.id,
          Number(item.version),
          item.name,
          item.parent_item_id,
          item.kind,
          item.size_bytes == null ? null : Number(item.size_bytes),
          item.content_type,
          item.mode,
          item.link_target,
          item.object_key,
          item.object_etag,
          item.object_version_id,
          item.chunk_size_bytes == null ? null : Number(item.chunk_size_bytes),
          item.chunks ? JSON.stringify(item.chunks) : null,
          createdAt,
        ]);
        const keys = new Set<string>();
        if (item.object_key) keys.add(item.object_key);
        for (const chunk of item.chunks ?? []) {
          if (typeof chunk.key === "string") keys.add(chunk.key);
        }
        for (const key of keys) {
          await client.query(`
            INSERT INTO supadrive_blobs (file_space_id, object_key, content_sha256, size_bytes, ref_count, created_at)
            VALUES ($1, $2, NULL, $3, 1, $4)
            ON CONFLICT (file_space_id, object_key) DO UPDATE SET ref_count = supadrive_blobs.ref_count + 1
          `, [item.file_space_id, key, item.object_key === key && item.size_bytes != null ? Number(item.size_bytes) : 0, createdAt]);
        }
      }
    },
  },
  {
    id: "023_encryption_and_byo_storage",
    sql: [
      `
      ALTER TABLE supadrive_file_spaces
        ADD COLUMN encryption_mode text NOT NULL DEFAULT 'none' CHECK (encryption_mode IN ('none', 'managed_kms', 'client_e2ee')),
        ADD COLUMN kms_key_arn text,
        ADD COLUMN wrapped_dek text,
        ADD COLUMN dek_version integer NOT NULL DEFAULT 1
      `,
      `
      ALTER TABLE supadrive_file_space_items
        ADD COLUMN encrypted boolean NOT NULL DEFAULT false,
        ADD COLUMN encryption_iv text
      `,
      `
      ALTER TABLE supadrive_file_versions
        ADD COLUMN encrypted boolean NOT NULL DEFAULT false,
        ADD COLUMN encryption_iv text
      `,
      `
      ALTER TABLE supadrive_storage_locations
        ADD COLUMN access_key_id_enc text,
        ADD COLUMN secret_access_key_enc text,
        ADD COLUMN iam_role_arn text,
        ADD COLUMN kms_key_arn text,
        ADD COLUMN is_custom boolean NOT NULL DEFAULT false,
        ADD COLUMN updated_at timestamptz
      `,
    ],
  },
  {
    id: "024_slabs_and_e2ee_client",
    sql: [
      `
      ALTER TABLE supadrive_file_space_items
        ADD COLUMN slab_offset bigint,
        ADD COLUMN slab_length bigint
      `,
      `
      ALTER TABLE supadrive_file_versions
        ADD COLUMN slab_offset bigint,
        ADD COLUMN slab_length bigint
      `,
    ],
  },
  {
    id: "025_dek_rotation_and_locks",
    sql: [
      `
      CREATE TABLE supadrive_file_space_keys (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        dek_version integer NOT NULL,
        wrapped_dek text NOT NULL,
        kms_key_arn text,
        created_at timestamptz NOT NULL DEFAULT NOW(),
        PRIMARY KEY (file_space_id, dek_version)
      )
      `,
      `
      INSERT INTO supadrive_file_space_keys (file_space_id, dek_version, wrapped_dek, kms_key_arn, created_at)
      SELECT id, dek_version, wrapped_dek, kms_key_arn, created_at
      FROM supadrive_file_spaces
      WHERE wrapped_dek IS NOT NULL
      ON CONFLICT DO NOTHING
      `,
      "ALTER TABLE supadrive_file_space_items ADD COLUMN IF NOT EXISTS dek_version integer",
      "ALTER TABLE supadrive_file_versions ADD COLUMN IF NOT EXISTS dek_version integer",
      "ALTER TABLE supadrive_blobs ADD COLUMN IF NOT EXISTS dek_version integer",
      `
      CREATE TABLE supadrive_file_locks (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        branch_id text NOT NULL,
        item_id text NOT NULL,
        owner_id text NOT NULL,
        lock_type text NOT NULL CHECK (lock_type IN ('read', 'write')),
        range_start bigint NOT NULL DEFAULT 0,
        range_end bigint NOT NULL DEFAULT -1,
        expires_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT NOW(),
        PRIMARY KEY (file_space_id, branch_id, item_id, owner_id)
      )
      `,
      "CREATE INDEX supadrive_file_locks_active_idx ON supadrive_file_locks (file_space_id, branch_id, item_id, expires_at)",
    ],
  },
  {
    id: "026_spacefs_parity",
    sql: [
      "ALTER TABLE supadrive_access_keys ALTER COLUMN file_space_id DROP NOT NULL",
      "ALTER TABLE supadrive_access_keys ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false",
      "ALTER TABLE supadrive_access_keys ADD COLUMN IF NOT EXISTS parent_key_id text",
      "ALTER TABLE supadrive_access_keys ADD COLUMN IF NOT EXISTS owner_type text NOT NULL DEFAULT 'user'",
      "CREATE INDEX IF NOT EXISTS supadrive_access_keys_parent_idx ON supadrive_access_keys (parent_key_id)",
      "ALTER TABLE supadrive_file_space_items ADD COLUMN IF NOT EXISTS inode_id text",
      "CREATE INDEX IF NOT EXISTS supadrive_file_space_items_inode_idx ON supadrive_file_space_items (file_space_id, branch_id, inode_id)",
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS storage_class text NOT NULL DEFAULT 'multi-zone'",
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS region text",
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS e2ee_owner_fingerprint text",
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS e2ee_signing_public_key text",
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS e2ee_signing_generation integer NOT NULL DEFAULT 1",
      `
      CREATE TABLE supadrive_e2ee_devices (
        file_space_id text NOT NULL REFERENCES supadrive_file_spaces(id) ON DELETE CASCADE,
        device_fingerprint text NOT NULL,
        public_key_base64 text NOT NULL,
        wrapped_drive_key text,
        status text NOT NULL CHECK (status IN ('pending', 'granted', 'revoked')),
        access text NOT NULL CHECK (access IN ('read', 'write')),
        signing_generation integer NOT NULL DEFAULT 1,
        requested_by text REFERENCES supadrive_users(id),
        granted_by text REFERENCES supadrive_users(id),
        created_at timestamptz NOT NULL DEFAULT NOW(),
        updated_at timestamptz NOT NULL DEFAULT NOW(),
        PRIMARY KEY (file_space_id, device_fingerprint)
      )
      `,
    ],
  },
  {
    id: "027_scale_indexes_and_quota",
    sql: [
      "ALTER TABLE supadrive_file_spaces ADD COLUMN IF NOT EXISTS used_bytes bigint NOT NULL DEFAULT 0",
      "CREATE INDEX IF NOT EXISTS supadrive_file_spaces_purge_at_idx ON supadrive_file_spaces (purge_at) WHERE purge_at IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS supadrive_file_space_items_chunked_idx ON supadrive_file_space_items (file_space_id) WHERE chunk_size_bytes IS NOT NULL",
      "ALTER TABLE supadrive_file_space_uploads ADD COLUMN IF NOT EXISTS team_id text",
      "ALTER TABLE supadrive_file_space_uploads ADD COLUMN IF NOT EXISTS expires_at timestamptz",
      "ALTER TABLE supadrive_file_space_uploads ADD COLUMN IF NOT EXISTS reserved_bytes bigint NOT NULL DEFAULT 0",
      "ALTER TABLE supadrive_file_space_uploads ADD COLUMN IF NOT EXISTS item_id text",
      "CREATE INDEX IF NOT EXISTS supadrive_file_space_uploads_team_expires_idx ON supadrive_file_space_uploads (team_id, expires_at)",
      "CREATE INDEX IF NOT EXISTS supadrive_file_space_uploads_file_space_idx ON supadrive_file_space_uploads (file_space_id)",
    ],
    async run(client) {
      const totals = (await client.query<{ file_space_id: string; total: number | string }>(`
        SELECT file_space_id, sum(size_bytes) AS total
        FROM supadrive_file_space_items
        WHERE kind = 'file' AND size_bytes IS NOT NULL
        GROUP BY file_space_id
      `)).rows;
      for (const row of totals) {
        await client.query("UPDATE supadrive_file_spaces SET used_bytes = $2 WHERE id = $1", [row.file_space_id, Number(row.total)]);
      }

      const uploads = (await client.query<{
        id: string;
        upload: { expiresAt?: string; reservedBytes?: number; item?: { id?: string } };
        team_id: string;
      }>(`
        SELECT u.id, u.upload, f.team_id
        FROM supadrive_file_space_uploads u
        JOIN supadrive_file_spaces f ON f.id = u.file_space_id
        WHERE u.team_id IS NULL OR u.expires_at IS NULL
      `)).rows;
      for (const row of uploads) {
        await client.query(`
          UPDATE supadrive_file_space_uploads
          SET team_id = $2, expires_at = $3, reserved_bytes = $4, item_id = $5
          WHERE id = $1
        `, [
          row.id,
          row.team_id,
          row.upload.expiresAt ?? null,
          Number(row.upload.reservedBytes ?? 0),
          row.upload.item?.id ?? null,
        ]);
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
