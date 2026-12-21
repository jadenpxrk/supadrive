import { createHash } from "node:crypto";

import type { EncryptionMode } from "../contracts/account.js";
import type { AcquireFileLockResult, FileLockType } from "../contracts/files-api.js";
import type { Database } from "../db/postgres.js";
import type {
  FileLockScope,
  FileSpaceAuthScope,
  FileSpaceEncryptionRecord,
  RotatedFileSpaceEncryptionKey,
  StorageDefaults,
  TeamStorageConfigRecord,
} from "./account-store.js";
import { findLockConflict } from "./file-locks.js";
import { fileLockColumns, fileLockFromRow, type FileLockRow } from "./postgres-account-rows.js";
import { activeFileLocks } from "./postgres-item-storage.js";

function advisoryLockKey(value: string): number {
  return createHash("sha256").update(value, "utf8").digest().readInt32BE(0);
}

export async function fileSpaceEncryption(
  database: Database,
  input: { teamID: string; workspaceID: string; fileSpaceID: string },
): Promise<FileSpaceEncryptionRecord> {
  const row = (await database.query<{
    id: string;
    encryption_mode: EncryptionMode;
    kms_key_arn: string | null;
    wrapped_dek: string | null;
    dek_version: number | string;
  }>(`
    SELECT id, encryption_mode, kms_key_arn, wrapped_dek, dek_version
    FROM supadrive_file_spaces
    WHERE id = $1 AND team_id = $2 AND workspace_id = $3
  `, [input.fileSpaceID, input.teamID, input.workspaceID])).rows[0];
  if (!row) {
    throw new Error("filespace not found");
  }
  return {
    fileSpaceID: row.id,
    encryptionMode: row.encryption_mode,
    kmsKeyArn: row.kms_key_arn,
    wrappedDek: row.wrapped_dek,
    dekVersion: Number(row.dek_version),
  };
}

export async function fileSpaceEncryptionKeyVersion(
  database: Database,
  input: FileSpaceAuthScope & { dekVersion?: number },
): Promise<FileSpaceEncryptionRecord> {
  const current = await fileSpaceEncryption(database, input);
  if (input.dekVersion === undefined || input.dekVersion === current.dekVersion) return current;
  const row = (await database.query<{ wrapped_dek: string; kms_key_arn: string | null; dek_version: number | string }>(`
    SELECT wrapped_dek, kms_key_arn, dek_version
    FROM supadrive_file_space_keys
    WHERE file_space_id = $1 AND dek_version = $2
  `, [current.fileSpaceID, input.dekVersion])).rows[0];
  if (!row) throw new Error("encryption key version not found");
  return { ...current, kmsKeyArn: row.kms_key_arn, wrappedDek: row.wrapped_dek, dekVersion: Number(row.dek_version) };
}

export async function rotateFileSpaceEncryptionKey(
  database: Database,
  input: FileSpaceAuthScope & { wrappedDek: string; kmsKeyArn?: string | null },
): Promise<RotatedFileSpaceEncryptionKey> {
  return await database.transaction(async (client) => {
    const row = (await client.query<{ encryption_mode: EncryptionMode; kms_key_arn: string | null; dek_version: number | string }>(`
      SELECT encryption_mode, kms_key_arn, dek_version
      FROM supadrive_file_spaces
      WHERE id = $1 AND team_id = $2 AND workspace_id = $3
      FOR UPDATE
    `, [input.fileSpaceID, input.teamID, input.workspaceID])).rows[0];
    if (!row) throw new Error("filespace not found");
    if (row.encryption_mode !== "managed_kms") {
      throw new Error("encryption key rotation requires a managed_kms filespace");
    }
    const dekVersion = Number(row.dek_version) + 1;
    const kmsKeyArn = input.kmsKeyArn === undefined ? row.kms_key_arn : input.kmsKeyArn;
    await client.query(`
      INSERT INTO supadrive_file_space_keys (file_space_id, dek_version, wrapped_dek, kms_key_arn, created_at)
      VALUES ($1, $2, $3, $4, $5)
    `, [input.fileSpaceID, dekVersion, input.wrappedDek, kmsKeyArn, input.now.toISOString()]);
    await client.query(`
      UPDATE supadrive_file_spaces SET dek_version = $2, wrapped_dek = $3, kms_key_arn = $4 WHERE id = $1
    `, [input.fileSpaceID, dekVersion, input.wrappedDek, kmsKeyArn]);
    return { fileSpaceID: input.fileSpaceID, encryptionMode: "managed_kms" as const, kmsKeyArn, dekVersion };
  });
}

export async function acquireFileLock(
  database: Database,
  input: FileLockScope & {
    ownerID: string;
    lockType: FileLockType;
    rangeStart: number;
    rangeEnd: number;
    ttlSeconds: number;
  },
): Promise<AcquireFileLockResult> {
  return await database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
      advisoryLockKey(`${input.fileSpaceID}:${input.branchID}`),
      advisoryLockKey(input.itemID),
    ]);
    const conflict = findLockConflict(await activeFileLocks(client, input), input);
    if (conflict) return { status: "conflict" as const, conflict };
    const expiresAt = new Date(input.now.getTime() + input.ttlSeconds * 1_000).toISOString();
    const row = (await client.query<FileLockRow>(`
      INSERT INTO supadrive_file_locks
        (file_space_id, branch_id, item_id, owner_id, lock_type, range_start, range_end, expires_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (file_space_id, branch_id, item_id, owner_id) DO UPDATE SET
        lock_type = EXCLUDED.lock_type,
        range_start = EXCLUDED.range_start,
        range_end = EXCLUDED.range_end,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
      RETURNING ${fileLockColumns}
    `, [
      input.fileSpaceID, input.branchID, input.itemID, input.ownerID, input.lockType,
      input.rangeStart, input.rangeEnd, expiresAt, input.now.toISOString(),
    ])).rows[0]!;
    return { status: "acquired" as const, lock: fileLockFromRow(row) };
  });
}

export async function releaseFileLock(
  database: Database,
  input: FileLockScope & { ownerID: string },
): Promise<{ released: boolean }> {
  const result = await database.query(`
    DELETE FROM supadrive_file_locks
    WHERE file_space_id = $1 AND branch_id = $2 AND item_id = $3 AND owner_id = $4 AND expires_at > $5
  `, [input.fileSpaceID, input.branchID, input.itemID, input.ownerID, input.now.toISOString()]);
  return { released: (result.rowCount ?? 0) > 0 };
}

type TeamStorageWriteInput = {
  teamID: string;
  now: Date;
  bucket: string;
  region: string;
  endpointURL?: string;
  prefix: string;
  accessKeyIDEnc?: string;
  secretAccessKeyEnc?: string;
  iamRoleArn?: string;
  kmsKeyArn?: string;
};

async function writeTeamStorageConfig(
  database: Database,
  input: TeamStorageWriteInput & { isCustom: boolean },
): Promise<TeamStorageConfigRecord> {
  const updatedAt = input.now.toISOString();
  await database.query(`
    INSERT INTO supadrive_storage_locations (
      team_id, bucket, region, endpoint_url, prefix,
      access_key_id_enc, secret_access_key_enc, iam_role_arn, kms_key_arn, is_custom, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (team_id) DO UPDATE SET
      bucket = EXCLUDED.bucket,
      region = EXCLUDED.region,
      endpoint_url = EXCLUDED.endpoint_url,
      prefix = EXCLUDED.prefix,
      access_key_id_enc = EXCLUDED.access_key_id_enc,
      secret_access_key_enc = EXCLUDED.secret_access_key_enc,
      iam_role_arn = EXCLUDED.iam_role_arn,
      kms_key_arn = EXCLUDED.kms_key_arn,
      is_custom = EXCLUDED.is_custom,
      updated_at = EXCLUDED.updated_at
  `, [
    input.teamID,
    input.bucket,
    input.region,
    input.endpointURL ?? null,
    input.prefix,
    input.accessKeyIDEnc ?? null,
    input.secretAccessKeyEnc ?? null,
    input.iamRoleArn ?? null,
    input.kmsKeyArn ?? null,
    input.isCustom,
    updatedAt,
  ]);
  return {
    teamID: input.teamID,
    bucket: input.bucket,
    region: input.region,
    ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
    prefix: input.prefix,
    isCustom: input.isCustom,
    ...(input.accessKeyIDEnc ? { accessKeyIDEnc: input.accessKeyIDEnc } : {}),
    ...(input.secretAccessKeyEnc ? { secretAccessKeyEnc: input.secretAccessKeyEnc } : {}),
    ...(input.iamRoleArn ? { iamRoleArn: input.iamRoleArn } : {}),
    ...(input.kmsKeyArn ? { kmsKeyArn: input.kmsKeyArn } : {}),
    updatedAt,
  };
}

export async function setTeamStorageConfig(
  database: Database,
  input: TeamStorageWriteInput,
): Promise<TeamStorageConfigRecord> {
  return writeTeamStorageConfig(database, { ...input, isCustom: true });
}

export async function deleteTeamStorageConfig(
  database: Database,
  input: {
    teamID: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<TeamStorageConfigRecord> {
  return writeTeamStorageConfig(database, {
    teamID: input.teamID,
    now: input.now,
    bucket: input.storage.bucket,
    region: input.storage.region,
    endpointURL: input.storage.endpointURL,
    prefix: input.storage.prefix,
    isCustom: false,
  });
}
