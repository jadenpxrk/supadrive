import type { GrantedFileSpaceAccess } from "../contracts/account.js";
import type { E2eeDeviceRecord, E2eeDeviceStatus, E2eeOwnerState } from "../contracts/e2ee.js";
import type { Database, Queryable } from "../db/postgres.js";
import { iso } from "./postgres-account-rows.js";

type E2eeDeviceRow = {
  file_space_id: string;
  device_fingerprint: string;
  public_key_base64: string;
  wrapped_drive_key: string | null;
  status: E2eeDeviceStatus;
  access: "read" | "write";
  signing_generation: number | string;
  requested_by: string | null;
  granted_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const e2eeDeviceColumns = `file_space_id, device_fingerprint, public_key_base64, wrapped_drive_key, status, access,
  signing_generation, requested_by, granted_by, created_at, updated_at`;

function e2eeDeviceFromRow(row: E2eeDeviceRow): E2eeDeviceRecord {
  return {
    fileSpaceID: row.file_space_id,
    deviceFingerprint: row.device_fingerprint,
    publicKeyBase64: row.public_key_base64,
    wrappedDriveKey: row.wrapped_drive_key,
    status: row.status,
    access: row.access,
    signingGeneration: Number(row.signing_generation),
    requestedBy: row.requested_by,
    grantedBy: row.granted_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function e2eeOwnerState(client: Queryable, fileSpaceID: string): Promise<E2eeOwnerState> {
  const row = (await client.query<{
    e2ee_owner_fingerprint: string | null;
    e2ee_signing_public_key: string | null;
    e2ee_signing_generation: number | string;
  }>(`
    SELECT e2ee_owner_fingerprint, e2ee_signing_public_key, e2ee_signing_generation
    FROM supadrive_file_spaces WHERE id = $1
  `, [fileSpaceID])).rows[0];
  if (!row) throw new Error("filespace not found");
  return {
    fileSpaceID,
    ownerFingerprint: row.e2ee_owner_fingerprint,
    signingPublicKey: row.e2ee_signing_public_key,
    signingGeneration: Number(row.e2ee_signing_generation),
  };
}

export async function setE2eeOwner(
  database: Database,
  input: { fileSpaceID: string; ownerFingerprint: string; signingPublicKey: string },
): Promise<E2eeOwnerState> {
  await database.query(`
    UPDATE supadrive_file_spaces SET e2ee_owner_fingerprint = $2, e2ee_signing_public_key = $3 WHERE id = $1
  `, [input.fileSpaceID, input.ownerFingerprint, input.signingPublicKey]);
  return await e2eeOwnerState(database, input.fileSpaceID);
}

export async function rotateE2eeSigning(
  database: Database,
  input: {
    fileSpaceID: string;
    signingPublicKey: string;
    rewrappedGrants: Array<{ deviceFingerprint: string; wrappedDriveKey: string }>;
    now: Date;
  },
): Promise<E2eeOwnerState> {
  return await database.transaction(async (client) => {
    await client.query(`
      UPDATE supadrive_file_spaces
      SET e2ee_signing_public_key = $2, e2ee_signing_generation = e2ee_signing_generation + 1
      WHERE id = $1
    `, [input.fileSpaceID, input.signingPublicKey]);
    const state = await e2eeOwnerState(client, input.fileSpaceID);
    for (const grant of input.rewrappedGrants) {
      await client.query(`
        UPDATE supadrive_e2ee_devices
        SET wrapped_drive_key = $3, signing_generation = $4, updated_at = $5
        WHERE file_space_id = $1 AND device_fingerprint = $2 AND status = 'granted'
      `, [input.fileSpaceID, grant.deviceFingerprint, grant.wrappedDriveKey, state.signingGeneration, input.now.toISOString()]);
    }
    return state;
  });
}

export async function upsertE2eeDeviceRequest(
  database: Database,
  input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    publicKeyBase64: string;
    access: GrantedFileSpaceAccess;
    requestedBy: string;
    now: Date;
  },
): Promise<E2eeDeviceRecord> {
  const row = (await database.query<E2eeDeviceRow>(`
    INSERT INTO supadrive_e2ee_devices (
      file_space_id, device_fingerprint, public_key_base64, wrapped_drive_key, status, access,
      requested_by, granted_by, created_at, updated_at
    ) VALUES ($1, $2, $3, NULL, 'pending', $4, $5, NULL, $6, $6)
    ON CONFLICT (file_space_id, device_fingerprint) DO UPDATE SET
      public_key_base64 = EXCLUDED.public_key_base64,
      wrapped_drive_key = NULL,
      status = 'pending',
      access = EXCLUDED.access,
      requested_by = EXCLUDED.requested_by,
      granted_by = NULL,
      updated_at = EXCLUDED.updated_at
    RETURNING ${e2eeDeviceColumns}
  `, [input.fileSpaceID, input.deviceFingerprint, input.publicKeyBase64, input.access, input.requestedBy, input.now.toISOString()])).rows[0]!;
  return e2eeDeviceFromRow(row);
}

export async function e2eeDevices(
  database: Database,
  input: { fileSpaceID: string; status?: E2eeDeviceStatus },
): Promise<E2eeDeviceRecord[]> {
  const rows = (await database.query<E2eeDeviceRow>(`
    SELECT ${e2eeDeviceColumns}
    FROM supadrive_e2ee_devices
    WHERE file_space_id = $1 AND ($2::text IS NULL OR status = $2)
    ORDER BY created_at ASC, device_fingerprint ASC
  `, [input.fileSpaceID, input.status ?? null])).rows;
  return rows.map(e2eeDeviceFromRow);
}

export async function e2eeDevice(
  database: Database,
  input: { fileSpaceID: string; deviceFingerprint: string },
): Promise<E2eeDeviceRecord | null> {
  const row = (await database.query<E2eeDeviceRow>(`
    SELECT ${e2eeDeviceColumns}
    FROM supadrive_e2ee_devices
    WHERE file_space_id = $1 AND device_fingerprint = $2
  `, [input.fileSpaceID, input.deviceFingerprint])).rows[0];
  return row ? e2eeDeviceFromRow(row) : null;
}

export async function updateE2eeDevice(
  database: Database,
  input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    status: E2eeDeviceStatus;
    wrappedDriveKey: string | null;
    access?: GrantedFileSpaceAccess;
    grantedBy?: string;
    now: Date;
  },
): Promise<E2eeDeviceRecord | null> {
  const owner = await e2eeOwnerState(database, input.fileSpaceID);
  const row = (await database.query<E2eeDeviceRow>(`
    UPDATE supadrive_e2ee_devices
    SET status = $3,
      wrapped_drive_key = $4,
      access = COALESCE($5, access),
      granted_by = COALESCE($6, granted_by),
      signing_generation = CASE WHEN $3 = 'granted' THEN $7 ELSE signing_generation END,
      updated_at = $8
    WHERE file_space_id = $1 AND device_fingerprint = $2
    RETURNING ${e2eeDeviceColumns}
  `, [
    input.fileSpaceID,
    input.deviceFingerprint,
    input.status,
    input.wrappedDriveKey,
    input.access ?? null,
    input.grantedBy ?? null,
    owner.signingGeneration,
    input.now.toISOString(),
  ])).rows[0];
  return row ? e2eeDeviceFromRow(row) : null;
}
