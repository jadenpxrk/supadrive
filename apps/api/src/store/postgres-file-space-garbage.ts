import type { Database } from "../db/postgres.js";
import type { FileSpaceGarbageCandidate } from "./file-space-store.js";
import { nextGarbageRetryAt } from "./store-helpers.js";
import { iso } from "./postgres-account-rows.js";
import { objectKeyHasReference } from "./postgres-item-storage.js";

type GarbageCandidateRow = {
  file_space_id: string;
  team_id: string;
  object_key: string;
  object_version_id: string;
  bucket: string;
  region: string;
  endpoint_url: string | null;
  storage_prefix: string;
  attempts: number | string;
  next_attempt_at: Date | string;
  claim_token?: string | null;
  claim_expires_at?: Date | string | null;
};

function garbageCandidateFromRow(row: GarbageCandidateRow): FileSpaceGarbageCandidate {
  return {
    fileSpaceID: row.file_space_id,
    teamID: row.team_id,
    bucket: row.bucket,
    region: row.region,
    ...(row.endpoint_url ? { endpointURL: row.endpoint_url } : {}),
    storagePrefix: row.storage_prefix,
    objectKey: row.object_key,
    ...(row.object_version_id ? { objectVersionID: row.object_version_id } : {}),
    attempts: Number(row.attempts),
    nextAttemptAt: iso(row.next_attempt_at),
    ...(row.claim_token ? { claimToken: row.claim_token } : {}),
    ...(row.claim_expires_at ? { claimExpiresAt: iso(row.claim_expires_at) } : {}),
  };
}

export async function claimFileSpaceGarbageCandidates(
  database: Database,
  input: {
    fileSpaceID?: string;
    limit?: number;
    now: Date;
    claimToken: string;
    claimExpiresAt: Date;
  },
): Promise<FileSpaceGarbageCandidate[]> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
  return await database.transaction(async (client) => {
    const rows = (await client.query<GarbageCandidateRow>(`
      WITH claimable AS (
        SELECT file_space_id, object_key, object_version_id
        FROM supadrive_file_space_garbage_candidates
        WHERE completed_at IS NULL
          AND team_id IS NOT NULL
          AND storage_prefix IS NOT NULL
          AND storage_prefix <> ''
          AND bucket IS NOT NULL
          AND bucket <> ''
          AND region IS NOT NULL
          AND region <> ''
          AND next_attempt_at <= $1
          AND (claim_expires_at IS NULL OR claim_expires_at <= $1)
          AND ($2::text IS NULL OR file_space_id = $2)
        ORDER BY next_attempt_at ASC, unreferenced_at ASC, object_key ASC
        LIMIT $3
        FOR UPDATE SKIP LOCKED
      )
      UPDATE supadrive_file_space_garbage_candidates AS candidate
      SET claim_token = $4, claim_expires_at = $5, attempts = candidate.attempts + 1
      FROM claimable
      WHERE candidate.file_space_id = claimable.file_space_id
        AND candidate.object_key = claimable.object_key
        AND candidate.object_version_id = claimable.object_version_id
      RETURNING candidate.file_space_id, candidate.team_id, candidate.object_key, candidate.object_version_id,
        candidate.bucket, candidate.region, candidate.endpoint_url, candidate.storage_prefix,
        candidate.attempts, candidate.next_attempt_at, candidate.claim_token, candidate.claim_expires_at
    `, [input.now.toISOString(), input.fileSpaceID ?? null, limit, input.claimToken, input.claimExpiresAt.toISOString()])).rows;
    const candidates: FileSpaceGarbageCandidate[] = [];
    for (const row of rows) {
      if (await objectKeyHasReference(client, row.file_space_id, row.object_key)) {
        await client.query(`
          DELETE FROM supadrive_file_space_garbage_candidates
          WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3 AND claim_token = $4
        `, [row.file_space_id, row.object_key, row.object_version_id, input.claimToken]);
        continue;
      }
      candidates.push(garbageCandidateFromRow(row));
    }
    return candidates;
  });
}

export async function retryFileSpaceGarbageCandidate(
  database: Database,
  input: {
    candidate: FileSpaceGarbageCandidate;
    now: Date;
    error: string;
  },
): Promise<void> {
  if (!input.candidate.claimToken) return;
  const nextAttemptAt = nextGarbageRetryAt(input.candidate.attempts, input.now);
  await database.query(`
    UPDATE supadrive_file_space_garbage_candidates
    SET next_attempt_at = $4, last_error = $5, claim_token = NULL, claim_expires_at = NULL
    WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
      AND completed_at IS NULL AND claim_token = $6
  `, [input.candidate.fileSpaceID, input.candidate.objectKey, input.candidate.objectVersionID ?? "", nextAttemptAt, input.error.slice(0, 1_000), input.candidate.claimToken]);
}

export async function completeFileSpaceGarbageCandidate(
  database: Database,
  input: FileSpaceGarbageCandidate,
): Promise<void> {
  if (!input.claimToken) return;
  await database.query(`
    UPDATE supadrive_file_space_garbage_candidates
    SET completed_at = CURRENT_TIMESTAMP, claim_token = NULL, claim_expires_at = NULL
    WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
      AND completed_at IS NULL AND claim_token = $4
  `, [input.fileSpaceID, input.objectKey, input.objectVersionID ?? "", input.claimToken]);
}

export async function fileSpaceGarbageCandidates(
  database: Database,
  input: { fileSpaceID?: string; limit?: number } = {},
): Promise<FileSpaceGarbageCandidate[]> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
  const rows = (await database.query<GarbageCandidateRow>(`
    SELECT file_space_id, team_id, object_key, object_version_id, bucket, region, endpoint_url,
      storage_prefix, attempts, next_attempt_at, claim_token, claim_expires_at
    FROM supadrive_file_space_garbage_candidates
    WHERE completed_at IS NULL AND team_id IS NOT NULL AND storage_prefix IS NOT NULL
      AND storage_prefix <> '' AND bucket IS NOT NULL AND bucket <> ''
      AND region IS NOT NULL AND region <> ''
      AND ($1::text IS NULL OR file_space_id = $1)
    ORDER BY next_attempt_at ASC, unreferenced_at ASC, object_key ASC
    LIMIT $2
  `, [input.fileSpaceID ?? null, limit])).rows;
  return rows.map(garbageCandidateFromRow);
}

export async function removeFileSpaceGarbageCandidate(
  database: Database,
  input: FileSpaceGarbageCandidate,
): Promise<void> {
  await database.query(`
    DELETE FROM supadrive_file_space_garbage_candidates
    WHERE file_space_id = $1 AND object_key = $2 AND object_version_id = $3
      AND completed_at IS NULL AND claim_token IS NULL AND attempts = 0
  `, [input.fileSpaceID, input.objectKey, input.objectVersionID ?? ""]);
}
