import type { AccessKeySummary, CreatedAccessKey } from "../contracts/access-keys.js";
import type { FileSpace, GrantedFileSpaceAccess, Workspace } from "../contracts/account.js";
import type { Database } from "../db/postgres.js";
import { generateAccessKeySecret } from "../services/access-key.js";
import type { NewAccessKeyRecord, SessionRecord } from "./account-store.js";
import { accessKeyColumns, accessKeyFromRow, type AccessKeyRow } from "./postgres-account-rows.js";
import { prefixedID } from "./store-helpers.js";

export type AccessKeyStoreHost = {
  database: Database;
  requireSession(input: { token: string; now: Date }): Promise<SessionRecord>;
  isTeamMember(teamID: string, userID: string): Promise<boolean>;
  workspaceByID(workspaceID: string): Promise<Workspace | null>;
  fileSpaceByID(fileSpaceID: string): Promise<FileSpace | null>;
  canAccessFileSpace(userID: string, fileSpaceID: string, minAccess: "read" | "write"): Promise<boolean>;
};

async function requireScopedFileSpace(
  host: AccessKeyStoreHost,
  input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  },
  minAccess: "read" | "write",
  deniedError: "forbidden" | "filespace not found",
): Promise<SessionRecord> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  if (!await host.isTeamMember(input.teamID, session.userID)) {
    throw new Error("team not found");
  }
  const workspace = await host.workspaceByID(input.workspaceID);
  const fileSpace = await host.fileSpaceByID(input.fileSpaceID);
  if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
    throw new Error("filespace not found");
  }
  if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
    throw new Error("filespace not found");
  }
  if (!await host.canAccessFileSpace(session.userID, fileSpace.id, minAccess)) {
    throw new Error(deniedError);
  }
  return session;
}

export async function createAccessKey(
  host: AccessKeyStoreHost,
  input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    name: string;
    access: GrantedFileSpaceAccess;
    branchID?: string;
    expiresAt: string | null;
    token: string;
    now: Date;
  },
): Promise<CreatedAccessKey> {
  const session = await requireScopedFileSpace(host, input, "write", "forbidden");
  return insertAccessKey(host.database, {
    teamID: input.teamID,
    workspaceID: input.workspaceID,
    fileSpaceID: input.fileSpaceID,
    branchID: input.branchID ?? null,
    name: input.name,
    access: input.access,
    isAdmin: false,
    ownerType: "user",
    parentKeyID: null,
    createdBy: session.userID,
    expiresAt: input.expiresAt,
    now: input.now,
  });
}

export async function listAccessKeys(
  host: AccessKeyStoreHost,
  input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  },
): Promise<AccessKeySummary[]> {
  await requireScopedFileSpace(host, input, "read", "filespace not found");
  const rows = (await host.database.query<AccessKeyRow>(`
    SELECT ${accessKeyColumns}
    FROM supadrive_access_keys
    WHERE team_id = $1 AND workspace_id = $2 AND file_space_id = $3
    ORDER BY created_at DESC, id ASC
  `, [input.teamID, input.workspaceID, input.fileSpaceID])).rows;
  return rows.map(accessKeyFromRow);
}

export async function insertAccessKey(database: Database, input: NewAccessKeyRecord): Promise<CreatedAccessKey> {
  const { secret, keyPrefix, keyHash } = generateAccessKeySecret();
  const row = (await database.query<AccessKeyRow>(`
    INSERT INTO supadrive_access_keys (
      id, team_id, workspace_id, file_space_id, branch_id, name, key_prefix, key_hash,
      access, is_admin, owner_type, parent_key_id, created_by, created_at, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    RETURNING ${accessKeyColumns}
  `, [
    prefixedID("key"),
    input.teamID,
    input.workspaceID,
    input.fileSpaceID,
    input.branchID,
    input.name,
    keyPrefix,
    keyHash,
    input.isAdmin ? "write" : input.access,
    input.isAdmin,
    input.ownerType,
    input.parentKeyID,
    input.createdBy,
    input.now.toISOString(),
    input.expiresAt,
  ])).rows[0]!;
  return { ...accessKeyFromRow(row), secret };
}

export async function accessKeyByID(database: Database, keyID: string): Promise<AccessKeySummary | null> {
  const row = (await database.query<AccessKeyRow>(`
    SELECT ${accessKeyColumns} FROM supadrive_access_keys WHERE id = $1
  `, [keyID])).rows[0];
  return row ? accessKeyFromRow(row) : null;
}

export async function listAccessKeyRecords(
  database: Database,
  filter: { teamID?: string; workspaceID?: string; createdBy?: string },
): Promise<AccessKeySummary[]> {
  const rows = (await database.query<AccessKeyRow>(`
    SELECT ${accessKeyColumns}
    FROM supadrive_access_keys
    WHERE ($1::text IS NULL OR team_id = $1)
      AND ($2::text IS NULL OR workspace_id = $2)
      AND ($3::text IS NULL OR created_by = $3)
    ORDER BY created_at DESC, id ASC
  `, [filter.teamID ?? null, filter.workspaceID ?? null, filter.createdBy ?? null])).rows;
  return rows.map(accessKeyFromRow);
}

export async function revokeAccessKeyIDs(
  database: Database,
  input: { keyIDs: string[]; now: Date },
): Promise<void> {
  await database.transaction(async (client) => {
    for (const keyID of input.keyIDs) {
      await client.query(`
        UPDATE supadrive_access_keys SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL
      `, [keyID, input.now.toISOString()]);
    }
  });
}

export async function revokeAccessKey(
  host: AccessKeyStoreHost,
  input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    keyID: string;
    token: string;
    now: Date;
  },
): Promise<void> {
  await requireScopedFileSpace(host, input, "write", "forbidden");
  const result = await host.database.query(`
    UPDATE supadrive_access_keys
    SET revoked_at = COALESCE(revoked_at, $5)
    WHERE id = $1 AND team_id = $2 AND workspace_id = $3 AND file_space_id = $4
    RETURNING id
  `, [input.keyID, input.teamID, input.workspaceID, input.fileSpaceID, input.now.toISOString()]);
  if (result.rowCount !== 1) {
    throw new Error("access key not found");
  }
}
