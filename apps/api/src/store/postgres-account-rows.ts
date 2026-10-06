import { randomUUID } from "crypto";

import type {
  FileSpace,
  Team,
  TeamRole,
  User,
  Workspace,
} from "../contracts/account.js";
import type { FileSpaceChange, FileSpaceItem } from "../contracts/files.js";
import type { Queryable } from "../db/postgres.js";
import { joinPrefix, type SessionRecord, type StorageDefaults } from "./account-store.js";
import { FileSpaceConflictError, isWholeFileCreateUpload, pendingUploadObjectKeys, type CommittedItemMutation, type PendingFileUpload, type UploadingItemMutation } from "./file-space-store.js";

export type UserRow = {
  id: string;
  email: string;
  name: string | null;
  created_at: Date | string;
};

export type SessionRow = {
  token: string;
  user_id: string;
  device_id: string;
  expires_at: Date | string;
};

export type TeamRow = {
  id: string;
  name: string;
  plan: string;
  quota_bytes: number | string;
  created_at: Date | string;
};

export type WorkspaceRow = {
  id: string;
  team_id: string;
  name: string;
  created_at: Date | string;
};

export type FileSpaceRow = {
  id: string;
  team_id: string;
  workspace_id: string;
  name: string;
  created_by: string;
  created_at: Date | string;
  purge_at: Date | string | null;
};

export const fileSpaceColumns = "id, team_id, workspace_id, name, created_by, created_at, purge_at";

export type InviteRow = {
  id: string;
  team_id: string;
  email: string;
  role: TeamRole;
  default_access: "read" | "write";
  invited_by_user_id: string;
  expires_at: Date | string;
  accepted_at: Date | string | null;
  created_at: Date | string;
};

export type StorageLocationRow = {
  bucket: string;
  region: string;
  endpoint_url: string | null;
  prefix: string;
};

export type FileSpaceItemRow = {
  id: string;
  file_space_id: string;
  parent_item_id: string | null;
  kind: "file" | "folder";
  name: string;
  version: number | string;
  size_bytes: number | string | null;
  content_type: string | null;
  modified_at: Date | string;
  object_key: string | null;
  object_etag: string | null;
  object_version_id: string | null;
  chunk_size_bytes: number | string | null;
  source: string | null;
  workspace: string | null;
  bucket: string | null;
  region: string | null;
  endpoint: string | null;
  tags: string[] | null;
  upload_status: string | null;
  chunks: Array<Record<string, unknown>> | null;
  deleted_at?: Date | string | null;
};


export function prefixedID(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function userFromRow(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name ?? undefined,
    createdAt: iso(row.created_at),
  };
}

export function sessionFromRow(row: SessionRow): SessionRecord {
  return {
    token: row.token,
    userID: row.user_id,
    deviceID: row.device_id,
    expiresAt: iso(row.expires_at),
  };
}

export function teamFromRow(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    plan: row.plan,
    quotaBytes: Number(row.quota_bytes),
    createdAt: iso(row.created_at),
  };
}

export function workspaceFromRow(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    teamID: row.team_id,
    name: row.name,
    createdAt: iso(row.created_at),
  };
}

export function fileSpaceFromRow(row: FileSpaceRow): FileSpace {
  return {
    id: row.id,
    teamID: row.team_id,
    workspaceID: row.workspace_id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    ...(row.purge_at ? { purgeAt: iso(row.purge_at) } : {}),
  };
}

export function fileSpaceItemFromRow(row: FileSpaceItemRow): FileSpaceItem {
  return {
    id: row.id,
    fileSpaceID: row.file_space_id,
    parentItemID: row.parent_item_id,
    kind: row.kind,
    name: row.name,
    version: Number(row.version),
    ...(row.size_bytes == null ? {} : { sizeBytes: Number(row.size_bytes) }),
    ...(row.content_type == null ? {} : { contentType: row.content_type }),
    modifiedAt: iso(row.modified_at),
    ...(row.object_key == null ? {} : { objectKey: row.object_key }),
    ...(row.object_etag == null ? {} : { objectETag: row.object_etag }),
    ...(row.object_version_id == null ? {} : { objectVersionID: row.object_version_id }),
    ...(row.chunk_size_bytes == null ? {} : { chunkSizeBytes: Number(row.chunk_size_bytes) }),
    ...(row.source == null ? {} : { source: row.source }),
    ...(row.workspace == null ? {} : { workspace: row.workspace }),
    ...(row.bucket == null ? {} : { bucket: row.bucket }),
    ...(row.region == null ? {} : { region: row.region }),
    ...(row.endpoint == null ? {} : { endpoint: row.endpoint }),
    ...(row.tags == null ? {} : { tags: row.tags }),
    ...(row.upload_status == null ? {} : { uploadStatus: row.upload_status }),
    ...(row.chunks == null ? {} : { chunks: row.chunks }),
    ...(row.deleted_at == null ? {} : { deletedAt: iso(row.deleted_at) }),
  };
}

export async function insertFileSpaceItem(client: Queryable, item: FileSpaceItem): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_items (
      id, file_space_id, parent_item_id, kind, name, version, size_bytes,
      content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace, bucket, region,
      endpoint, tags, upload_status, chunks
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
  `, [
    item.id, item.fileSpaceID, item.parentItemID, item.kind, item.name, item.version,
    item.sizeBytes ?? null, item.contentType ?? null, item.modifiedAt, item.objectKey ?? null,
    item.objectETag ?? null, item.objectVersionID ?? null, item.chunkSizeBytes ?? null, item.source ?? null, item.workspace ?? null, item.bucket ?? null, item.region ?? null,
    item.endpoint ?? null, item.tags ? JSON.stringify(item.tags) : null,
    item.uploadStatus ?? null, item.chunks ? JSON.stringify(item.chunks) : null,
  ]);
}

export async function updateStoredItem(client: Queryable, item: FileSpaceItem): Promise<void> {
  const updated = await client.query(`
    UPDATE supadrive_file_space_items SET parent_item_id = $3, name = $4, version = $5,
      size_bytes = $6, content_type = $7, modified_at = $8, object_key = $9,
      object_etag = $10, object_version_id = $11, chunk_size_bytes = $12, source = $13, workspace = $14, bucket = $15, region = $16, endpoint = $17,
      tags = $18, upload_status = $19, chunks = $20
    WHERE id = $1 AND file_space_id = $2
  `, [
    item.id, item.fileSpaceID, item.parentItemID, item.name, item.version, item.sizeBytes ?? null,
    item.contentType ?? null, item.modifiedAt, item.objectKey ?? null, item.objectETag ?? null, item.objectVersionID ?? null, item.chunkSizeBytes ?? null, item.source ?? null,
    item.workspace ?? null, item.bucket ?? null, item.region ?? null, item.endpoint ?? null,
    item.tags ? JSON.stringify(item.tags) : null, item.uploadStatus ?? null,
    item.chunks ? JSON.stringify(item.chunks) : null,
  ]);
  if (updated.rowCount !== 1) throw new Error("item not found");
}

// Progressive prepare replays return the live item so a resuming writer sees
// the chunks that were already published.
export async function refreshedUploadingReplay(
  client: Queryable,
  fileSpaceID: string,
  result: CommittedItemMutation | UploadingItemMutation,
): Promise<CommittedItemMutation | UploadingItemMutation> {
  if (result.status !== "uploading" || !result.upload.progressive) return result;
  const row = (await client.query<FileSpaceItemRow>(`
    SELECT id, file_space_id, parent_item_id, kind, name, version, size_bytes,
      content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace, bucket, region,
      endpoint, tags, upload_status, chunks
    FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
  `, [result.item.id, fileSpaceID])).rows[0];
  if (!row) return result;
  return { ...result, item: fileSpaceItemFromRow(row) };
}

export async function requireItem(client: Queryable, fileSpaceID: string, itemID: string): Promise<FileSpaceItem> {
  const row = (await client.query<FileSpaceItemRow>(`
    SELECT id, file_space_id, parent_item_id, kind, name, version, size_bytes,
      content_type, modified_at, object_key, object_etag, object_version_id, chunk_size_bytes, source, workspace, bucket, region,
      endpoint, tags, upload_status, chunks
    FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2 AND deleted_at IS NULL
  `, [itemID, fileSpaceID])).rows[0];
  if (!row) throw new Error("item not found");
  return fileSpaceItemFromRow(row);
}

export async function currentRevision(client: Queryable, fileSpaceID: string): Promise<number> {
  return Number((await client.query<{ revision: number | string }>(`
    SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
  `, [fileSpaceID])).rows[0]?.revision ?? 0);
}

export async function requireRevision(client: Queryable, fileSpaceID: string, baseRevision: number): Promise<void> {
  const revision = await currentRevision(client, fileSpaceID);
  if (revision !== baseRevision) throw new FileSpaceConflictError(revision);
}

export async function advanceRevision(client: Queryable, fileSpaceID: string, baseRevision: number, revision: number): Promise<void> {
  const result = await client.query(`
    UPDATE supadrive_file_space_revisions SET revision = $3
    WHERE file_space_id = $1 AND revision = $2
  `, [fileSpaceID, baseRevision, revision]);
  if (result.rowCount !== 1) throw new FileSpaceConflictError(await currentRevision(client, fileSpaceID));
}

export async function readIdempotency<T>(client: Queryable, fileSpaceID: string, key: string, operation: string, fingerprint: string): Promise<T | null> {
  const row = (await client.query<{ operation: string; request_fingerprint: string; result: T }>(`
    SELECT operation, request_fingerprint, result FROM supadrive_file_space_idempotency
    WHERE file_space_id = $1 AND idempotency_key = $2
  `, [fileSpaceID, key])).rows[0];
  if (!row) return null;
  if (row.operation !== operation || row.request_fingerprint !== fingerprint) throw new Error("idempotency key already used");
  return row.result;
}

export async function insertIdempotency(client: Queryable, fileSpaceID: string, key: string, operation: string, fingerprint: string, result: unknown): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_idempotency (file_space_id, idempotency_key, operation, request_fingerprint, result)
    VALUES ($1, $2, $3, $4, $5)
  `, [fileSpaceID, key, operation, fingerprint, JSON.stringify(result)]);
}

export async function insertChange(client: Queryable, fileSpaceID: string, change: FileSpaceChange): Promise<void> {
  await client.query(`
    INSERT INTO supadrive_file_space_changes (file_space_id, revision, operation, item_id, item)
    VALUES ($1, $2, $3, $4, $5)
  `, [fileSpaceID, change.revision, change.operation, change.itemID, change.item ? JSON.stringify(change.item) : null]);
}

export async function isDescendant(client: Queryable, fileSpaceID: string, itemID: string | null, ancestorID: string): Promise<boolean> {
  let currentID = itemID;
  while (currentID) {
    if (currentID === ancestorID) return true;
    const row = (await client.query<{ parent_item_id: string | null }>(`
      SELECT parent_item_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [currentID, fileSpaceID])).rows[0];
    if (!row) return false;
    currentID = row.parent_item_id;
  }
  return false;
}

export async function recordGarbageCandidates(
  client: Queryable,
  fileSpaceID: string,
  item: FileSpaceItem,
  reason: string,
  now: Date,
  storage: StorageDefaults,
  teamID?: string,
): Promise<void> {
  const location = (await client.query<{ team_id: string; workspace_id: string }>(`
    SELECT team_id, workspace_id FROM supadrive_file_spaces WHERE id = $1
  `, [fileSpaceID])).rows[0];
  if (!location || (teamID !== undefined && location.team_id !== teamID)) return;
  await recordGarbageObjectKeys(client, {
    fileSpaceID,
    teamID: location.team_id,
    storagePrefix: joinPrefix(storage.prefix, location.team_id, location.workspace_id, fileSpaceID),
    references: [
      ...(item.objectKey ? [{ key: item.objectKey, versionID: item.objectVersionID }] : []),
      ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [{ key: chunk.key }] : []),
    ],
    reason,
    now,
    storage,
  });
}

export async function recordGarbageObjectKeys(
  client: Queryable,
  input: {
    fileSpaceID: string;
    teamID: string;
    storagePrefix: string;
    references: Array<{ key: string; versionID?: string }>;
    reason: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<void> {
  const currentItems = (await client.query<{ object_key: string | null; chunks: Array<Record<string, unknown>> | null }>(`
    SELECT object_key, chunks FROM supadrive_file_space_items WHERE file_space_id = $1
  `, [input.fileSpaceID])).rows;
  const currentKeys = new Set(currentItems.flatMap((current) => [
    ...(current.object_key ? [current.object_key] : []),
    ...(current.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
  ]));
  const uploads = (await client.query<{ upload: PendingFileUpload }>(`
    SELECT upload FROM supadrive_file_space_uploads WHERE file_space_id = $1
  `, [input.fileSpaceID])).rows;
  for (const { upload } of uploads) {
    for (const objectKey of pendingUploadObjectKeys(upload)) currentKeys.add(objectKey);
  }
  for (const reference of input.references) {
    if (!isObjectKeyUnderPrefix(reference.key, input.storagePrefix)) continue;
    if (currentKeys.has(reference.key)) continue;
    await client.query(`
      INSERT INTO supadrive_file_space_garbage_candidates (
        file_space_id, team_id, object_key, object_version_id, reason, unreferenced_at,
        bucket, region, endpoint_url, storage_prefix, attempts, next_attempt_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $6)
      ON CONFLICT (file_space_id, object_key, object_version_id) DO NOTHING
    `, [
      input.fileSpaceID,
      input.teamID,
      reference.key,
      reference.versionID ?? "",
      input.reason,
      input.now.toISOString(),
      input.storage.bucket,
      input.storage.region,
      input.storage.endpointURL ?? null,
      input.storagePrefix,
    ]);
  }
}

export function isObjectKeyUnderPrefix(objectKey: string, prefix: string): boolean {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");
  return normalizedPrefix.length > 0 && objectKey.startsWith(`${normalizedPrefix}/`);
}

export async function requireTeamQuota(client: Queryable, teamID: string, reservationBytes: number, now: Date, storage: StorageDefaults): Promise<void> {
  const team = (await client.query<{ quota_bytes: number | string }>(`SELECT quota_bytes FROM supadrive_teams WHERE id = $1 FOR UPDATE`, [teamID])).rows[0];
  if (!team) throw new Error("team not found");
  const expired = (await client.query<{ id: string; file_space_id: string; upload: PendingFileUpload }>(`
    SELECT u.id, u.file_space_id, u.upload FROM supadrive_file_space_uploads u
    JOIN supadrive_file_spaces f ON f.id = u.file_space_id WHERE f.team_id = $1
  `, [teamID])).rows.filter((row) => Date.parse(row.upload.expiresAt) <= now.getTime());
  for (const row of expired) {
    await client.query(`DELETE FROM supadrive_file_space_uploads WHERE id = $1`, [row.id]);
    const fileSpace = (await client.query<{ team_id: string; workspace_id: string }>(`
      SELECT team_id, workspace_id FROM supadrive_file_spaces WHERE id = $1
    `, [row.file_space_id])).rows[0];
    if (fileSpace?.team_id === teamID) {
      const references = pendingUploadObjectKeys(row.upload).map((key) => ({ key }));
      await recordGarbageObjectKeys(client, {
        fileSpaceID: row.file_space_id,
        teamID,
        storagePrefix: joinPrefix(storage.prefix, teamID, fileSpace.workspace_id, row.file_space_id),
        references,
        reason: "abandoned",
        now,
        storage,
      });
    }
    if (isWholeFileCreateUpload(row.upload)) {
      await client.query(`
        DELETE FROM supadrive_file_space_items
        WHERE id = $1 AND file_space_id = $2 AND upload_status = 'uploading' AND deleted_at IS NULL
      `, [row.upload.item.id, row.file_space_id]);
    }
  }
  const liveUploads = (await client.query<{ upload: PendingFileUpload }>(`SELECT u.upload FROM supadrive_file_space_uploads u
    JOIN supadrive_file_spaces f ON f.id = u.file_space_id WHERE f.team_id = $1`, [teamID])).rows;
  const reservedItemIDs = liveUploads.filter((row) => row.upload.reservedBytes > 0).map((row) => row.upload.item.id);
  const committed = Number((await client.query<{ bytes: number | string }>(
    reservedItemIDs.length === 0
      ? `SELECT coalesce(sum(i.size_bytes), 0) AS bytes
         FROM supadrive_file_space_items i JOIN supadrive_file_spaces f ON f.id = i.file_space_id
         WHERE f.team_id = $1 AND i.kind = 'file'`
      : `SELECT coalesce(sum(i.size_bytes), 0) AS bytes
         FROM supadrive_file_space_items i JOIN supadrive_file_spaces f ON f.id = i.file_space_id
         WHERE f.team_id = $1 AND i.kind = 'file' AND NOT (i.id = ANY($2::text[]))`,
    reservedItemIDs.length === 0 ? [teamID] : [teamID, reservedItemIDs],
  )).rows[0]?.bytes ?? 0);
  const pending = liveUploads.reduce((total, row) => total + row.upload.reservedBytes, 0);
  if (committed + pending + reservationBytes > Number(team.quota_bytes)) throw new Error("team storage quota exceeded");
}

export function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
